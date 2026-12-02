import type { Prisma, PrismaClient } from "@prisma/client";
import { STORE_GROUPS } from "@/lib/erp/codes";

type Db = PrismaClient | Prisma.TransactionClient;

/** "TR 13 SV", "TR13-SV" and "tr13sv" are the same valve. */
export const valveKey = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Store Items that are valves: named as a valve on the Size master, the Product list or a product. */
export async function valveItems(db: Db) {
  const [items, sizeValves, catalogValves, productValves] = await Promise.all([
    db.inventoryItem.findMany({ where: { active: true, group: { in: STORE_GROUPS } }, orderBy: { code: "asc" } }),
    db.sizeValve.findMany({ select: { valve: true } }),
    db.catalogItem.findMany({ where: { active: true, valve: { not: "" } }, select: { valve: true } }),
    db.product.findMany({ where: { active: true }, select: { valveType: true } }),
  ]);
  const keys = new Set([...sizeValves.map((v) => v.valve), ...catalogValves.map((v) => v.valve), ...productValves.map((v) => v.valveType)].filter(Boolean).map(valveKey));
  return items.filter((i) => keys.has(valveKey(i.name)));
}

export type PlantKind = "valve" | "pouch";

/** Items that can be issued to the Plant: the valves, or every Pouch Item. */
export async function plantItems(db: Db, kind: PlantKind) {
  if (kind === "valve") return valveItems(db);
  return db.inventoryItem.findMany({ where: { active: true, group: "Pouch Item" }, orderBy: { code: "asc" } });
}
