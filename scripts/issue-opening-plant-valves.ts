/**
 * One-time: sets the valve Store and Plant stock to the Excel "Valve Stock 01.12.26" position.
 *  1. The Press entries already posted took their valves from the Store. Those lines are moved to the Plant,
 *     because pressing uses Plant stock from now on.
 *  2. The Excel "In Plant" quantity of each valve is issued from the Store to the Plant, dated 1 Dec.
 * Result: Store = Excel Store (62,500 TR29 ...), Plant = Excel In Plant less what was pressed.
 *
 * Dry run (changes nothing):  npx tsx scripts/issue-opening-plant-valves.ts
 * Really do it:               npx tsx scripts/issue-opening-plant-valves.ts --apply
 */
import { prisma } from "../src/lib/prisma";
import { postValveIssue } from "../src/lib/erp/valve-issue";
import { valveItems, valveKey } from "../src/lib/erp/valves";
import { writeLog } from "../src/lib/audit";
import { deptByCode } from "../src/lib/erp/transactions";

const DATE = "2026-12-01";
const MARK = "Opening plant stock (Excel Valve Stock 01.12.26)";
// In Plant column of the Excel.
const IN_PLANT: Record<string, number> = { TR29: 3246, "V8-01": 1663, "V8-03": 1284, "TR-15": 294, "TR-13LV": 601, "TR-13SV": 799, "TR-218": 33, TJ7: 687 };

async function main() {
  const apply = process.argv.includes("--apply");
  const admin = await prisma.user.findFirst({ where: { role: "admin", active: true, deleted: false } as never, orderBy: { id: "asc" } });
  if (!admin) throw new Error("No admin user found.");
  const already = await prisma.voucher.count({ where: { voucherType: "ISSUE", status: "POSTED", notes: { startsWith: MARK } } });
  if (already > 0) throw new Error("The opening plant issues are already posted. Nothing to do.");
  const plant = await deptByCode("PLANT");
  const store = await deptByCode("STORE");

  const valves = await valveItems(prisma);
  const plan: { name: string; id: number; excel: number; pressed: number }[] = [];
  for (const [label, excel] of Object.entries(IN_PLANT)) {
    const item = valves.find((v) => valveKey(v.name) === valveKey(label));
    if (!item) throw new Error(`No valve named ${label} in the Store Items.`);
    const used = await prisma.stockLedger.aggregate({
      where: { itemType: "STORE", itemId: item.id, departmentId: store.id, voucher: { voucherType: "CURING", status: { not: "VOID" } } },
      _sum: { qtyOut: true, qtyIn: true },
    });
    plan.push({ name: item.name, id: item.id, excel, pressed: Number(used._sum.qtyOut ?? 0) - Number(used._sum.qtyIn ?? 0) });
  }
  const lines = await prisma.stockLedger.count({ where: { itemType: "STORE", departmentId: store.id, voucher: { voucherType: "CURING" } } });
  console.table(plan.map((p) => ({ valve: p.name, "issue to plant": p.excel, "pressed (moves to plant)": p.pressed, "plant after": p.excel - p.pressed })));
  console.log(`${lines} Press stock line(s) will move from the Store to the Plant.`);
  if (!apply) return console.log("Dry run. Nothing was changed. Add --apply to do it.");

  const moved = await prisma.stockLedger.updateMany({
    where: { itemType: "STORE", departmentId: store.id, voucher: { voucherType: "CURING" } },
    data: { departmentId: plant.id },
  });
  console.log(`${moved.count} Press stock line(s) moved to the Plant.`);
  for (const p of plan) {
    const r = await postValveIssue(admin, { date: DATE, lines: [{ store_item_id: p.id, quantity: p.excel }], notes: `${MARK}: ${p.excel} in plant` });
    console.log(`${r.voucher_no}: ${p.name} ${p.excel}`);
  }
  await writeLog({ userId: admin.id, action: "CREATE", entity: "Valve issue to plant", detail: { summary: `Opening plant valve stock booked for ${plan.length} valves and ${moved.count} Press lines moved to the Plant (script)`, result: plan } });
  console.log("Done.");
}

main()
  .catch((e) => {
    console.error("Stopped, nothing was changed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
