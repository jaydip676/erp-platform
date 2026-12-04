"use client";

import { useCallback, useEffect, useState } from "react";
import { Select } from "@/components/select";
import { DateInput } from "@/components/date-input";
import { Busy } from "@/components/spinner";
import { Banner } from "@/components/banner";
import { VoucherAdminActions } from "@/components/voucher-admin";
import { IconAction } from "@/components/icon-action";
import { useDateAllowed, useDateLimits } from "@/components/entry-window";
import { SkeletonRows } from "@/components/skeleton";
import { api, ApiClientError } from "@/lib/client-api";
import { showDate, todayISO } from "@/lib/dates";

type Info = { weight_kg: number; balance: number; room: { batch_no: string; room_kg: number }[]; room_kg: number };
type Entry = { voucher_no: string; items: string; output: number; consumed_kg: number; notes: string | null; status: string; date: string };

function plan(room: { batch_no: string; room_kg: number }[], kg: number) {
  const out: { batch_no: string; kg: number }[] = [];
  let left = kg;
  for (const r of room) {
    if (left <= 0.00005) break;
    const k = Math.min(r.room_kg, left);
    out.push({ batch_no: r.batch_no, kg: Number(k.toFixed(4)) });
    left -= k;
  }
  return out;
}

const num = (n: number) => Number(n.toFixed(3)).toLocaleString("en-IN");

