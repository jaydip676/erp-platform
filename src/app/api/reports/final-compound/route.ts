import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { jsonError, parseISODate } from "@/lib/api-route";
import { prisma } from "@/lib/prisma";

type Line = { d: string; t: string; kin: unknown; kout: unknown };

export type CompoundDay = {
  date: string;
  /** Balance at the start of the day (everything posted on earlier days). */
  opening_balance: number;
  /** Opening stock vouchers dated this day. */
  opening_stock: number;
  /** Final batches made this day. */
  created: number;
  /** Opening balance + opening stock + created. */
  available: number;
  /** Actual KG consumed by extrusion. */
  used: number;
  /** Rework KG that extrusion sent back to the final batches. */
  rework: number;
  /** Used minus rework. */
  net_used: number;
  /** Compound taken back in from defective green tubes. */
  defective_back: number;
  remaining: number;
};

/**
 * Final batch compound, day by day: what was there, what was made, what extrusion used and gave back, and what is left.
 * Read from the stock ledger of the Final Batch department. Deleted (void) vouchers are left out.
 */
export async function GET(req: Request) {
  try {
    await requirePerm(req, "reports.view");
    const url = new URL(req.url);
    const from = parseISODate(url.searchParams.get("from_date") ?? "");
    const to = parseISODate(url.searchParams.get("to_date") ?? "");
    const fromKey = from.toISOString().slice(0, 10);
    const lines = await prisma.$queryRaw<Line[]>`
      SELECT to_char(v.voucher_date, 'YYYY-MM-DD') AS d, v.voucher_type AS t, SUM(l.qty_in) AS kin, SUM(l.qty_out) AS kout
      FROM stock_ledger l
      JOIN vouchers v ON v.id = l.voucher_id
      JOIN departments dp ON dp.id = l.department_id
      WHERE l.item_type = 'BATCH' AND dp.code = 'FINAL' AND v.status <> 'VOID' AND v.voucher_date <= ${to}
      GROUP BY 1, 2
      ORDER BY 1`;
    let balance = 0;
    const days = new Map<string, CompoundDay>();
    for (const l of lines) {
      const kin = Number(l.kin);
      const kout = Number(l.kout);
      if (l.d < fromKey) {
        balance += kin - kout;
        continue;
      }
      let d = days.get(l.d);
      if (!d) {
        d = { date: l.d, opening_balance: 0, opening_stock: 0, created: 0, available: 0, used: 0, rework: 0, net_used: 0, defective_back: 0, remaining: 0 };
        days.set(l.d, d);
      }
      if (l.t === "OPENING") d.opening_stock += kin - kout;
      else if (l.t === "FINAL_BATCH") d.created += kin - kout;
      else if (l.t === "EXTRUSION") {
        d.used += kout;
        d.rework += kin;
      } else d.defective_back += kin - kout;
    }
    const round = (n: number) => Number(n.toFixed(3));
    const out = [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
      d.opening_balance = round(balance);
      d.available = round(d.opening_balance + d.opening_stock + d.created);
      d.net_used = round(d.used - d.rework);
      d.remaining = round(d.available - d.used + d.rework + d.defective_back);
      balance = d.remaining;
      return { ...d, opening_stock: round(d.opening_stock), created: round(d.created), used: round(d.used), rework: round(d.rework), defective_back: round(d.defective_back) };
    });
    return NextResponse.json(out);
  } catch (e) {
    return jsonError(e);
  }
}
