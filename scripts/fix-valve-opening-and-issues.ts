/**
 * One-time correction of the valve Store / Plant stock, using the Excel "Valve Stock" (start of 1 Dec 2026)
 * and the handwritten Store Stock Report of 01/12/2026.
 *
 *  1. The 8 entries that booked the Excel "In Plant" quantity as an issue on 1 Dec become "Plant valve opening stock"
 *     (it was opening stock, not an issue). Quantities do not change.
 *  2. The valves the Store really issued to the Plant on 1 Dec (from the Store report) are posted as issues dated 1 Dec.
 *
 * Dry run (changes nothing):  npx tsx scripts/fix-valve-opening-and-issues.ts
 * Really do it:               npx tsx scripts/fix-valve-opening-and-issues.ts --apply
 */
import { prisma } from "../src/lib/prisma";
import { postValveIssue } from "../src/lib/erp/valve-issue";
import { valveItems, valveKey } from "../src/lib/erp/valves";
import { writeLog } from "../src/lib/audit";

const OLD_MARK = "Opening plant stock (Excel Valve Stock 01.12.26)";
const DATE = "2026-12-01";
const NOTE = "Store stock report 01/12/2026";
// Outward column of the Store Stock Report: what the Store gave the Plant on 1 Dec.
const OUTWARD: Record<string, number> = { TR29: 2000, "TR13 LV": 250, TR15: 250, "V8-01": 750, "V8-03": 1000, TJ7: 450 };

async function main() {
  const apply = process.argv.includes("--apply");
  const admin = await prisma.user.findFirst({ where: { role: "admin", active: true, deleted: false } as never, orderBy: { id: "asc" } });
  if (!admin) throw new Error("No admin user found.");
  if ((await prisma.voucher.count({ where: { voucherType: "PLANT_OPEN" } })) > 0) throw new Error("Already corrected. Nothing to do.");
  const old = await prisma.voucher.findMany({ where: { voucherType: "ISSUE", status: "POSTED", notes: { startsWith: OLD_MARK } }, orderBy: { id: "asc" } });
  if (old.length !== 8) throw new Error(`Expected 8 opening plant entries, found ${old.length}. Nothing was changed.`);

  const valves = await valveItems(prisma);
  const plan = Object.entries(OUTWARD).map(([label, qty]) => {
    const item = valves.find((v) => valveKey(v.name) === valveKey(label));
    if (!item) throw new Error(`No valve named ${label} in the Store Items.`);
    return { name: item.name, id: item.id, qty };
  });
  console.log("Entries that become Plant valve opening stock:", old.map((v) => v.voucherNo).join(", "));
  console.table(plan.map((p) => ({ "issue on 1 Dec": p.name, qty: p.qty })));
  if (!apply) return console.log("Dry run. Nothing was changed. Add --apply to do it.");

  await prisma.$transaction(async (tx) => {
    for (const v of old) {
      await tx.voucher.update({
        where: { id: v.id },
        data: { voucherType: "PLANT_OPEN", voucherNo: v.voucherNo.replace(/^ISS-/, "POP-"), notes: "Plant valve opening stock (Excel Valve Stock, start of 1 Dec 2026)" },
      });
    }
  });
  console.log("8 entries are now Plant valve opening stock.");
  for (const p of plan) {
    const r = await postValveIssue(admin, { date: DATE, lines: [{ store_item_id: p.id, quantity: p.qty }], notes: NOTE });
    console.log(`${r.voucher_no}: ${p.name} ${p.qty}`);
  }
  await writeLog({ userId: admin.id, action: "UPDATE", entity: "Valve issue to plant", detail: { summary: "Valve opening stock corrected and 1 Dec Store issues posted (script)", result: plan } });
  console.log("Done.");
}

main()
  .catch((e) => {
    console.error("Stopped:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
