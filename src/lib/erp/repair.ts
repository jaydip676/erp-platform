import { shownUsername } from "@/lib/permissions";
import type { User } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, parseISODate } from "@/lib/api-route";
import { addLedger } from "@/lib/erp/stock";
import { segmentForSize } from "@/lib/erp/segments";
import { deptByCode, nextNo } from "@/lib/erp/transactions";
import { pendingRepairByProduct } from "@/lib/erp/repair-balance";

export const repairSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    size: z.string().trim().min(1),
    valve: z.string().trim().min(1),
    ok: z.number().int().min(0),
    second: z.number().int().min(0),
    scrap: z.number().int().min(0),
    notes: z.string().trim().max(300).optional(),
  })
  .refine((b) => b.ok + b.second + b.scrap > 0, { message: "Enter the PCS." });

/**
 * Moves repaired PCS out of the repair pile: OK ones go back into Quality Approved (Unpacked) stock,
 * the rest are recorded as Second or Scrap. The three together cannot be more than what is waiting.
 */
export async function postRepairTransfer(user: User, body: z.infer<typeof repairSchema>) {
  const total = body.ok + body.second + body.scrap;
  const date = parseISODate(body.date);
  const qc = await deptByCode("QC");

  return prisma.$transaction(
    async (tx) => {
      const product =
        (await tx.product.findFirst({ where: { size: body.size, valveType: body.valve, brand: "" } })) ??
        (await tx.product.create({ data: { size: body.size, valveType: body.valve, brand: "", segment: segmentForSize(body.size) } }));
      const pending = (await pendingRepairByProduct(tx, product.id)).get(product.id) ?? 0;
      if (total > pending) throw new ApiError(`Only ${pending} Repair PCS of ${body.size} / ${body.valve} are waiting, but ${total} PCS are being moved.`);

      const v = await tx.voucher.create({
        data: {
          voucherNo: await nextNo(tx, "voucher", "RPR", date),
          voucherType: "REPAIR",
          voucherDate: date,
          departmentId: qc.id,
          productId: product.id,
          inputQty: total,
          outputQty: body.ok,
          notes: body.notes || `Repair: ${body.ok} OK, ${body.second} Second, ${body.scrap} Scrap`,
          createdBy: user.id,
        },
      });
      if (body.ok > 0) await addLedger(tx, v.id, "PRODUCT", product.id, qc.id, { qtyIn: body.ok, unit: "PCS" });
      for (const [rejectionType, quantity] of [["REPAIR_OK", body.ok], ["REPAIR_SECOND", body.second], ["REPAIR_SCRAP", body.scrap]] as const) {
        if (quantity <= 0) continue;
        await tx.rejection.create({
          data: { voucherId: v.id, departmentId: qc.id, productId: product.id, rejectionType, quantity, reason: body.notes || "Repair transfer", rejectionDate: date },
        });
      }
      return { voucher_no: v.voucherNo, ok: body.ok, second: body.second, scrap: body.scrap, pending_after: pending - total };
    },
    { timeout: 60000, maxWait: 20000 },
  );
}

/** Repair PCS waiting per size / valve, and the recent repair transfers. */
export async function listRepair() {
  const pend = await pendingRepairByProduct(prisma);
  const ids = [...pend.entries()].filter(([, n]) => n > 0).map(([id]) => id);
  const [products, vouchers] = await Promise.all([
    ids.length ? prisma.product.findMany({ where: { id: { in: ids } } }) : [],
    prisma.voucher.findMany({
      where: { voucherType: "REPAIR", status: { not: "VOID" } },
      orderBy: { id: "desc" },
      take: 100,
      include: { product: true, rejections: true, creator: { select: { username: true } } },
    }),
  ]);
  const byNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  return {
    pending: products
      .map((p) => ({ product_id: p.id, size: p.size, valve: p.valveType, pending: pend.get(p.id) ?? 0 }))
      .sort((a, b) => byNumber(a.size, b.size) || byNumber(a.valve, b.valve)),
    transfers: vouchers.map((v) => {
      const q = (t: string) => v.rejections.filter((r) => r.rejectionType === t).reduce((s, r) => s + r.quantity, 0);
      return {
        voucher_no: v.voucherNo,
        date: v.voucherDate.toISOString().slice(0, 10),
        size: v.product?.size ?? "",
        valve: v.product?.valveType ?? "",
        ok: q("REPAIR_OK"),
        second: q("REPAIR_SECOND"),
        scrap: q("REPAIR_SCRAP"),
        notes: v.notes,
        by: shownUsername(v.creator?.username),
      };
    }),
  };
}
