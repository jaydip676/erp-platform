import { shownUsername } from "@/lib/permissions";
import { productName } from "@/lib/erp/product-name";
import type { Prisma, User } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, parseISODate } from "@/lib/api-route";
import { addLedger, productBalance, r4, rawMaterialBalance, storeItemBalance } from "@/lib/erp/stock";
import { STORE_GROUPS, formulaTag, MANUAL_TAG, isManualTag } from "@/lib/erp/codes";
import { segmentForSize } from "@/lib/erp/segments";
import { deptByCode, nextNo } from "@/lib/erp/transactions";
import { itemNamer } from "@/lib/erp/labels";
import { assertFinalLink } from "@/lib/erp/final-link";
import { assertRepairNotUsed } from "@/lib/erp/repair-balance";
import { plantItems, valveItems } from "@/lib/erp/valves";

/** Departments that hold tube PCS. Green Tube is by size only; the rest are size / valve. */
export const OPENING_TUBE_DEPTS = ["EXTRUSION", "CURED", "QC", "FG"] as const;

const qty = z.number().finite().min(0);
export const openingLineSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("RAW"), item_id: z.number().int(), qty }),
  z.object({ kind: z.literal("STORE"), item_id: z.number().int(), qty }),
  // Valves and Pouch Items held in the Plant (not the Store).
  z.object({ kind: z.literal("PLANT"), item_id: z.number().int(), qty }),
  z.object({
    kind: z.literal("PRODUCT"),
    department: z.enum(OPENING_TUBE_DEPTS),
    size: z.string().trim().min(1),
    valve: z.string().trim().default(""),
    brand: z.string().trim().default(""),
    qty: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("REJECT"),
    size: z.string().trim().min(1),
    valve: z.string().trim().default(""),
    repair: z.number().int().min(0).default(0),
    second: z.number().int().min(0).default(0),
    scrap: z.number().int().min(0).default(0),
  }),
  z.object({ kind: z.literal("MASTER"), formula_id: z.number().int().nullable(), kg: qty, count: z.number().int().min(1).max(200) }),
  z.object({
    kind: z.literal("FINAL"),
    formula_id: z.number().int().nullable(),
    master_group: z.string().trim().min(1),
    kg: qty,
    count: z.number().int().min(1).max(200),
  }),
]);
export const openingBulkSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(500).optional(),
  lines: z.array(openingLineSchema).min(1).max(5000),
});
type Line = z.infer<typeof openingLineSchema>;
type Tx = Prisma.TransactionClient;

async function tagFor(formulaId: number | null, type: "MASTER" | "FINAL") {
  if (formulaId == null) return MANUAL_TAG;
  const recipe = await prisma.recipe.findUnique({ where: { id: formulaId } });
  if (!recipe) throw new ApiError("Formula not found", 404);
  if ((recipe.batchType || "MASTER") !== type) throw new ApiError(`${recipe.name || recipe.code} is not a ${type === "MASTER" ? "master" : "final"} batch formula.`);
  return formulaTag(recipe);
}

/**
 * Checks an opening entry before anything is saved: dates, items, brands and batch formulas.
 */