/** Step 2.2: green tubes found defective are taken out of the green stock and their compound goes back to the final batches they were made from. */
export function DefectiveGreen({ sizes, canAdd, canEdit, canDelete, onPosted }: { sizes: string[]; canAdd: boolean; canEdit: boolean; canDelete: boolean; onPosted: () => void }) {
  const limits = useDateLimits();
  const dateOk = useDateAllowed();
  const [listDate, setListDate] = useState(() => todayISO());
  const [date, setDate] = useState(() => todayISO());
  const [size, setSize] = useState("");
  const [qty, setQty] = useState("");
  const [notes, setNotes] = useState("");
  const [info, setInfo] = useState<Info | null>(null);
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [key, setKey] = useState(0);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState<Entry | null>(null);

  useEffect(() => {
    if (!size && sizes[0]) setSize(sizes[0]);
  }, [sizes, size]);

  const loadInfo = useCallback(() => {
    if (!size) return setInfo(null);
    api<Info>(`/api/defective-green?size=${encodeURIComponent(size)}`).then(setInfo).catch(() => setInfo(null));
  }, [size]);
  useEffect(() => loadInfo(), [loadInfo, key]);

  useEffect(() => {
    api<Entry[]>(`/api/vouchers?type=DEFECTIVE_GREEN&from=${listDate}&to=${listDate}&limit=200`).then(setRows).catch(() => setRows([]));
  }, [listDate, key]);

  // While editing, the tubes the entry already took count as available again.
  const back = editing && editing.items.split(",")[0].trim() === size ? editing.output : 0;
  const available = info ? info.balance + back : 0;
  const pcs = Math.floor(Number(qty)) || 0;
  const kg = info && info.weight_kg > 0 ? Number((pcs * info.weight_kg).toFixed(3)) : 0;

  function startEdit(e: Entry) {
    setEditing(e);
    setDate(e.date);
    setSize(e.items.split(",")[0].trim());
    setQty(String(e.output));
    setNotes((e.notes ?? "").replace(/\s*·?\s*Edited from [A-Z0-9-]+/g, "").replace(/\s*Replaced by [A-Z0-9-]+\.?/g, "").trim());
    setMsg(null);
    setErr("");
  }
  function cancelEdit() {
    setEditing(null);
    setErr("");
    setQty("");
    setNotes("");
  }

  async function post() {
    if (!size) return setErr("Select a size.");
    if (!(pcs > 0)) return setErr("Enter the defective green tubes PCS.");
    setErr("");
    setBusy(true);
    try {
      const d = await api<{ voucher_no: string; qty: number; kg: number; returned: { batch_no: string; kg: number }[] }>(editing ? `/api/defective-green?no=${encodeURIComponent(editing.voucher_no)}` : "/api/defective-green", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify({ date, size, qty: pcs, notes: notes.trim() || undefined }),
      });
      setMsg({ ok: true, text: `${editing ? `${editing.voucher_no} changed. It is now ` : ""}${d.voucher_no} saved: ${num(d.qty)} defective green tubes of ${size} taken out. ${num(d.kg)} KG went back to ${d.returned.map((r) => `${r.batch_no} (${num(r.kg)})`).join(", ")}.` });
      setQty("");
      setNotes("");
      setEditing(null);
      setKey((k) => k + 1);
      onPosted();
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  const live = (rows ?? []).filter((r) => r.status !== "VOID");
  const showActions = canEdit || canDelete;

  return (
    <div className="space-y-4">
      {canAdd && (
        <div className="erp-panel">
          <h2 className="mb-1 text-lg font-semibold">{editing ? `Edit ${editing.voucher_no}` : "Defective Green Tubes"}</h2>
          <p className="erp-hint">Defective green tubes leave the green tube stock. Their KG (PCS × the size&apos;s standard KG) goes back as compound into the final batches this size was made from (the last batch used first), to be used again at Step 1.</p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="erp-label mt-0">
              Date
              <DateInput className="erp-input" {...limits} value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="erp-label mt-0">
              Size
              <Select className="erp-input" value={size} onChange={(e) => setSize(e.target.value)}>
                {sizes.map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </label>
            <label className="erp-label mt-0">
              KG (Standard KG × PCS)
              <input className="erp-input bg-[#f5f5f5]" readOnly value={info && info.weight_kg > 0 ? `${num(kg)} KG` : ""} placeholder="Set KG on the product list" />
            </label>
            <label className="erp-label">
              Available Green Tubes (PCS)
              <input className="erp-input bg-[#f5f5f5]" readOnly value={info ? num(available) : ""} />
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
              Remarks
              <input className="erp-input" placeholder="Optional" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>
          <div className="mt-3 rounded-lg border border-[#ececec] bg-[#fafafa] p-3 text-sm">
            <div className="text-xs font-medium uppercase tracking-wide text-[#a3a3a3]">Will post</div>
            {pcs > 0 && info ? (
              <div className="mt-1">
                {num(pcs)} PCS of {size} leave the green tube stock{pcs > available ? <span className="ml-2 font-medium text-rose-700">Only {num(available)} available</span> : null}. {num(kg)} KG
                ({info.weight_kg} KG each) go back to the original batches:{" "}
                {plan(info.room, kg).map((r) => `${r.batch_no} (${num(r.kg)})`).join(", ") || "none"}.
                {kg > info.room_kg + 0.0005 ? <span className="ml-2 font-medium text-rose-700">Only {num(info.room_kg)} KG can go back.</span> : null}
              </div>
            ) : (
              <div className="mt-1 text-[#a3a3a3]">Enter the defective PCS to see what will be posted.</div>
            )}
          </div>
          {err && <p className="mt-3 text-sm text-rose-700">{err}</p>}
          <div className="mt-3 flex flex-wrap gap-2 [&>*]:m-0">
            <button type="button" className="erp-btn" onClick={post} disabled={busy || !dateOk(date)}>
              {busy ? <Busy>{editing ? "Saving…" : "Posting…"}</Busy> : editing ? "Save Changes" : "Post Voucher"}
            </button>
            {editing && <button type="button" className="erp-btn erp-btn-secondary" onClick={cancelEdit} disabled={busy}>Cancel</button>}
          </div>
          {msg && <Banner ok={msg.ok} onClose={() => setMsg(null)}>{msg.text}</Banner>}
        </div>
      )}

      <div className="erp-panel">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h3 className="text-base font-semibold">Defective Entries on {showDate(listDate)}</h3>
        <label className="erp-label mt-0">Date<DateInput className="erp-input w-40" value={listDate} onChange={(e) => setListDate(e.target.value)} /></label>
      </div>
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
            {rows && live.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-[#a3a3a3]">No defective green tubes on {showDate(listDate)}.</td></tr>}
            {live.map((e) => (
              <tr key={e.voucher_no}>
                <td className="whitespace-nowrap font-medium">{e.voucher_no}</td>
                <td>{e.items.split(",")[0] || "–"}</td>
                <td className="text-right tabular-nums">{num(e.output)}</td>
                <td className="text-right tabular-nums">{num(e.consumed_kg)}</td>
                <td className="text-[#737373]">{e.notes || ""}</td>
                {showActions && (
                  <td className="text-right">
                    <span className="flex items-center justify-end gap-1">
                      {canEdit && dateOk(e.date) && <IconAction kind="edit" label="Edit" onClick={() => startEdit(e)} />}
                      {canDelete && <VoucherAdminActions canEdit={false} canDelete v={{ ...e, type_code: "DEFECTIVE_GREEN" }} onResult={setMsg} onChanged={() => { setKey((k) => k + 1); onPosted(); }} />}
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </div>
    </div>
  );
}
