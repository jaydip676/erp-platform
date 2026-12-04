import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { jsonError, parseISODate } from "@/lib/api-route";
import { prisma } from "@/lib/prisma";

type Line = { batch_id: number; batch_no: string; voucher_no: string; t: string; d: string; size: string | null; kin: unknown; kout: unknown };

export type CompoundBatch = {
  batch_no: string;
  /** KG in the batch at the start of the day. */
  opening: number;
  /** KG added on the day (the batch being made, or opening stock). */
  added: number;
  /** KG extrusion took from the batch on the day. */
  used: number;
  /** KG extrusion put back into the batch on the day. */
  rework: number;
  remaining: number;
  /** Extrusion entries that used or reworked the batch on the day. */
  entries: { voucher_no: string; size: string; used: number; rework: number }[];
};

/** Final batches that moved on one day: what each had, what extrusion took and returned, and what is left. */
export async function GET(req: Request) {
  try {
    await requirePerm(req, "reports.view");
    const date = new URL(req.url).searchParams.get("date") ?? "";
    const day = parseISODate(date);
    const key = day.toISOString().slice(0, 10);
    const lines = await prisma.$queryRaw<Line[]>`
      SELECT b.id AS batch_id, b.batch_no, v.voucher_no, v.voucher_type AS t, to_char(v.voucher_date, 'YYYY-MM-DD') AS d, p.size, l.qty_in AS kin, l.qty_out AS kout
      FROM stock_ledger l
      JOIN vouchers v ON v.id = l.voucher_id
      JOIN departments dp ON dp.id = l.department_id
      JOIN batches b ON b.id = l.item_id
      LEFT JOIN products p ON p.id = v.product_id
      WHERE l.item_type = 'BATCH' AND dp.code = 'FINAL' AND v.status <> 'VOID' AND v.voucher_date <= ${day}
      ORDER BY b.id, l.id`;
    const round = (n: number) => Number(n.toFixed(3));
    const by = new Map<number, CompoundBatch & { id: number; active: boolean }>();
    for (const l of lines) {
      let b = by.get(l.batch_id);
      if (!b) {
        b = { id: l.batch_id, batch_no: l.batch_no, opening: 0, added: 0, used: 0, rework: 0, remaining: 0, entries: [], active: false };
        by.set(l.batch_id, b);
      }
      const kin = Number(l.kin);
      const kout = Number(l.kout);
      b.remaining += kin - kout;
      if (l.d < key) {
        b.opening += kin - kout;
        continue;
      }
      b.active = true;
      if (l.t === "EXTRUSION") {
        b.used += kout;
        b.rework += kin;
        let e = b.entries.find((x) => x.voucher_no === l.voucher_no);
        if (!e) b.entries.push((e = { voucher_no: l.voucher_no, size: l.size ?? "", used: 0, rework: 0 }));
        e.used = round(e.used + kout);
        e.rework = round(e.rework + kin);
      } else b.added += kin - kout;
    }
    const out = [...by.values()]
      .filter((b) => b.active)
      .map((b) => ({ batch_no: b.batch_no, opening: round(b.opening), added: round(b.added), used: round(b.used), rework: round(b.rework), remaining: round(b.remaining), entries: b.entries }));
    return NextResponse.json(out);
  } catch (e) {
    return jsonError(e);
  }
}