async function prepareOpening(body: z.infer<typeof openingBulkSchema>) {
  const date = parseISODate(body.date);
  const lines = body.lines.filter((l: Line) => {
    if (l.kind === "REJECT") return l.repair + l.second + l.scrap > 0;
    if (l.kind === "MASTER" || l.kind === "FINAL") return l.kg > 0;
    return l.qty > 0;
  });
  if (lines.length === 0) throw new ApiError("Enter at least one quantity.");

  const plantable = new Set([...(await valveItems(prisma)), ...(await plantItems(prisma, "pouch"))].map((i) => i.id));
  const [sizes, materials, storeItems] = await Promise.all([
    prisma.inventoryItem.findMany({ where: { group: "Finished Goods", active: true }, select: { name: true } }),
    prisma.rawMaterial.findMany({ select: { id: true } }),
    prisma.inventoryItem.findMany({ where: { group: { in: STORE_GROUPS } }, select: { id: true, unit: true } }),
  ]);
  const sizeSet = new Set(sizes.map((s) => s.name));
  const brandSet = new Set((await prisma.qualityGrade.findMany({ where: { active: true }, select: { name: true } })).map((b) => b.name));
  const materialSet = new Set(materials.map((m) => m.id));
  const storeUnit = new Map(storeItems.map((s) => [s.id, s.unit || "PCS"]));

  // Check everything first, so a mistake stops the whole entry before anything is saved.
  const tags = new Map<string, string>();
  for (const l of lines) {
    if (l.kind === "RAW" && !materialSet.has(l.item_id)) throw new ApiError(`Raw material #${l.item_id} not found.`);
    if ((l.kind === "STORE" || l.kind === "PLANT") && !storeUnit.has(l.item_id)) throw new ApiError(`Store item #${l.item_id} not found.`);
    if (l.kind === "PLANT" && !plantable.has(l.item_id)) throw new ApiError(`Item #${l.item_id} is not a valve or pouch material, so it has no Plant stock.`);
    if (l.kind === "PRODUCT" || l.kind === "REJECT") {
      if (!sizeSet.has(l.size)) throw new ApiError(`Size ${l.size} is not a Finished Goods row in Item Master.`);
      const needsValve = l.kind === "REJECT" || l.department !== "EXTRUSION";
      if (needsValve && !l.valve) throw new ApiError(`Choose the valve for ${l.size}.`);
      if (l.kind === "PRODUCT" && l.department === "FG") {
        if (!l.brand) throw new ApiError(`Choose the brand for ${l.size} / ${l.valve}.`);
        if (!brandSet.has(l.brand)) throw new ApiError(`Brand ${l.brand} is not in Quality (Grade).`);
      }
    }
    if (l.kind === "MASTER" || l.kind === "FINAL") {
      const key = `${l.kind}|${l.formula_id ?? ""}`;
      if (!tags.has(key)) tags.set(key, await tagFor(l.formula_id, l.kind));
    }
    if (l.kind === "FINAL" && !/^MB-[A-Za-z0-9]+$/.test(l.master_group)) throw new ApiError(`Master group ${l.master_group} is not valid. Use a name like MB-MASTERV2.`);
    if (l.kind === "FINAL") await assertFinalLink(l.formula_id, l.master_group);
  }

  const dept = {
    RAW: await deptByCode("RAW"),
    STORE: await deptByCode("STORE"),
    PLANT: await deptByCode("PLANT"),
    MASTER: await deptByCode("MASTER"),
    FINAL: await deptByCode("FINAL"),
    QC: await deptByCode("QC"),
    EXTRUSION: await deptByCode("EXTRUSION"),
    CURED: await deptByCode("CURED"),
    FG: await deptByCode("FG"),
  };

  return { date, lines, tags, dept, storeUnit };
}
type Prepared = Awaited<ReturnType<typeof prepareOpening>>;

/** Writes a prepared opening entry as one voucher. Every line lands where normal entries would put it. */
async function postPreparedTx(tx: Tx, user: User, p: Prepared, notes: string) {
  const { date, lines, tags, dept, storeUnit } = p;
  const productIds = new Map<string, number>();
  const productFor = async (size: string, valve: string, brand = "") => {
    const key = `${size}|${valve}|${brand}`;
    const known = productIds.get(key);
    if (known) return known;
    const found =
      (await tx.product.findFirst({ where: { size, valveType: valve, brand } })) ??
      (await tx.product.create({ data: { size, valveType: valve, brand, segment: segmentForSize(size) } }));
    if (!found.active) await tx.product.update({ where: { id: found.id }, data: { active: true } });
    productIds.set(key, found.id);
    return found.id;
  };

  const v = await tx.voucher.create({
    data: {
      voucherNo: await nextNo(tx, "voucher", "OPN", date),
      voucherType: "OPENING",
      voucherDate: date,
      notes,
      createdBy: user.id,
    },
  });

  let batches = 0;
  let firstBatchId: number | null = null;
  for (const l of lines) {
    if (l.kind === "RAW") {
      await addLedger(tx, v.id, "RAW", l.item_id, dept.RAW.id, { qtyIn: l.qty, unit: "KG" });
    } else if (l.kind === "STORE") {
      await addLedger(tx, v.id, "STORE", l.item_id, dept.STORE.id, { qtyIn: l.qty, unit: storeUnit.get(l.item_id)! });
    } else if (l.kind === "PLANT") {
      await addLedger(tx, v.id, "STORE", l.item_id, dept.PLANT.id, { qtyIn: l.qty, unit: storeUnit.get(l.item_id)! });
    } else if (l.kind === "PRODUCT") {
      const id = await productFor(l.size, l.department === "EXTRUSION" ? "" : l.valve, l.department === "FG" ? l.brand : "");
      await addLedger(tx, v.id, "PRODUCT", id, dept[l.department].id, { qtyIn: l.qty, unit: "PCS" });
    } else if (l.kind === "REJECT") {
      const id = await productFor(l.size, l.valve);
      for (const [type, n] of [["REPAIR", l.repair], ["SECOND", l.second], ["SCRAP", l.scrap]] as const) {
        if (n <= 0) continue;
        await tx.rejection.create({
          data: { voucherId: v.id, departmentId: dept.QC.id, productId: id, rejectionType: type, quantity: n, reason: "Opening stock", rejectionDate: date },
        });
      }
    } else {
      const tag = tags.get(`${l.kind}|${l.formula_id ?? ""}`)!;
      const prefix = l.kind === "MASTER" ? `MB-${tag}` : `FB-${tag}-${l.master_group}`;
      const kg = r4(l.kg);
      for (let i = 0; i < l.count; i++) {
        const b = await tx.batch.create({
          data: {
            batchNo: await nextNo(tx, "batch", prefix, date),
            batchType: l.kind,
            totalKg: kg,
            availableKg: kg,
            status: "READY",
          },
        });
        firstBatchId ??= b.id;
        batches += 1;
        await addLedger(tx, v.id, "BATCH", b.id, dept[l.kind].id, { qtyIn: kg, unit: "KG" });
      }
    }
  }
  if (firstBatchId) await tx.voucher.update({ where: { id: v.id }, data: { batchId: firstBatchId } });
  return { voucher_no: v.voucherNo, lines: lines.length, batches };
}

