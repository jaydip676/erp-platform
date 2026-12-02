/**
 * One-time: puts the six valve issues of 1 Dec 2026 (Store stock report 01/12/2026) into ONE voucher
 * with all the valves inside. The six single-valve vouchers are taken back and one new voucher is posted,
 * in one all-or-nothing step. Stock ends exactly where it is now.
 *
 * Dry run (changes nothing):  npx tsx scripts/merge-valve-issues.ts
 * Really do it:               npx tsx scripts/merge-valve-issues.ts --apply
 */
import { prisma } from "../src/lib/prisma";
import { postValveIssue } from "../src/lib/erp/valve-issue";

const DATE = "2026-12-01";
const NOTE = "Store stock report 01/12/2026";

async function main() {
  const apply = process.argv.includes("--apply");
  const admin = await prisma.user.findFirst({ where: { role: "admin", active: true, deleted: false } as never, orderBy: { id: "asc" } });
  if (!admin) throw new Error("No admin user found.");
  const old = await prisma.voucher.findMany({
    where: { voucherType: "ISSUE", status: "POSTED", voucherDate: new Date(`${DATE}T00:00:00.000Z`), notes: NOTE },
    orderBy: { id: "asc" },
    include: { stockLedgers: { where: { qtyIn: { gt: 0 } } } },
  });
  if (old.length === 0) throw new Error("No single-valve issues found for 1 Dec. Nothing to do.");
  if (old.some((v) => v.stockLedgers.length !== 1)) throw new Error("One of the issues already has several valves. Nothing was changed.");
  const lines = old.map((v) => ({ store_item_id: v.stockLedgers[0].itemId, quantity: Number(v.stockLedgers[0].qtyIn) }));
  const names = new Map((await prisma.inventoryItem.findMany({ where: { id: { in: lines.map((l) => l.store_item_id) } }, select: { id: true, name: true } })).map((i) => [i.id, i.name]));
  console.log(`Taking back: ${old.map((v) => v.voucherNo).join(", ")}`);
  console.table(lines.map((l) => ({ valve: names.get(l.store_item_id), qty: l.quantity })));
  console.log(`One voucher dated ${DATE} with ${lines.length} valves, ${lines.reduce((s, l) => s + l.quantity, 0)} PCS in total.`);
  if (!apply) return console.log("Dry run. Nothing was changed. Add --apply to do it.");

  const r = await postValveIssue(admin, { date: DATE, lines, notes: NOTE }, old.map((v) => v.voucherNo));
  console.log(`Done. ${r.voucher_no} now holds all ${r.valves} valves.`);
}

main()
  .catch((e) => {
    console.error("Stopped, nothing was changed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
