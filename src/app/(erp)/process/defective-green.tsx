"use client";

import { useCallback, useEffect, useState } from "react";
import { Select } from "@/components/select";
import { DateInput } from "@/components/date-input";
import { Busy } from "@/components/spinner";
import { Banner } from "@/components/banner";
import { VoucherAdminActions } from "@/components/voucher-admin";
import { useDateAllowed, useDateLimits } from "@/components/entry-window";
import { SkeletonRows } from "@/components/skeleton";
import { api, ApiClientError } from "@/lib/client-api";
import { showDate, todayISO } from "@/lib/dates";

type Info = { weight_kg: number; balance: number };
type Entry = { voucher_no: string; items: string; output: number; consumed_kg: number; notes: string | null; status: string; date: string };

const num = (n: number) => Number(n.toFixed(3)).toLocaleString("en-IN");

/** Step 2: green tubes found defective are taken out of the green stock and their compound goes to FB-DEFECTIVE. */
export function DefectiveGreen({ sizes, canEdit, canDelete, onPosted }: { sizes: string[]; canEdit: boolean; canDelete: boolean; onPosted: () => void }) {
  const limits = useDateLimits();
  const dateOk = useDateAllowed();
  const [date, setDate] = useState(() => todayISO());
  const [size, setSize] = useState("");
  const [qty, setQty] = useState("");
  const [notes, setNotes] = useState("");
  const [info, setInfo] = useState<Info | null>(null);
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [key, setKey] = useState(0);

  useEffect(() => {
    if (!size && sizes[0]) setSize(sizes[0]);
  }, [sizes, size]);

  const loadInfo = useCallback(() => {
    if (!size) return setInfo(null);
    api<Info>(`/api/defective-green?size=${encodeURIComponent(size)}`).then(setInfo).catch(() => setInfo(null));
  }, [size]);
  useEffect(() => loadInfo(), [loadInfo, key]);

  useEffect(() => {
    api<Entry[]>(`/api/vouchers?type=DEFECTIVE_GREEN&from=${date}&to=${date}&limit=200`).then(setRows).catch(() => setRows([]));
  }, [date, key]);

  const pcs = Math.floor(Number(qty)) || 0;
  const kg = info && info.weight_kg > 0 ? Number((pcs * info.weight_kg).toFixed(3)) : 0;

  async function post() {
    if (!size) return setMsg({ ok: false, text: "Select a size." });
    if (!(pcs > 0)) return setMsg({ ok: false, text: "Enter the defective green tubes PCS." });
    setBusy(true);
    try {
      const d = await api<{ voucher_no: string; qty: number; kg: number; batch_no: string }>("/api/defective-green", {
        method: "POST",
        body: JSON.stringify({ date, size, qty: pcs, notes: notes.trim() || undefined }),
      });
      setMsg({ ok: true, text: `${d.voucher_no} saved: ${num(d.qty)} defective green tubes of ${size} taken out. ${num(d.kg)} KG added to ${d.batch_no}.` });
      setQty("");
      setNotes("");
      setKey((k) => k + 1);
      onPosted();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiClientError ? e.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }

  const live = (rows ?? []).filter((r) => r.status !== "VOID");
  const showActions = canEdit || canDelete;

  return (
    <div className="erp-panel">
      <h2 className="mb-1 text-lg font-semibold">Defective Green Tubes</h2>
      <p className="erp-hint">Takes defective green tubes out of the green tube stock. Their KG (PCS × the size&apos;s standard KG) goes back as compound into the FB-DEFECTIVE final batch, to be used again at Step 1.</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <label className="erp-label">
          Date
          <DateInput className="erp-input" {...limits} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="erp-label">
          Size
          <Select className="erp-input" value={size} onChange={(e) => setSize(e.target.value)}>
            {sizes.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </label>
        <label className="erp-label">
          Available Green Tubes (PCS)
          <input className="erp-input bg-[#f5f5f5]" readOnly value={info ? num(info.balance) : ""} />
        </label>
        <label className="erp-label">
          Defective Green Tubes (PCS)
          <input
            className="erp-input"
            type="number"
            inputMode="numeric"
            min={0}
            step="1"
            placeholder="0"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !busy && post()}
          />
        </label>
        <label className="erp-label">
          KG (Standard KG × PCS)
          <input className="erp-input bg-[#f5f5f5]" readOnly value={info && info.weight_kg > 0 ? `${num(kg)} KG` : ""} placeholder="Set KG on the product list" />
        </label>
        <label className="erp-label">
          Remarks
          <input className="erp-input" placeholder="Optional" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>
      <div className="mt-3 rounded-lg border border-[#ececec] bg-[#fafafa] p-3 text-sm">
        <div className="text-xs font-medium uppercase tracking-wide text-[#a3a3a3]">Will post</div>
        {pcs > 0 && info ? (
          <div className="mt-1">
            {num(pcs)} PCS of {size} leave the green tube stock{pcs > info.balance ? <span className="ml-2 font-medium text-rose-700">Only {num(info.balance)} available</span> : null}. {num(kg)} KG
            ({info.weight_kg} KG each) go into FB-DEFECTIVE.
          </div>
        ) : (
          <div className="mt-1 text-[#a3a3a3]">Enter the defective PCS to see what will be posted.</div>
        )}
      </div>
      {msg && <Banner ok={msg.ok} onClose={() => setMsg(null)}>{msg.text}</Banner>}
      <button type="button" className="erp-btn" onClick={post} disabled={busy || !dateOk(date)}>
        {busy ? <Busy>Posting…</Busy> : "Post Defective Tubes"}
      </button>

      <h3 className="mt-5 text-base font-semibold">Defective Entries on {showDate(date)}</h3>
      <div className="overflow-x-auto">
        <table className="erp-table">
          <thead>
            <tr>
              <th>Voucher</th>
              <th>Size</th>
              <th className="text-right">PCS</th>
              <th className="text-right">KG</th>
              <th>Remarks</th>
              {showActions && <th className="w-28" />}
            </tr>
          </thead>
          <tbody>
            {rows === null && <SkeletonRows rows={2} cols={5} />}
            {rows && live.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-[#a3a3a3]">No defective green tubes on {showDate(date)}.</td></tr>}
            {live.map((e) => (
              <tr key={e.voucher_no}>
                <td className="whitespace-nowrap font-medium">{e.voucher_no}</td>
                <td>{e.items.split(",")[0] || "–"}</td>
                <td className="text-right tabular-nums">{num(e.output)}</td>
                <td className="text-right tabular-nums">{num(e.consumed_kg)}</td>
                <td className="text-[#737373]">{e.notes || ""}</td>
                {showActions && (
                  <td className="text-right">
                    <VoucherAdminActions canEdit={canEdit} canDelete={canDelete} v={{ ...e, type_code: "DEFECTIVE_GREEN" }} onResult={setMsg} onChanged={() => { setKey((k) => k + 1); onPosted(); }} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