/**
 * Posts the stock on hand before the software was used, as one opening voucher.
 * Every line lands where normal entries would put it, so the next production steps can use it.
 */
export async function postOpeningBulk(user: User, body: z.infer<typeof openingBulkSchema>) {
  const p = await prepareOpening(body);
  return prisma.$transaction((tx) => postPreparedTx(tx, user, p, body.notes || "Opening stock"), { timeout: 120000, maxWait: 20000 });
}

/** Opening vouchers with every line, newest first. */
export async function listOpenings() {
  const rows = await prisma.voucher.findMany({
    // Removed and replaced entries are not listed; the corrected entry is the one that counts.
    where: { voucherType: "OPENING", status: { not: "VOID" } },
    orderBy: { id: "desc" },
    take: 200,
    include: {
      stockLedgers: { include: { department: true }, orderBy: { id: "asc" } },
      rejections: { include: { product: true }, orderBy: { id: "asc" } },
      creator: { select: { username: true } },
    },
  });
  const name = await itemNamer();
  const CATEGORY: Record<string, string> = {
    RAW: "Raw material",
    STORE: "Packing store",
    PLANT: "Plant stock",
    MASTER: "Master batch",
    FINAL: "Final batch",
    EXTRUSION: "Green Tube",
    CURED: "Cured Tube (Press)",
    QC: "Quality Approved (Unpacked)",
    FG: "Finished Goods",
  };
  return rows.map((v) => {
    const lines = [
      ...v.stockLedgers
        .filter((l) => Number(l.qtyIn) > 0)
        .map((l) => ({
          category: CATEGORY[l.department.code] ?? l.department.name,
          item: name(l.itemType, l.itemId),
          qty: Number(l.qtyIn),
          unit: l.unit,
        })),
      ...v.rejections.map((r) => ({
        category: r.rejectionType === "REPAIR" ? "Repair" : r.rejectionType === "SECOND" ? "Second" : "Scrap",
        item: r.product ? (productName(r.product)) : "",
        qty: r.quantity,
        unit: "PCS",
      })),
    ];
    return {
      voucher_no: v.voucherNo,
      date: v.voucherDate.toISOString().slice(0, 10),
      status: v.status,
      notes: v.notes,
      by: shownUsername(v.creator?.username),
      lines,
    };
  });
}

type Why = "Removed" | "Edited";

/**
 * Takes an opening voucher back out inside a transaction.
 * Batches must be untouched. Other stock is checked one by one when removing; when editing,
 * the caller posts the new lines first and then checks the balances (a corrected entry may be larger).
 */
