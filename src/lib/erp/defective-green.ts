import type { User } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, parseISODate } from "@/lib/api-route";
import { addLedger, productBalance, r4 } from "@/lib/erp/stock";
import { deptByCode, nextNo } from "@/lib/erp/transactions";
import { reverseVoucherTx } from "@/lib/erp/voucher-reverse";

/** The one final batch that holds the compound of every defective green tube, whatever its size. */
export const DEFECT_BATCH = "FB-DEFECTIVE";

export const defectiveSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  size: z.string().trim().min(1, "Select a size."),
  qty: z.number().int().positive("Enter the defective PCS."),
  notes: z.string().trim().max(300).optional(),
});

/** Standard KG per piece of a size (from the product list) and the green tubes of that size in stock. */
export async function assertDefective(voucherNo: string) {
  const v = await prisma.voucher.findUnique({ where: { voucherNo }, select: { voucherType: true } });
  if (!v || v.voucherType !== "DEFECTIVE_GREEN") throw new ApiError("Defective green tubes entry not found", 404);
}

export async function greenTubeInfo(size: string) {
  const [specs, product, dept] = await Promise.all([
    prisma.catalogItem.findMany({ where: { size, active: true } }),
    prisma.product.findFirst({ where: { size, valveType: "", brand: "", active: true } }),
    deptByCode("EXTRUSION"),
  ]);
  const weight = specs.find((s) => s.weightKg > 0)?.weightKg ?? 0;
  const balance = product ? await productBalance(prisma, product.id, dept.id) : 0;
  return { size, weight_kg: weight, balance, product_id: product?.id ?? null };
}

/**
 * Takes defective green tubes out of the green tube stock and puts their compound back as KG
 * (PCS × standard KG per piece) into the single FB-DEFECTIVE final batch, ready to be used again at Step 1.
 */
export async function postDefectiveGreen(user: User, body: z.infer<typeof defectiveSchema>, replaces?: string) {
  const info = await greenTubeInfo(body.size);
  if (!info.product_id) throw new ApiError(`No green tubes are in stock for ${body.size}.`);
  if (!(info.weight_kg > 0)) throw new ApiError(`Set the KG for ${body.size} on the product list.`);
  const kg = r4(body.qty * info.weight_kg);
  const [ext, fin] = await Promise.all([deptByCode("EXTRUSION"), deptByCode("FINAL")]);
  const date = parseISODate(body.date);

  return prisma.$transaction(async (tx) => {
    // An edit takes the old entry back first, then posts the corrected one, in the same step.
    if (replaces) await reverseVoucherTx(tx, user, replaces, "Edited");
    const have = await productBalance(tx, info.product_id!, ext.id);
    if (have + 0.0001 < body.qty) throw new ApiError(`Only ${have} green tubes of ${body.size} are available.`);

    const existing = await tx.batch.findUnique({ where: { batchNo: DEFECT_BATCH } });
    const batch = existing
      ? await tx.batch.update({
          where: { id: existing.id },
          data: { totalKg: r4(Number(existing.totalKg) + kg), availableKg: r4(Number(existing.availableKg) + kg), status: "READY" },
        })
      : await tx.batch.create({ data: { batchNo: DEFECT_BATCH, batchType: "FINAL", totalKg: kg, availableKg: kg, status: "READY" } });

    const v = await tx.voucher.create({
      data: {
        voucherNo: await nextNo(tx, "voucher", "DGT", date),
        voucherType: "DEFECTIVE_GREEN",
        voucherDate: date,
        departmentId: ext.id,
        productId: info.product_id,
        batchId: batch.id,
        inputQty: have,
        outputQty: body.qty,
        consumedKg: kg,
        notes: [body.notes, replaces ? `Edited from ${replaces}` : null].filter(Boolean).join(" · ") || null,
        createdBy: user.id,
      },
    });
    await addLedger(tx, v.id, "PRODUCT", info.product_id!, ext.id, { qtyOut: body.qty, unit: "PCS" });
    await addLedger(tx, v.id, "BATCH", batch.id, fin.id, { qtyIn: kg, unit: "KG" });
    return { voucher_no: v.voucherNo, qty: body.qty, kg, batch_no: DEFECT_BATCH };
  });
}
