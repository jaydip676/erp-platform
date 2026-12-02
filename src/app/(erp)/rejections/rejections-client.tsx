"use client";

import { DateInput } from "@/components/date-input";
import { Modal } from "@/components/modal";
import { AddButton } from "@/components/add-button";
import { IconAction } from "@/components/icon-action";
import { Select } from "@/components/select";
import { Busy } from "@/components/spinner";
import { Banner } from "@/components/banner";
import { useConfirm } from "@/components/confirm";
import { useDateAllowed, useDateLimits } from "@/components/entry-window";
import { useEffect, useState } from "react";
import { SkeletonRows } from "@/components/skeleton";
import { api, ApiClientError } from "@/lib/client-api";
import { useSubmit } from "@/lib/use-submit";
import { showDate, todayISO } from "@/lib/dates";
import { Tabs } from "@/components/tabs";

type Row = {
  date: string;
  voucher_no: string;
  department_name: string;
  product: string;
  type: string;
  quantity: number;
  reason: string | null;
};
type Pending = { product_id: number; size: string; valve: string; pending: number };
type Transfer = { voucher_no: string; date: string; size: string; valve: string; ok: number; second: number; scrap: number; notes: string | null; by: string };
type Repair = { pending: Pending[]; transfers: Transfer[] };

const TYPES = ["REPAIR", "SECOND", "SCRAP"] as const;
const REPAIRED = ["REPAIR_OK", "REPAIR_SECOND", "REPAIR_SCRAP"];
const TYPE_NAME: Record<string, string> = {
  REPAIR: "Repair", SECOND: "Second", SCRAP: "Scrap",
  REPAIR_OK: "Repaired → OK", REPAIR_SECOND: "Repaired → Second", REPAIR_SCRAP: "Repaired → Scrap",
};
const TYPE_TONE: Record<string, string> = {
  REPAIR: "bg-sky-50 text-sky-700", SECOND: "bg-amber-50 text-amber-800", SCRAP: "bg-rose-50 text-rose-700",
  REPAIR_OK: "bg-emerald-50 text-emerald-700", REPAIR_SECOND: "bg-amber-50 text-amber-800", REPAIR_SCRAP: "bg-rose-50 text-rose-700",
};
const n0 = (n: number) => n.toLocaleString("en-IN");
const whole = (v: string) => Math.max(0, Math.floor(Number(v) || 0));