async function takeOutTx(tx: Tx, user: User, voucherNo: string, why: Why) {
  const v = await tx.voucher.findUnique({ where: { voucherNo }, include: { stockLedgers: true } });
  if (!v || v.voucherType !== "OPENING") throw new ApiError("Opening voucher not found", 404);
  if (v.status === "VOID") throw new ApiError(`${voucherNo} is already removed.`);
  await assertRepairNotUsed(tx, v.id, voucherNo);
  const lines = v.stockLedgers.filter((l) => Number(l.qtyIn) > 0);
  const name = await itemNamer();
  const verb = why === "Removed" ? "removed" : "edited";

  for (const l of lines) {
    const q = Number(l.qtyIn);
    const label = name(l.itemType, l.itemId);
    if (l.itemType === "BATCH") {
      const b = await tx.batch.findUnique({ where: { id: l.itemId } });
      const other = await tx.stockLedger.count({ where: { itemType: "BATCH", itemId: l.itemId, voucherId: { not: v.id } } });
      if (!b || other > 0 || Math.abs(Number(b.availableKg) - Number(b.totalKg)) > 0.0005) {
        throw new ApiError(`${label} is already used, so this opening entry cannot be ${verb}.`, 409);
      }
    } else if (why === "Removed") {
      const have = await balanceOf(tx, l.itemType, l.itemId, l.departmentId);
      if (have + 0.0005 < q) throw new ApiError(`${label} has only ${r4(have)} left (${q} came from this entry), so it cannot be removed.`, 409);
    }
  }
  for (const l of lines) {
    await addLedger(tx, v.id, l.itemType, l.itemId, l.departmentId, { qtyOut: Number(l.qtyIn), unit: l.unit });
    if (l.itemType === "BATCH") {
      await tx.batch.update({ where: { id: l.itemId }, data: { status: "DELETED", availableKg: 0 } });
    }
  }
  await tx.rejection.deleteMany({ where: { voucherId: v.id } });
  await tx.voucher.update({
    where: { id: v.id },
    data: { status: "VOID", notes: `${why} by ${user.username}. ${v.notes ?? ""}`.trim() },
  });
  return { id: v.id, notes: v.notes, lines };
}

function balanceOf(tx: Tx, itemType: string, itemId: number, departmentId: number) {
  return itemType === "RAW" ? rawMaterialBalance(tx, itemId)
    : itemType === "STORE" ? storeItemBalance(tx, itemId, departmentId)
    : productBalance(tx, itemId, departmentId);
}

/**
 * Takes an opening voucher back out. Refused when anything from it was already used:
 * a batch that was drawn from, or tubes / materials that have since moved on.
 */
export async function voidOpening(user: User, voucherNo: string) {
  return prisma.$transaction(
    async (tx) => {
      await takeOutTx(tx, user, voucherNo, "Removed");
      return { voucher_no: voucherNo };
    },
    { timeout: 120000, maxWait: 20000 },
  );
}

/**
 * Corrects an opening entry. The old voucher is taken out and the corrected one is posted in its place,
 * in one transaction, under a new number. Refused when a batch from it was already used, or when the
 * corrected figures would leave an item with less than what has since been used.
 */
