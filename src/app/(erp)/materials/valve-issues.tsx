"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { Modal } from "@/components/modal";
import { Select } from "@/components/select";
import { DateInput } from "@/components/date-input";
import { Busy } from "@/components/spinner";
import { useDateLimits } from "@/components/entry-window";
import { IconAction } from "@/components/icon-action";
import { ExpandIcon } from "@/components/expand-icon";
import { useConfirm } from "@/components/confirm";
import { api, ApiClientError } from "@/lib/client-api";
import { showDate, todayISO } from "@/lib/dates";

export type Valve = { id: number; name: string; unit: string; stock: number; plant?: number; issue_max?: number };
export type IssueLine = { item_id: number; item: string; quantity: number; unit: string };
export type Issue = { voucher_no: string; date: string; total: number; unit: string; lines: IssueLine[]; by: string; notes: string | null };
type Msg = { ok: boolean; text: string };
type Row = { item: number | ""; qty: string };

const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 3 });

/** The form for issuing valves from the Store to the Plant: one valve or many, in one voucher. */
export type IssueKind = "valve" | "pouch";
const WORD: Record<IssueKind, { one: string; many: string; title: string; list: string }> = {
  valve: { one: "Valve", many: "Valves", title: "Issue Valves To Plant", list: "Valves Issued To Plant" },
  pouch: { one: "Item", many: "Items", title: "Issue Pouch Material To Plant", list: "Pouch Material Issued To Plant" },
};

