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

type Db = Pick<typeof prisma, "voucher" | "batch" | "stockLedger">;

/**
 * Where defective compound can go back to: the final batches this size was extruded from, newest run first
 * and the last batch drawn first. Each batch can take back only what this size drew from it, less what
 * earlier defective entries already returned, and never more than its own total.
 */
export async function returnRoom(db: Db, productId: number): Promise<{ id: number; batch_no: string; room_kg: number }[]> {
  const [ext, defs] = await Promise.all([
    db.voucher.findMany({
      where: { voucherType: "EXTRUSION", productId, status: { not: "VOID" } },
      orderBy: [{ voucherDate: "desc" }, { id: "desc" }],
      select: { stockLedgers: { where: { itemType: "BATCH" }, orderBy: { id: "desc" }, select: { itemId: true, qtyIn: true, qtyOut: true } } },
    }),
    db.voucher.findMany({
      where: { voucherType: "DEFECTIVE_GREEN", productId, status: { not: "VOID" } },
      select: { stockLedgers: { where: { itemType: "BATCH" }, select: { itemId: true, qtyIn: true } } },
    }),
  ]);
  const order: number[] = [];
  const drawn = new Map<number, number>();
  for (const v of ext) {
    for (const l of v.stockLedgers) {
      if (!drawn.has(l.itemId)) order.push(l.itemId);
      drawn.set(l.itemId, (drawn.get(l.itemId) ?? 0) + Number(l.qtyOut) - Number(l.qtyIn));
    }
  }
  for (const v of defs) for (const l of v.stockLedgers) drawn.set(l.itemId, (drawn.get(l.itemId) ?? 0) - Number(l.qtyIn));
  if (order.length === 0) return [];
  const rows = await db.batch.findMany({ where: { id: { in: order }, status: { not: "DELETED" }, batchNo: { not: DEFECT_BATCH } } });
  const out: { id: number; batch_no: string; room_kg: number }[] = [];
  for (const id of order) {
    const b = rows.find((r) => r.id === id);
    if (!b) continue;
    const room = Math.min(drawn.get(id) ?? 0, Number(b.totalKg) - Number(b.availableKg));
    if (room > 0.0005) out.push({ id, batch_no: b.batchNo, room_kg: r4(room) });
  }
  return out;
}

export async function greenTubeInfo(size: string) {
  const [specs, product, dept] = await Promise.all([
    prisma.catalogItem.findMany({ where: { size, active: true } }),
    prisma.product.findFirst({ where: { size, valveType: "", brand: "", active: true } }),
    deptByCode("EXTRUSION"),
  ]);
  const weight = specs.find((s) => s.weightKg > 0)?.weightKg ?? 0;
  const balance = product ? await productBalance(prisma, product.id, dept.id) : 0;
  const room = product ? await returnRoom(prisma, product.id) : [];
  return {
    size,
    weight_kg: weight,
    balance,
    product_id: product?.id ?? null,
    room: room.map((r) => ({ batch_no: r.batch_no, room_kg: r.room_kg })),
    room_kg: r4(room.reduce((t, r) => t + r.room_kg, 0)),
  };
}

/**
 * Takes defective green tubes out of the green tube stock and puts their compound back (PCS × standard KG
 * per piece) into the final batches that size was made from. Nothing is posted to FB-DEFECTIVE any more.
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

    const room = await returnRoom(tx, info.product_id!);
    if (room.length === 0) throw new ApiError(`${body.size} has no extrusion history, so there is no final batch to return the compound to.`);
    const space = r4(room.reduce((t, r) => t + r.room_kg, 0));
    if (space + 0.0005 < kg) {
      throw new ApiError(`${kg} KG cannot go back: the batches ${body.size} was made from can take back only ${space} KG.`);
    }
    const give: { id: number; batch_no: string; kg: number }[] = [];
    let left = kg;
    for (const r of room) {
      if (left <= 0.00005) break;
      const k = r4(Math.min(r.room_kg, left));
      give.push({ id: r.id, batch_no: r.batch_no, kg: k });
      left = r4(left - k);
    }

    const v = await tx.voucher.create({
      data: {
        voucherNo: await nextNo(tx, "voucher", "DGT", date),
        voucherType: "DEFECTIVE_GREEN",
        voucherDate: date,
        departmentId: ext.id,
        productId: info.product_id,
        batchId: give[0].id,
        inputQty: have,
        outputQty: body.qty,
        consumedKg: kg,
        notes: [body.notes, replaces ? `Edited from ${replaces}` : null].filter(Boolean).join(" · ") || null,
        createdBy: user.id,
      },
    });
    await addLedger(tx, v.id, "PRODUCT", info.product_id!, ext.id, { qtyOut: body.qty, unit: "PCS" });
    for (const g of give) {
      const b = await tx.batch.findUniqueOrThrow({ where: { id: g.id } });
      await tx.batch.update({ where: { id: g.id }, data: { availableKg: r4(Number(b.availableKg) + g.kg), status: "READY" } });
      await addLedger(tx, v.id, "BATCH", g.id, fin.id, { qtyIn: g.kg, unit: "KG" });
    }
    return { voucher_no: v.voucherNo, qty: body.qty, kg, returned: give.map((g) => ({ batch_no: g.batch_no, kg: g.kg })) };
  });
}