export async function editOpening(user: User, voucherNo: string, body: z.infer<typeof openingBulkSchema>) {
  const p = await prepareOpening(body);
  return prisma.$transaction(
    async (tx) => {
      const old = await takeOutTx(tx, user, voucherNo, "Edited");
      const res = await postPreparedTx(tx, user, p, `${body.notes?.trim() || "Opening stock"} · Edited from ${voucherNo}`);
      await tx.voucher.update({ where: { id: old.id }, data: { notes: `${`Edited by ${user.username}. ${old.notes ?? ""}`.trim()} Replaced by ${res.voucher_no}.` } });

      // Nothing may end up below zero: stock the old entry added may already have been used.
      const name = await itemNamer();
      const seen = new Set<string>();
      for (const l of old.lines) {
        if (l.itemType === "BATCH") continue;
        const key = `${l.itemType}|${l.itemId}|${l.departmentId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const have = await balanceOf(tx, l.itemType, l.itemId, l.departmentId);
        if (have < -0.0005) {
          const used = r4(-have);
          throw new ApiError(`${name(l.itemType, l.itemId)}: ${used} of what this entry added has already been used, so it cannot be set that low. Enter at least ${used} more.`, 409);
        }
      }
      return res;
    },
    { timeout: 120000, maxWait: 20000 },
  );
}

/** An opening voucher as the entry form's lines, so it can be opened for editing. */
export async function openingForEdit(voucherNo: string) {
  const v = await prisma.voucher.findUnique({
    where: { voucherNo },
    include: { stockLedgers: { include: { department: true }, orderBy: { id: "asc" } }, rejections: { orderBy: { id: "asc" } } },
  });
  if (!v || v.voucherType !== "OPENING") throw new ApiError("Opening voucher not found", 404);
  if (v.status === "VOID") throw new ApiError(`${voucherNo} is removed, so it cannot be edited.`, 409);

  const ledger = v.stockLedgers.filter((l) => Number(l.qtyIn) > 0);
  const productIds = [...new Set([...ledger.filter((l) => l.itemType === "PRODUCT").map((l) => l.itemId), ...v.rejections.map((r) => r.productId).filter((x): x is number => x != null)])];
  const batchIds = ledger.filter((l) => l.itemType === "BATCH").map((l) => l.itemId);
  const [products, batches, recipes] = await Promise.all([
    productIds.length ? prisma.product.findMany({ where: { id: { in: productIds } } }) : [],
    batchIds.length ? prisma.batch.findMany({ where: { id: { in: batchIds } } }) : [],
    prisma.recipe.findMany({ select: { id: true, name: true, code: true, batchType: true } }),
  ]);
  const product = new Map(products.map((x) => [x.id, x]));
  const batch = new Map(batches.map((x) => [x.id, x]));
  const formulaFor = (tag: string, type: "MASTER" | "FINAL") =>
    isManualTag(tag) ? null : recipes.find((r) => (r.batchType || "MASTER") === type && formulaTag(r) === tag)?.id ?? null;

  const lines: Record<string, unknown>[] = [];
  const sum = new Map<string, Record<string, unknown>>();
  const add = (key: string, make: () => Record<string, unknown>, q: number) => {
    const cur = sum.get(key) ?? make();
    cur.qty = Number(cur.qty ?? 0) + q;
    sum.set(key, cur);
  };
  const groups = new Map<string, { kind: "MASTER" | "FINAL"; formula_id: number | null; master_group: string; kg: number; count: number }>();
  for (const l of ledger) {
    const q = Number(l.qtyIn);
    if (l.itemType === "RAW") add(`R|${l.itemId}`, () => ({ kind: "RAW", item_id: l.itemId }), q);
    else if (l.itemType === "STORE") {
      const plant = l.department.code === "PLANT";
      add(`${plant ? "L" : "S"}|${l.itemId}`, () => ({ kind: plant ? "PLANT" : "STORE", item_id: l.itemId }), q);
    }
    else if (l.itemType === "PRODUCT") {
      const pr = product.get(l.itemId);
      if (!pr) continue;
      const d = l.department.code;
      add(`P|${d}|${l.itemId}`, () => ({ kind: "PRODUCT", department: d, size: pr.size, valve: pr.valveType, brand: pr.brand }), q);
    } else if (l.itemType === "BATCH") {
      const b = batch.get(l.itemId);
      if (!b) continue;
      const kind = l.department.code === "FINAL" ? "FINAL" : "MASTER";
      const m = kind === "MASTER" ? /^MB-([A-Za-z0-9]+)-\d{6}-\d{4}$/.exec(b.batchNo) : /^FB-([A-Za-z0-9]+)-(MB-[A-Za-z0-9]+)-\d{6}-\d{4}$/.exec(b.batchNo);
      const tag = m?.[1] ?? MANUAL_TAG;
      const group = kind === "FINAL" ? m?.[2] ?? `MB-${MANUAL_TAG}` : "";
      const kg = Number(b.totalKg);
      const key = `${kind}|${tag}|${group}|${kg}`;
      const g = groups.get(key) ?? { kind, formula_id: formulaFor(tag, kind), master_group: group, kg, count: 0 };
      g.count += 1;
      groups.set(key, g);
    }
  }
  lines.push(...sum.values());
  for (const g of groups.values()) {
    lines.push(g.kind === "MASTER" ? { kind: "MASTER", formula_id: g.formula_id, kg: g.kg, count: g.count } : { kind: "FINAL", formula_id: g.formula_id, master_group: g.master_group, kg: g.kg, count: g.count });
  }
  const rejects = new Map<string, { kind: "REJECT"; size: string; valve: string; repair: number; second: number; scrap: number }>();
  for (const r of v.rejections) {
    const pr = r.productId != null ? product.get(r.productId) : undefined;
    if (!pr) continue;
    const key = `${pr.size}|${pr.valveType}`;
    const cur = rejects.get(key) ?? { kind: "REJECT" as const, size: pr.size, valve: pr.valveType, repair: 0, second: 0, scrap: 0 };
    if (r.rejectionType === "REPAIR") cur.repair += r.quantity;
    else if (r.rejectionType === "SECOND") cur.second += r.quantity;
    else cur.scrap += r.quantity;
    rejects.set(key, cur);
  }
  lines.push(...rejects.values());

  const notes = (v.notes ?? "").replace(/ · Edited from .*$/, "");
  return { voucher_no: v.voucherNo, date: v.voucherDate.toISOString().slice(0, 10), notes: notes === "Opening stock" ? "" : notes, lines };
}

/** Ids of Store Items that also have Plant stock (valves and Pouch Items), for the Opening Stock form. */
export async function plantableIds() {
  return [...new Set([...(await valveItems(prisma)), ...(await plantItems(prisma, "pouch"))].map((i) => i.id))];
}