export function IssueDialog({ kind = "valve", valves, editing, onClose, onDone }: { kind?: IssueKind; valves: Valve[]; editing: Issue | null; onClose: () => void; onDone: (m: Msg) => void }) {
  const w = WORD[kind];
  const limits = useDateLimits();
  const [date, setDate] = useState(editing?.date ?? todayISO());
  const [note, setNote] = useState(editing?.notes ?? "");
  const [rows, setRows] = useState<Row[]>(editing ? editing.lines.map((l) => ({ item: l.item_id, qty: String(l.quantity) })) : [{ item: "", qty: "" }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const used = (i: number) => new Set(rows.filter((_, j) => j !== i).map((r) => r.item));
  const set = (i: number, patch: Partial<Row>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const total = rows.reduce((s, r) => s + (Number(r.qty) > 0 ? Number(r.qty) : 0), 0);

  async function save() {
    const lines = rows.filter((r) => r.item !== "" || r.qty !== "").map((r) => ({ store_item_id: Number(r.item), quantity: Number(r.qty) }));
    if (lines.length === 0) return setErr(`Choose the ${w.one.toLowerCase()} and enter the quantity.`);
    if (lines.some((l) => !l.store_item_id)) return setErr(`Choose the ${w.one.toLowerCase()} on every row.`);
    if (lines.some((l) => !(l.quantity > 0) || !Number.isInteger(l.quantity))) return setErr("Enter a whole quantity greater than zero on every row.");
    setBusy(true);
    setErr("");
    try {
      const d = await api<{ voucher_no: string; quantity: number; valves: number }>(editing ? `/api/valve-issue?no=${encodeURIComponent(editing.voucher_no)}` : "/api/valve-issue", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify({ date, lines, kind, notes: note.trim() || undefined }),
      });
      onDone({ ok: true, text: `${editing ? `${editing.voucher_no} changed. It is now ${d.voucher_no}` : `${d.voucher_no} saved`}: ${num(d.quantity)} ${kind === "valve" ? `valve${d.quantity === 1 ? "" : "s"}` : "pcs"} (${d.valves} ${kind === "valve" ? "type" : "item"}${d.valves === 1 ? "" : "s"}) issued to the plant` });
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "Failed");
      setBusy(false);
    }
  }

  return (
    <Modal title={editing ? `Edit ${editing.voucher_no}` : w.title} onClose={onClose} busy={busy} size="md">
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <label className="erp-label mt-0">
          Date
          <DateInput className="erp-input" {...limits} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="erp-label mt-0">
          Note
          <input className="erp-input" placeholder="Optional" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>

      <div className="mt-4 space-y-2">
        <div className="hidden grid-cols-[1fr_120px_36px] gap-2 px-1 text-xs font-medium text-[#737373] sm:grid">
          <span>{w.one}</span>
          <span>Quantity</span>
          <span />
        </div>
        {rows.map((r, i) => {
          const v = valves.find((x) => x.id === r.item);
          return (
            <div key={i} className="rounded-lg border border-[#ececec] bg-[#fafafa] p-2">
              <div className="grid grid-cols-[1fr_96px_36px] items-center gap-2 sm:grid-cols-[1fr_120px_36px]">
                <Select className="erp-input !mt-0" value={r.item} onChange={(e) => set(i, { item: e.target.value ? Number(e.target.value) : "" })}>
                  <option value="">Choose {w.one}</option>
                  {valves.filter((x) => !used(i).has(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
                <input
                  className="erp-input !mt-0"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step="1"
                  placeholder="0"
                  value={r.qty}
                  onChange={(e) => set(i, { qty: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && !busy && save()}
                />
                <button type="button" aria-label="Remove row" title="Remove" disabled={rows.length === 1 || busy} onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))} className="grid h-9 w-9 place-items-center rounded-lg text-[#dc2626] hover:bg-[#fef2f2] disabled:opacity-30">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M18 6 6 18M6 6l12 12" /></svg>
                </button>
              </div>
              {v && (
                <div className="mt-1 px-1 text-xs text-[#737373]">
                  In Store {num(v.stock)} · In Plant {num(v.plant ?? 0)} {v.unit}
                  {(v.issue_max ?? 0) > 0 && <span className="ml-2">· Max In Plant {num(v.issue_max ?? 0)}</span>}
                  {Number(r.qty) > v.stock && <span className="ml-2 font-medium text-rose-700">Store has less than this</span>}
                  {(v.issue_max ?? 0) > 0 && (v.plant ?? 0) + (Number(r.qty) || 0) > (v.issue_max ?? 0) && <span className="ml-2 font-medium text-rose-700">Over the Plant limit</span>}
                </div>
              )}
            </div>
          );
        })}
        <button type="button" className="erp-btn erp-btn-secondary mt-1" onClick={() => setRows((cur) => [...cur, { item: "", qty: "" }])} disabled={busy || rows.length >= valves.length}>
          + Add Another {w.one}
        </button>
      </div>

      {err && <p className="mt-3 text-sm text-rose-700">{err}</p>}
      <div className="mt-5 flex flex-col-reverse gap-2 border-t border-[#f0f0f0] pt-4 sm:flex-row sm:items-center sm:justify-between [&>*]:m-0">
        <span className="text-sm text-[#737373]">Total <b className="text-[#0a0a0a]">{num(total)}</b> {valves[0]?.unit ?? "PCS"}</span>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <button type="button" className="erp-btn erp-btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="erp-btn" onClick={save} disabled={busy}>{busy ? <Busy>Saving…</Busy> : editing ? "Save changes" : "Issue To Plant"}</button>
        </div>
      </div>
    </Modal>
  );
}

const monthStart = () => `${todayISO().slice(0, 8)}01`;

/** Issues in a date range, one row per voucher that opens to show its valves. */
export function IssueList({ kind = "valve", reloadKey, canEdit, canDelete, onEdit, onResult, onChanged }: { kind?: IssueKind; reloadKey: number; canEdit: boolean; canDelete: boolean; onEdit: (i: Issue) => void; onResult: (m: Msg) => void; onChanged: () => void }) {
  const w = WORD[kind];
  const confirm = useConfirm();
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(todayISO);
  const [rows, setRows] = useState<Issue[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const d = await api<{ issues: Issue[] }>(`/api/valve-issue?kind=${kind}&from=${from}&to=${to}`).catch(() => null);
    setRows(d?.issues ?? []);
  }, [from, to, kind]);
  useEffect(() => {
    if (from && to && from <= to) load();
  }, [load, reloadKey, from, to]);

  async function remove(no: string) {
    if (!(await confirm({ title: `Delete ${no}?`, body: "The stock goes back to the Store.", confirm: "Delete", danger: true }))) return;
    try {
      await api(`/api/valve-issue?no=${encodeURIComponent(no)}`, { method: "DELETE" });
      onResult({ ok: true, text: `${no} deleted. The stock is back in the Store.` });
      onChanged();
    } catch (e) {
      onResult({ ok: false, text: e instanceof ApiClientError ? e.message : "Failed" });
    }
  }

  const acts = canEdit || canDelete;
  const cols = acts ? 7 : 6;
  const all = (rows ?? []).reduce((s, r) => s + r.total, 0);

  return (
    <div className="erp-panel mt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="mb-1 text-lg font-semibold">{w.list}</h2>
          <p className="erp-hint !mb-0">{kind === "valve" ? "Step 2 (Press) uses valves from the Plant stock, one per pressed tube." : "Step 4 (Packing) uses pouch material from the Plant stock."}</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="erp-label mt-0">From<DateInput className="erp-input w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="erp-label mt-0">To<DateInput className="erp-input w-40" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="erp-table">
          <thead>
            <tr>
              <th className="w-10" />
              <th>Voucher</th>
              <th>Date</th>
              <th>{w.many}</th>
              <th>Total (PCS)</th>
              <th>By</th>
              {acts && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {rows === null && <tr><td colSpan={cols} className="py-6 text-center text-[#a3a3a3]">Loading…</td></tr>}
            {rows?.length === 0 && <tr><td colSpan={cols} className="py-6 text-center text-[#a3a3a3]">Nothing issued between {showDate(from)} and {showDate(to)}.</td></tr>}
            {rows?.map((r) => {
              const isOpen = open === r.voucher_no;
              return (
                <Fragment key={r.voucher_no}>
                  <tr onClick={() => setOpen(isOpen ? null : r.voucher_no)} className={`cursor-pointer ${isOpen ? "bg-[#fafafa]" : ""}`}>
                    <td><ExpandIcon open={isOpen} size="sm" /></td>
                    <td className="whitespace-nowrap font-medium">{r.voucher_no}</td>
                    <td className="whitespace-nowrap tabular-nums">{showDate(r.date)}</td>
                    <td className="max-w-[320px] truncate" title={r.lines.map((l) => l.item).join(", ")}>{r.lines.length === 1 ? r.lines[0].item : `${r.lines.length} ${w.many.toLowerCase()}`}</td>
                    <td className="tabular-nums">{num(r.total)}</td>
                    <td>{r.by}</td>
                    {acts && (
                      <td onClick={(e) => e.stopPropagation()}>
                        <span className="flex items-center gap-1 whitespace-nowrap">
                          {canEdit && <IconAction kind="edit" label="Edit" onClick={() => onEdit(r)} />}
                          {canDelete && <IconAction kind="delete" label="Delete" onClick={() => remove(r.voucher_no)} />}
                        </span>
                      </td>
                    )}
                  </tr>
                  {isOpen && (
                    <tr className="bg-[#fafafa] hover:bg-[#fafafa]">
                      <td />
                      <td colSpan={cols - 1} className="pb-4">
                        <div className="space-y-2">
                          {r.notes && <div className="text-xs text-[#737373]">{r.notes}</div>}
                          <table className="w-full max-w-md overflow-hidden rounded-lg border border-[#e5e5e5] bg-white text-[13px]">
                            <thead>
                              <tr className="text-left text-xs text-[#737373]">
                                <th className="px-3 py-2 font-medium">{w.one}</th>
                                <th className="px-3 py-2 font-medium">Quantity ({r.unit})</th>
                              </tr>
                            </thead>
                            <tbody>
                              {r.lines.map((l) => (
                                <tr key={l.item_id} className="border-t border-[#f0f0f0]">
                                  <td className="px-3 py-2">{l.item}</td>
                                  <td className="px-3 py-2 tabular-nums">{num(l.quantity)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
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
                <td />
                <td colSpan={3}>Total · {rows.length} voucher{rows.length === 1 ? "" : "s"}</td>
                <td className="tabular-nums">{num(all)}</td>
                <td colSpan={cols - 5} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
