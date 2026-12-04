"use client";

import { DateInput } from "@/components/date-input";
import { Fragment, useCallback, useEffect, useState } from "react";
import { ExpandIcon } from "@/components/expand-icon";
import { SkeletonRows } from "@/components/skeleton";
import { api, ApiClientError } from "@/lib/client-api";
import { showDate, todayISO } from "@/lib/dates";
import { Banner } from "@/components/banner";

type Day = {
  date: string;
  opening_balance: number;
  opening_stock: number;
  created: number;
  available: number;
  used: number;
  rework: number;
  net_used: number;
  defective_back: number;
  remaining: number;
};
type Batch = {
  batch_no: string;
  opening: number;
  added: number;
  used: number;
  rework: number;
  remaining: number;
  entries: { voucher_no: string; size: string; used: number; rework: number }[];
};
type Key = Exclude<keyof Day, "date">;

const COLS: { key: Key; label: string; strong?: boolean }[] = [
  { key: "opening_balance", label: "Opening Balance" },
  { key: "opening_stock", label: "Opening Stock" },
  { key: "created", label: "Created" },
  { key: "available", label: "Total Available", strong: true },
  { key: "used", label: "Used" },
  { key: "rework", label: "Rework" },
  { key: "net_used", label: "Net Used" },
  { key: "defective_back", label: "Defective Back" },
  { key: "remaining", label: "Remaining", strong: true },
];

const fmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });

/** Final batch compound per day: opening, created, used by extrusion, rework back and what is left (KG). */
export function FinalCompound() {
  const today = todayISO();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState<Day[] | null>(null);
  const [error, setError] = useState("");
  // Batch-wise detail for a day, loaded when its row is opened.
  const [open, setOpen] = useState<string | null>(null);
  const [batches, setBatches] = useState<Record<string, Batch[] | "error">>({});

  function toggle(date: string) {
    if (open === date) return setOpen(null);
    setOpen(date);
    if (batches[date] && batches[date] !== "error") return;
    api<Batch[]>(`/api/reports/final-compound/batches?date=${date}`)
      .then((r) => setBatches((cur) => ({ ...cur, [date]: r })))
      .catch(() => setBatches((cur) => ({ ...cur, [date]: "error" })));
  }

  const load = useCallback(async (f: string, t: string) => {
    try {
      setError("");
      setRows(await api<Day[]>(`/api/reports/final-compound?from_date=${f}&to_date=${t}`));
      setBatches({});
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Could not load the report");
    }
  }, []);
  useEffect(() => {
    if (from && to && from <= to) load(from, to);
  }, [from, to, load]);

  const sum = (k: Key) => (rows ?? []).reduce((n, r) => n + r[k], 0);
  // The total row: the first day's opening balance, the sum of what moved, and the last day's remaining.
  const totalOf = (k: Key) => (k === "opening_balance" ? rows?.[0]?.opening_balance ?? 0 : k === "remaining" ? rows?.[rows.length - 1]?.remaining ?? 0 : k === "available" ? (rows?.[0]?.opening_balance ?? 0) + sum("opening_stock") + sum("created") : sum(k));

  function exportCsv() {
    if (!rows) return;
    const lines = [["Date", ...COLS.map((c) => c.label)], ...rows.map((r) => [showDate(r.date), ...COLS.map((c) => r[c.key])]), ["Total", ...COLS.map((c) => Number(totalOf(c.key).toFixed(3)))]];
    const csv = lines.map((l) => l.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `final-batch-compound-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="erp-panel">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="mb-1 text-lg font-semibold">Final Batch Compound</h2>
          <p className="erp-hint !mb-0">KG per day. Remaining = Opening Balance + Opening Stock + Created − Used + Rework. Deleted vouchers are not counted.</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="erp-label">
            From
            <DateInput className="erp-input w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="erp-label">
            To
            <DateInput className="erp-input w-40" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button type="button" className="erp-btn erp-btn-secondary mt-0 h-[38px]" onClick={exportCsv} disabled={!rows?.length}>
            Export To Excel
          </button>
        </div>
      </div>
      {error && <Banner ok={false}>{error}</Banner>}
      <div className="mt-2 overflow-x-auto">
        <table className="erp-table">
          <thead>
            <tr>
              <th>Date</th>
              {COLS.map((c) => <th key={c.key} className="text-right">{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows === null && <SkeletonRows rows={5} cols={COLS.length + 1} />}
            {rows?.length === 0 && <tr><td colSpan={COLS.length + 1} className="py-6 text-center text-[#a3a3a3]">Nothing posted between {showDate(from)} and {showDate(to)}.</td></tr>}
            {rows?.map((r) => {
              const detail = batches[r.date];
              return (
                <Fragment key={r.date}>
                  <tr>
                    <td className="whitespace-nowrap font-medium tabular-nums">
                      <button type="button" className="m-0 flex items-center gap-1 border-0 bg-transparent p-0 font-medium" onClick={() => toggle(r.date)} aria-expanded={open === r.date} title="Show batch-wise">
                        <ExpandIcon open={open === r.date} size="sm" />
                        {showDate(r.date)}
                      </button>
                    </td>
                    {COLS.map((c) => (
                      <td key={c.key} className={`text-right tabular-nums ${c.strong ? "font-semibold" : ""} ${r[c.key] ? "" : "text-[#d4d4d4]"}`}>{r[c.key] ? fmt.format(r[c.key]) : "–"}</td>
                    ))}
                  </tr>
                  {open === r.date && (
                    <tr>
                      <td colSpan={COLS.length + 1} className="!bg-[#fafafa] !p-3">
                        <div className="mb-2 text-sm font-semibold">Batch-wise on {showDate(r.date)}</div>
                        {detail === undefined && <div className="text-sm text-[#a3a3a3]">Loading…</div>}
                        {detail === "error" && <div className="text-sm text-rose-700">Could not load the batches.</div>}
                        {Array.isArray(detail) && detail.length === 0 && <div className="text-sm text-[#a3a3a3]">No batch moved on this day.</div>}
                        {Array.isArray(detail) && detail.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="erp-table !mt-0 bg-white">
                              <thead>
                                <tr>
                                  <th>Batch</th>
                                  <th className="text-right">Opening</th>
                                  <th className="text-right">Added</th>
                                  <th className="text-right">Used</th>
                                  <th className="text-right">Rework</th>
                                  <th className="text-right">Remaining</th>
                                  <th>Used By</th>
                                </tr>
                              </thead>
                              <tbody>
                                {detail.map((b) => (
                                  <tr key={b.batch_no}>
                                    <td className="whitespace-nowrap font-medium">{b.batch_no}</td>
                                    {[b.opening, b.added, b.used, b.rework].map((v, i) => <td key={i} className={`text-right tabular-nums ${v ? "" : "text-[#d4d4d4]"}`}>{v ? fmt.format(v) : "–"}</td>)}
                                    <td className="text-right font-semibold tabular-nums">{fmt.format(b.remaining)}</td>
                                    <td className="text-xs text-[#737373]">{b.entries.map((e) => `${e.voucher_no}${e.size ? ` (${e.size})` : ""} ${fmt.format(e.used)}${e.rework ? ` − ${fmt.format(e.rework)} rework` : ""}`).join(" · ") || "–"}</td>
                                  </tr>
                                ))}
                              </tbody>
                              <tfoot>
                                <tr className="bg-[#fafafa] font-semibold">
                                  <td>Total</td>
                                  {[detail.reduce((n, b) => n + b.opening, 0), detail.reduce((n, b) => n + b.added, 0), detail.reduce((n, b) => n + b.used, 0), detail.reduce((n, b) => n + b.rework, 0), detail.reduce((n, b) => n + b.remaining, 0)].map((v, i) => <td key={i} className="text-right tabular-nums">{fmt.format(v)}</td>)}
                                  <td />
                                </tr>
                              </tfoot>
                            </table>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
          {rows && rows.length > 0 && (
            <tfoot>
              <tr className="bg-[#fafafa] font-semibold">
                <td>Total</td>
                {COLS.map((c) => <td key={c.key} className="text-right tabular-nums">{fmt.format(totalOf(c.key))}</td>)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