export function RejectionsClient({ canAdd = false, canDelete = false, canRegister = true, canRepair = true }: { canAdd?: boolean; canDelete?: boolean; canRegister?: boolean; canRepair?: boolean }) {
  const today = todayISO();
  const limits = useDateLimits();
  const dateOk = useDateAllowed();
  const confirm = useConfirm();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const pages = [
    ...(canRegister ? [{ id: "register", label: "Rejection Register" }] : []),
    ...(canRepair ? [{ id: "repair", label: "Repair Transfer" }] : []),
  ];
  const [page, setPage] = useState<string>(pages[0]?.id ?? "register");
  const [type, setType] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [repair, setRepair] = useState<Repair | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // The transfer popup.
  const [entering, setEntering] = useState(false);
  const [date, setDate] = useState(today);
  const [pick, setPick] = useState("");
  const [okQty, setOkQty] = useState("");
  const [secondQty, setSecondQty] = useState("");
  const [scrapQty, setScrapQty] = useState("");
  const [notes, setNotes] = useState("");
  const [repairDate, setRepairDate] = useState(todayISO());

  const loadRows = () => {
    if (!from || !to || from > to) return;
    api<Row[]>(`/api/rejections?from=${from}&to=${to}`).then(setRows).catch(() => setRows([]));
  };
  const loadRepair = () => api<Repair>("/api/repair-transfer").then(setRepair).catch(() => setRepair({ pending: [], transfers: [] }));
  useEffect(loadRows, [from, to]);
  useEffect(() => { loadRepair(); }, []);

  const q = query.trim().toLowerCase();
  const inRange = rows ?? [];
  const shown = inRange.filter((r) => (type === "all" || (type === "REPAIRED" ? REPAIRED.includes(r.type) : r.type === type)) && (!q || `${r.product} ${r.voucher_no} ${r.department_name}`.toLowerCase().includes(q)));
  const sum = (t?: string) => inRange.filter((r) => (t ? r.type === t : TYPES.includes(r.type as (typeof TYPES)[number]))).reduce((n, r) => n + r.quantity, 0);
  const waiting = (repair?.pending ?? []).reduce((n, p) => n + p.pending, 0);

  const picked = repair?.pending.find((p) => String(p.product_id) === pick);
  const ok = whole(okQty), second = whole(secondQty), scrap = whole(scrapQty);
  const total = ok + second + scrap;
  const issues: string[] = [];
  if (!date) issues.push("Choose the date.");
  if (!picked) issues.push("Choose the size / valve.");
  else if (total <= 0) issues.push("Enter the PCS for OK, Second or Scrap.");
  else if (total > picked.pending) issues.push(`Only ${n0(picked.pending)} PCS are waiting for repair, but ${n0(total)} PCS are being moved.`);

  const open = (productId?: number) => {
    setDate(todayISO()); setPick(productId ? String(productId) : ""); setOkQty(""); setSecondQty(""); setScrapQty(""); setNotes("");
    setEntering(true);
  };

  const [postOnce, posting] = useSubmit(post);
  async function post() {
    if (issues.length || !picked) return;
    try {
      const d = await api<{ voucher_no: string }>("/api/repair-transfer", {
        method: "POST",
        body: JSON.stringify({ date, size: picked.size, valve: picked.valve, ok, second, scrap, notes: notes || undefined }),
      });
      setMsg({ ok: true, text: `${d.voucher_no} posted: ${picked.size} / ${picked.valve} · ${n0(ok)} back to OK stock, ${n0(second)} Second, ${n0(scrap)} Scrap.` });
      setEntering(false);
      loadRows();
      loadRepair();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiClientError ? e.message : "Could not post. Try again." });
    }
  }

  async function remove(no: string) {
    const go = await confirm({
      title: `Remove ${no}?`,
      body: "The repaired OK PCS leave the stock and the PCS go back to waiting for repair. This is refused if the OK PCS were already used.",
      confirm: "Remove",
      danger: true,
    });
    if (!go) return;
    try {
      await api(`/api/repair-transfer?no=${encodeURIComponent(no)}`, { method: "DELETE" });
      setMsg({ ok: true, text: `${no} removed.` });
      loadRows();
      loadRepair();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiClientError ? e.message : "Could not remove. Try again." });
    }
  }

  const card = (label: string, value: number, tone = "") => (
    <div key={label} className="rounded-xl border border-[#e5e5e5] bg-white px-4 py-3">
      <div className="text-xs text-[#737373]">{label}</div>
      <div className={`mt-0.5 text-xl font-semibold tabular-nums ${tone}`}>{n0(value)} <span className="text-sm font-medium text-[#a3a3a3]">PCS</span></div>
    </div>
  );

  return (
    <div className="space-y-4">
      {pages.length > 1 && <Tabs tabs={pages} value={page} onChange={setPage} />}
      {msg && <Banner ok={msg.ok} onClose={() => setMsg(null)}>{msg.text}</Banner>}

      {page === "register" && (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {card("Total rejected", sum())}
        {TYPES.map((t) => card(TYPE_NAME[t], sum(t)))}
      </div>
      )}

      {page === "repair" && (
      <div className="erp-panel">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-lg font-semibold">Repair transfer</h2>
          {canAdd && <AddButton label="Repair Transfer" onClick={() => open()} />}
        </div>
        <p className="erp-hint">
          Repair PCS from inspection wait here. After repairing, move them: OK ones go back into Quality Approved (Unpacked) stock, the rest are recorded as Second or Scrap.
        </p>
        <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          {card("Waiting for repair", waiting, waiting > 0 ? "text-sky-700" : "")}
          {card("Back to OK stock", inRange.filter((r) => r.type === "REPAIR_OK").reduce((s, r) => s + r.quantity, 0), "text-emerald-700")}
          {card("Became Second", inRange.filter((r) => r.type === "REPAIR_SECOND").reduce((s, r) => s + r.quantity, 0))}
          {card("Became Scrap", inRange.filter((r) => r.type === "REPAIR_SCRAP").reduce((s, r) => s + r.quantity, 0))}
        </div>
        <p className="mb-2 text-xs text-[#737373]">The three cards after “Waiting” follow the dates chosen in the Rejection Register tab ({showDate(from)} to {showDate(to)}).</p>

        <div className="overflow-x-auto rounded-lg border border-[#e5e5e5]">
          <table className="erp-table m-0">
            <thead><tr><th>Size / valve</th><th className="text-right">Waiting PCS</th><th className="w-32" /></tr></thead>
            <tbody>
              {repair === null && <SkeletonRows rows={3} cols={3} />}
              {repair !== null && repair.pending.length === 0 && <tr><td colSpan={3} className="py-6 text-center text-[#a3a3a3]">No PCS are waiting for repair.</td></tr>}
              {repair?.pending.map((p) => (
                <tr key={p.product_id}>
                  <td className="font-medium">{p.size} <span className="text-[#737373]">/ {p.valve}</span></td>
                  <td className="text-right font-semibold tabular-nums">{n0(p.pending)}</td>
                  <td className="text-right">{canAdd && <button type="button" className="erp-btn erp-btn-secondary mt-0 h-9 px-3 text-sm" onClick={() => open(p.product_id)}>Transfer</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {repair && (
          <>
            <div className="mb-2 mt-5 flex flex-wrap items-end justify-between gap-3">
              <h3 className="m-0 text-sm font-semibold">Repair transfers on {showDate(repairDate)}</h3>
              <label className="erp-label mt-0">Date<DateInput className="erp-input w-40" value={repairDate} onChange={(e) => setRepairDate(e.target.value)} /></label>
            </div>
            <div className="overflow-x-auto rounded-lg border border-[#e5e5e5]">
              <table className="erp-table m-0">
                <thead><tr><th>Date</th><th>Voucher</th><th>Size / valve</th><th className="text-right">OK</th><th className="text-right">Second</th><th className="text-right">Scrap</th><th className="hidden lg:table-cell">By</th><th className="w-24" /></tr></thead>
                <tbody>
                  {repair.transfers.filter((t) => t.date === repairDate).map((t) => (
                    <tr key={t.voucher_no}>
                      <td className="whitespace-nowrap tabular-nums">{showDate(t.date)}</td>
                      <td className="whitespace-nowrap font-medium">{t.voucher_no}</td>
                      <td>{t.size} <span className="text-[#737373]">/ {t.valve}</span></td>
                      <td className="text-right tabular-nums text-emerald-700">{n0(t.ok)}</td>
                      <td className="text-right tabular-nums">{n0(t.second)}</td>
                      <td className="text-right tabular-nums">{n0(t.scrap)}</td>
                      <td className="hidden text-[#737373] lg:table-cell">{t.by}</td>
                      <td className="text-right">{canDelete && dateOk(t.date) && <IconAction kind="delete" label="Remove" onClick={() => remove(t.voucher_no)} />}</td>
                    </tr>
                  ))}
                  {repair.transfers.filter((t) => t.date === repairDate).length === 0 && <tr><td colSpan={8} className="py-6 text-center text-[#a3a3a3]">No repair transfers on {showDate(repairDate)}.</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      )}

      {page === "register" && (
      <div className="erp-panel">
        <h2 className="mb-1 text-lg font-semibold">Rejection register</h2>
        <p className="erp-hint">Repair, Second and Scrap from inspection, each linked to the production voucher that recorded it. Repaired PCS show as “Repaired →”.</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="erp-label">
            From
            <DateInput className="erp-input w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="erp-label">
            To
            <DateInput className="erp-input w-40" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </label>
          <Tabs
            className="pb-0.5"
            tabs={[{ id: "all", label: "All" }, ...TYPES.map((t) => ({ id: t, label: TYPE_NAME[t] })), { id: "REPAIRED", label: "Repaired" }]}
            value={type}
            onChange={setType}
          />
          <input className="erp-input ml-auto mt-0 w-56" placeholder="Search size, voucher…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="overflow-x-auto">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Voucher</th>
                <th>Department</th>
                <th>Size / valve</th>
                <th>Type</th>
                <th className="text-right">PCS</th>
                <th>Remarks</th>
              </tr>
            </thead>
            <tbody>
              {rows === null && <SkeletonRows rows={6} cols={7} />}
              {rows !== null && shown.length === 0 && (
                <tr><td colSpan={7} className="py-6 text-center text-[#a3a3a3]">No rejections between {showDate(from)} and {showDate(to)}.</td></tr>
              )}
              {shown.map((r, i) => (
                <tr key={`${r.voucher_no}-${r.type}-${i}`}>
                  <td className="whitespace-nowrap tabular-nums">{showDate(r.date)}</td>
                  <td className="whitespace-nowrap font-medium">{r.voucher_no}</td>
                  <td className="text-[#737373]">{r.department_name}</td>
                  <td>{r.product}</td>
                  <td><span className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ${TYPE_TONE[r.type] ?? "bg-[#f5f5f5]"}`}>{TYPE_NAME[r.type] ?? r.type}</span></td>
                  <td className="text-right tabular-nums font-semibold">{r.quantity.toLocaleString("en-IN")}</td>
                  <td className="text-[#737373]">{r.reason ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {entering && (
        <Modal title="Repair transfer" onClose={() => setEntering(false)} busy={posting} size="md">
          <div className="space-y-3">
            <p className="erp-hint">Move PCS that were repaired. OK ones go back into Quality Approved (Unpacked) stock, ready for packing.</p>
            {repair && repair.pending.length === 0 && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">No PCS are waiting for repair yet. Repair PCS appear here after an inspection records them.</p>
            )}
            <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
              <label className="erp-label">
                Date
                <DateInput className="erp-input" {...limits} value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
              <label className="erp-label">
                Size / valve
                <Select className="erp-input" value={pick} onChange={(e) => setPick(e.target.value)}>
                  <option value="">Select</option>
                  {repair?.pending.map((p) => <option key={p.product_id} value={p.product_id}>{p.size} / {p.valve} · {n0(p.pending)} waiting</option>)}
                </Select>
              </label>
            </div>
            {picked && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5e5e5] bg-[#fafafa] px-3 py-2 text-sm">
                <span>Waiting for repair: <b className="tabular-nums">{n0(picked.pending)} PCS</b></span>
                <button type="button" className="text-xs font-semibold text-[#171717] underline" onClick={() => { setOkQty(String(picked.pending)); setSecondQty(""); setScrapQty(""); }}>All OK</button>
              </div>
            )}
            <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
              {([
                ["Back to OK PCS", okQty, setOkQty],
                ["To Second PCS", secondQty, setSecondQty],
                ["To Scrap PCS", scrapQty, setScrapQty],
              ] as const).map(([label, value, set]) => (
                <label key={label} className="erp-label">
                  {label}
                  <input
                    className="erp-input"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    step={1}
                    placeholder="0"
                    value={value}
                    onChange={(e) => set(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); postOnce(); } }}
                  />
                </label>
              ))}
            </div>
            {picked && total > 0 && total <= picked.pending && (
              <p className="text-xs text-[#737373]">Moving <b>{n0(total)}</b> PCS. Still waiting after this: <b>{n0(picked.pending - total)}</b> PCS.</p>
            )}
            <label className="erp-label">Remarks
              <input className="erp-input" value={notes} placeholder="Optional" onChange={(e) => setNotes(e.target.value)} />
            </label>
            {issues.length > 0 && (picked || total > 0) && <ul className="list-disc pl-5 text-xs font-semibold text-red-700">{issues.map((t) => <li key={t}>{t}</li>)}</ul>}
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" className="erp-btn mt-0" onClick={postOnce} disabled={posting || issues.length > 0 || !repair || repair.pending.length === 0}>
                {posting ? <Busy>Posting…</Busy> : "Post repair transfer"}
              </button>
              <button type="button" className="erp-btn erp-btn-secondary mt-0" onClick={() => setEntering(false)} disabled={posting}>Cancel</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
