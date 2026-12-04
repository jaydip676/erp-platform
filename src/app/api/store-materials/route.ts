import { assertEntryDate } from "@/lib/erp/rights";
import { can, requirePerm } from "@/lib/access";
import { ForbiddenError } from "@/lib/auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/api-route";
import { prisma } from "@/lib/prisma";
import { postStorePurchase } from "@/lib/erp/transactions";
import { STORE_GROUPS } from "@/lib/erp/codes";
import { audited } from "@/lib/audit";
import { deptByCode } from "@/lib/erp/transactions";
import { valveItems } from "@/lib/erp/valves";

/** Packing-store items of one Item Master group (?group=Store Item or Pouch Item) with their current stock. */
export async function GET(req: Request) {
  try {
    await requireUser(req);
    const group = new URL(req.url).searchParams.get("group") || "Store Item";
    if (!STORE_GROUPS.includes(group)) throw new Error("Unknown store group");
    const [items, ledger, plantDept, valves] = await Promise.all([
      prisma.inventoryItem.findMany({ where: { group, active: true }, orderBy: { code: "asc" } }),
      prisma.stockLedger.groupBy({
        by: ["itemId", "departmentId"],
        where: { itemType: "STORE" },
        _sum: { qtyIn: true, qtyOut: true },
      }),
      deptByCode("PLANT"),
      valveItems(prisma),
    ]);
    const net = (r: { _sum: { qtyIn: unknown; qtyOut: unknown } }) => Number(r._sum.qtyIn ?? 0) - Number(r._sum.qtyOut ?? 0);
    // "stock" is what is in the Store; valves issued to the Plant are counted separately.
    const balance = new Map<number, number>();
    const plant = new Map<number, number>();
    for (const r of ledger) {
      const m = r.departmentId === plantDept.id ? plant : balance;
      m.set(r.itemId, (m.get(r.itemId) ?? 0) + net(r));
    }
    const valveIds = new Set(valves.map((v) => v.id));
    const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
    return NextResponse.json(
      items
        .map((i) => ({ id: i.id, code: i.code, name: i.name, unit: i.unit, stock: Number((balance.get(i.id) ?? 0).toFixed(4)), is_valve: valveIds.has(i.id), plantable: valveIds.has(i.id) || group === "Pouch Item", plant: Number((plant.get(i.id) ?? 0).toFixed(4)), issue_max: i.issueMax }))
        .sort((a, b) => natural(a.code, b.code)),
    );
  } catch (e) {
    return jsonError(e);
  }
}

const receiptSchema = z.object({
  store_item_id: z.number().int(),
  quantity: z.number().positive(),
  date: z.string(),
  reference: z.string().optional(),
});

async function handlePOST(req: Request) {
  try {
    const user = await requirePerm(req, "materials.store.add", "materials.pouch.add");
    const body = receiptSchema.parse(await req.json());
    const item = await prisma.inventoryItem.findUnique({ where: { id: body.store_item_id }, select: { group: true } });
    if (item && !can(user, item.group === "Pouch Item" ? "materials.pouch.add" : "materials.store.add")) {
      throw new ForbiddenError(`You do not have permission to receive ${item.group === "Pouch Item" ? "pouch" : "store"} material.`);
    }
    assertEntryDate(user, body.date);
    return NextResponse.json(await postStorePurchase(user, body));
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
