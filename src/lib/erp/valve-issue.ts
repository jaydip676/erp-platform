import type { User } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, parseISODate } from "@/lib/api-route";
import { addLedger, r4, storeItemBalance } from "@/lib/erp/stock";
import { deptByCode, nextNo } from "@/lib/erp/transactions";
import { reverseVoucherTx } from "@/lib/erp/voucher-reverse";
import { valveItems } from "@/lib/erp/valves";
import { shownUsername } from "@/lib/permissions";

export const issueSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  lines: z
    .array(z.object({ store_item_id: z.number().int(), quantity: z.number().int().positive("Enter a quantity greater than zero.") }))
    .min(1, "Add at least one valve.")
    .max(40),
  notes: z.string().trim().max(300).optional(),
});

/** Valve stock in the Store and in the Plant. Step 2 (Press) uses the Plant stock. */
export async function valveStock() {
  const [valves, store, plant] = await Promise.all([valveItems(prisma), deptByCode("STORE"), deptByCode("PLANT")]);
  const sums = await prisma.stockLedger.groupBy({
    by: ["itemId", "departmentId"],
    where: { itemType: "STORE", itemId: { in: valves.map((v) => v.id) }, departmentId: { in: [store.id, plant.id] } },
    _sum: { qtyIn: true, qtyOut: true },
  });
  const bal = (id: number, dept: number) => {
    const s = sums.find((r) => r.itemId === id && r.departmentId === dept)?._sum;
    return Number(s?.qtyIn ?? 0) - Number(s?.qtyOut ?? 0);
  };
  return valves.map((v) => ({ id: v.id, code: v.code, name: v.name, unit: v.unit || "PCS", store: bal(v.id, store.id), plant: bal(v.id, plant.id) }));
}

/** Moves one or more valves from the Store to the Plant in one voucher. The Store must have them. */
export async function postValveIssue(user: User, body: z.infer<typeof issueSchema>, replaces?: string | string[]) {
  const ids = body.lines.map((l) => l.store_item_id);
  if (new Set(ids).size !== ids.length) throw new ApiError("Each valve can be listed once. Add the quantities together.");
  const all = await valveItems(prisma);
  const lines = body.lines.map((l) => {
    const valve = all.find((v) => v.id === l.store_item_id);
    if (!valve) throw new ApiError("Only valves can be issued to the plant.");
    return { valve, qty: l.quantity, unit: valve.unit || "PCS" };
  });
  const [store, plant] = await Promise.all([deptByCode("STORE"), deptByCode("PLANT")]);
  const date = parseISODate(body.date);
  const total = lines.reduce((s, l) => s + l.qty, 0);

  return prisma.$transaction(async (tx) => {
    // An edit takes the old issue back and posts the new one in the same step.
    for (const no of replaces ? [replaces].flat() : []) await reverseVoucherTx(tx, user, no, "Edited");
    for (const l of lines) {
      const have = await storeItemBalance(tx, l.valve.id, store.id);
      if (have + 0.0001 < l.qty) throw new ApiError(`Only ${Number(have.toFixed(3))} ${l.unit} of ${l.valve.name} are in the Store.`);
    }
    const v = await tx.voucher.create({
      data: {
        voucherNo: await nextNo(tx, "voucher", "ISS", date),
        voucherType: "ISSUE",
        voucherDate: date,
        departmentId: plant.id,
        inputQty: total,
        outputQty: total,
        notes: body.notes || null,
        createdBy: user.id,
      },
    });
    for (const l of lines) {
      await addLedger(tx, v.id, "STORE", l.valve.id, store.id, { qtyOut: r4(l.qty), unit: l.unit });
      await addLedger(tx, v.id, "STORE", l.valve.id, plant.id, { qtyIn: r4(l.qty), unit: l.unit });
    }
    return { voucher_no: v.voucherNo, quantity: total, valves: lines.length };
  });
}

/** Issues in a date range (newest first), each with its valves. */
export async function listValveIssues(from?: string, to?: string) {
  const rows = await prisma.voucher.findMany({
    where: {
      voucherType: "ISSUE",
      status: { not: "VOID" },
      ...(from || to ? { voucherDate: { ...(from ? { gte: parseISODate(from) } : {}), ...(to ? { lte: parseISODate(to) } : {}) } } : {}),
    },
    orderBy: [{ voucherDate: "desc" }, { id: "desc" }],
    take: 500,
    include: { stockLedgers: { where: { qtyIn: { gt: 0 } }, orderBy: { id: "asc" } }, creator: { select: { username: true } } },
  });
  const ids = [...new Set(rows.flatMap((v) => v.stockLedgers.map((l) => l.itemId)))];
  const items = await prisma.inventoryItem.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  const name = new Map(items.map((i) => [i.id, i.name]));
  return rows.map((v) => ({
    voucher_no: v.voucherNo,
    date: v.voucherDate.toISOString().slice(0, 10),
    total: Number(v.inputQty ?? 0),
    unit: v.stockLedgers[0]?.unit ?? "PCS",
    lines: v.stockLedgers.map((l) => ({ item_id: l.itemId, item: name.get(l.itemId) ?? "", quantity: Number(l.qtyIn), unit: l.unit })),
    by: shownUsername(v.creator?.username),
    notes: v.notes,
  }));
}

/** Takes an issue back. Refused when the Plant has already used those valves. */
export async function voidValveIssue(user: User, voucherNo: string) {
  const v = await prisma.voucher.findUnique({ where: { voucherNo }, select: { voucherType: true } });
  if (!v || v.voucherType !== "ISSUE") throw new ApiError("Issue not found", 404);
  await prisma.$transaction((tx) => reverseVoucherTx(tx, user, voucherNo));
  return { voucher_no: voucherNo };
}
