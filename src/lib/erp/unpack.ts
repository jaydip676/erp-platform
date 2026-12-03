import { shownUsername } from "@/lib/permissions";
import type { User } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, parseISODate } from "@/lib/api-route";
import { addLedger, productBalance, storeItemBalance } from "@/lib/erp/stock";
import { segmentForSize } from "@/lib/erp/segments";
import { deptByCode, nextNo } from "@/lib/erp/transactions";
import { getSetting } from "@/lib/erp/settings";

export const unpackSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  from_size: z.string().trim().min(1),
  from_valve: z.string().trim().min(1),
  from_brand: z.string().trim().min(1, "Choose the brand of the finished goods."),
  from_qty: z.number().int().positive(),
  to: z.array(z.object({ size: z.string().trim().min(1), valve: z.string().trim().min(1, "Choose the valve for every size."), qty: z.number().int().positive() })).min(1).max(20),
  notes: z.string().trim().max(300).optional(),
});

/**
 * Takes packed Finished Goods back to Unpacked tubes (waiting for Packing), in one go, with a new size / valve if needed.
 * The packing materials that Step 4 used for that size and brand are put back (pouch to the Plant, the rest to the Store).
 */
export async function postUnpack(user: User, body: z.infer<typeof unpackSchema>) {
  const total = body.to.reduce((s, t) => s + t.qty, 0);
  if (total !== body.from_qty) throw new ApiError(`The sizes add up to ${total} PCS but ${body.from_qty} PCS are being unpacked. They must match.`);
  const keys = body.to.map((t) => `${t.size}|${t.valve}`);
  if (new Set(keys).size !== keys.length) throw new ApiError("Each size and valve can be listed once.");

  const [sizes, valves] = await Promise.all([
    prisma.inventoryItem.findMany({ where: { group: "Finished Goods", active: true }, select: { name: true } }),
    prisma.inventoryItem.findMany({ where: { group: "Store Item", active: true }, select: { name: true } }),
  ]);
  const known = new Set(sizes.map((r) => r.name));
  const knownValves = new Set(valves.map((r) => r.name));
  for (const t of body.to) {
    if (!known.has(t.size)) throw new ApiError(`Size ${t.size} is not a Finished Goods row in Item Master. Add it there first.`);
    if (!knownValves.has(t.valve)) throw new ApiError(`Valve ${t.valve} is not a Store Item in Item Master.`);
  }
  const date = parseISODate(body.date);
  const [fg, qc] = await Promise.all([deptByCode("FG"), deptByCode("QC")]);
  const autoDeduct = (await getSetting("packing_auto_deduction")).value;

  return prisma.$transaction(async (tx) => {
    const from = await tx.product.findFirst({ where: { size: body.from_size, valveType: body.from_valve, brand: body.from_brand } });
    const have = from ? await productBalance(tx, from.id, fg.id) : 0;
    if (!from || have < body.from_qty) throw new ApiError(`Only ${have} PCS of ${body.from_size} / ${body.from_valve} / ${body.from_brand} are in Finished Goods.`);

    // What Packing used for this size and brand comes back. Nothing to put back when no rule applies.
    const back: { itemId: number; name: string; unit: string; qty: number; pouch: boolean }[] = [];
    if (autoDeduct) {
      const grade = await tx.qualityGrade.findFirst({ where: { name: body.from_brand } });
      const rules = await tx.packingConsumption.findMany({ where: { active: true, size: from.size }, include: { item: true } });
      for (const r of rules) {
        if (r.qualityGradeId != null && r.qualityGradeId !== grade?.id) continue;
        if (!(r.consQty > 0)) continue;
        back.push({ itemId: r.itemId, name: r.item.name, unit: r.item.unit, qty: Number((r.consQty * body.from_qty).toFixed(4)), pouch: r.item.group === "Pouch Item" });
      }
    }
    const [store, plant] = back.length ? await Promise.all([deptByCode("STORE"), deptByCode("PLANT")]) : [null, null];

    const label = `${body.from_size} / ${body.from_valve} / ${body.from_brand}`;
    const v = await tx.voucher.create({
      data: {
        voucherNo: await nextNo(tx, "voucher", "UNP", date),
        voucherType: "UNPACK",
        voucherDate: date,
        departmentId: fg.id,
        productId: from.id,
        inputQty: body.from_qty,
        outputQty: total,
        notes: body.notes || `${label} to ${body.to.map((t) => `${t.size} / ${t.valve} ${t.qty}`).join(", ")}`,
        createdBy: user.id,
      },
    });
    await addLedger(tx, v.id, "PRODUCT", from.id, fg.id, { qtyOut: body.from_qty, unit: "PCS" });
    for (const t of body.to) {
      let p = await tx.product.findFirst({ where: { size: t.size, valveType: t.valve, brand: "" } });
      if (!p) p = await tx.product.create({ data: { size: t.size, valveType: t.valve, brand: "", segment: segmentForSize(t.size) } });
      else if (!p.active) p = await tx.product.update({ where: { id: p.id }, data: { active: true } });
      await addLedger(tx, v.id, "PRODUCT", p.id, qc.id, { qtyIn: t.qty, unit: "PCS" });
    }
    for (const b of back) await addLedger(tx, v.id, "STORE", b.itemId, (b.pouch ? plant! : store!).id, { qtyIn: b.qty, unit: b.unit });
    return { voucher_no: v.voucherNo, from: label, qty: body.from_qty, restocked: back.map((b) => `${b.qty} ${b.unit} ${b.name}`) };
  });
}

