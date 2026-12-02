/**
 * One-time clean-up: deletes (voids) every POSTED voucher in a date range and puts the stock back,
 * using the same rule as the Delete button on the Vouchers page. Newest first, all or nothing.
 *
 * Dry run (changes nothing):  npx tsx scripts/void-vouchers-by-date.ts 2026-12-01 2026-12-02
 * Really do it:               npx tsx scripts/void-vouchers-by-date.ts 2026-12-01 2026-12-02 --apply
 */
import { prisma } from "../src/lib/prisma";
import { reverseVoucherTx } from "../src/lib/erp/voucher-reverse";
import { writeLog } from "../src/lib/audit";

async function main() {
  const [from, to] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const apply = process.argv.includes("--apply");
  if (!from || !to) throw new Error("Usage: tsx scripts/void-vouchers-by-date.ts <from yyyy-mm-dd> <to yyyy-mm-dd> [--apply]");

  const vouchers = await prisma.voucher.findMany({
    where: { status: "POSTED", voucherDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
    orderBy: { id: "desc" },
    select: { voucherNo: true, voucherType: true, voucherDate: true },
  });
  console.log(`${vouchers.length} posted voucher(s) from ${from} to ${to}.`);
  const byType = new Map<string, number>();
  for (const v of vouchers) byType.set(v.voucherType, (byType.get(v.voucherType) ?? 0) + 1);
  for (const [t, n] of byType) console.log(`  ${t}: ${n}`);

  class DryRun extends Error {}
  try {
    await prisma.$transaction(
      async (tx) => {
        for (const v of vouchers) await reverseVoucherTx(tx, { username: "admin" }, v.voucherNo);
        if (!apply) throw new DryRun();
      },
      { timeout: 300000, maxWait: 30000 },
    );
    const admin = await prisma.user.findFirst({ where: { username: "admin" }, select: { id: true } });
    await writeLog({
      userId: admin?.id ?? null,
      action: "DELETE",
      entity: "Vouchers",
      detail: { summary: `Bulk delete of ${vouchers.length} vouchers dated ${from} to ${to} (script)`, request: { from, to }, result: { voucher_nos: vouchers.map((v) => v.voucherNo) } },
    });
    console.log(`Done. ${vouchers.length} voucher(s) deleted and their stock put back.`);
  } catch (e) {
    if (e instanceof DryRun) console.log("Dry run OK: every voucher can be removed. Nothing was changed. Add --apply to do it.");
    else throw e;
  }
}

main()
  .catch((e) => {
    console.error("Stopped, nothing was changed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