/** Recent Unpack Finished Goods entries. */
export async function listUnpacks() {
  const rows = await prisma.voucher.findMany({
    where: { voucherType: "UNPACK" },
    orderBy: { id: "desc" },
    take: 100,
    include: { stockLedgers: { orderBy: { id: "asc" } }, creator: { select: { username: true } } },
  });
  const ids = [...new Set(rows.flatMap((v) => v.stockLedgers.filter((l) => l.itemType === "PRODUCT").map((l) => l.itemId)))];
  const products = await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, size: true, valveType: true, brand: true } });
  const name = new Map(products.map((p) => [p.id, [p.size, p.valveType, p.brand].filter(Boolean).join(" / ")]));
  const itemIds = [...new Set(rows.flatMap((v) => v.stockLedgers.filter((l) => l.itemType === "STORE").map((l) => l.itemId)))];
  const items = await prisma.inventoryItem.findMany({ where: { id: { in: itemIds } }, select: { id: true, name: true, unit: true } });
  const item = new Map(items.map((i) => [i.id, i]));
  return rows.map((v) => {
    const prod = v.stockLedgers.filter((l) => l.itemType === "PRODUCT");
    const out = prod.find((l) => Number(l.qtyOut) > 0 && Number(l.qtyIn) === 0);
    return {
      voucher_no: v.voucherNo,
      date: v.voucherDate.toISOString().slice(0, 10),
      status: v.status,
      by: shownUsername(v.creator?.username),
      from: out ? name.get(out.itemId) ?? "" : "",
      from_qty: Number(v.inputQty),
      // A removed entry has reversing lines too; show only the original ones.
      to: prod.filter((l) => Number(l.qtyIn) > 0 && l.itemId !== out?.itemId).map((l) => ({ size: name.get(l.itemId) ?? "", qty: Number(l.qtyIn) })),
      restocked: v.stockLedgers.filter((l) => l.itemType === "STORE" && Number(l.qtyIn) > 0).slice(0, 12).map((l) => `${Number(l.qtyIn)} ${item.get(l.itemId)?.unit ?? ""} ${item.get(l.itemId)?.name ?? ""}`.replace(/\s+/g, " ").trim()),
      notes: v.notes,
    };
  });
}
/** Undoes an unpack, as long as the unpacked PCS and the restocked materials are still there. */
export async function voidUnpack(user: User, voucherNo: string) {
  return prisma.$transaction(async (tx) => {
    const v = await tx.voucher.findUnique({ where: { voucherNo }, include: { stockLedgers: true } });
    if (!v || v.voucherType !== "UNPACK") throw new ApiError("Unpack entry not found", 404);
    if (v.status === "VOID") throw new ApiError(`${voucherNo} is already removed.`);
    for (const l of v.stockLedgers.filter((x) => Number(x.qtyIn) > 0)) {
      const have = l.itemType === "PRODUCT" ? await productBalance(tx, l.itemId, l.departmentId) : await storeItemBalance(tx, l.itemId, l.departmentId);
      if (have + 0.0001 < Number(l.qtyIn)) throw new ApiError(`Not enough of the stock added by ${voucherNo} is left (${Number(have.toFixed(3))} of ${Number(l.qtyIn)}), so it cannot be removed.`, 409);
    }
    for (const l of v.stockLedgers) {
      const back = Number(l.qtyIn) > 0 ? { qtyOut: Number(l.qtyIn) } : { qtyIn: Number(l.qtyOut) };
      await addLedger(tx, v.id, l.itemType, l.itemId, l.departmentId, { ...back, unit: l.unit });
    }
    await tx.voucher.update({ where: { id: v.id }, data: { status: "VOID", notes: `Removed by ${user.username}. ${v.notes ?? ""}`.trim() } });
    return { voucher_no: voucherNo };
  });
}
