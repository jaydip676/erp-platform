"use client";

import { Modal } from "@/components/modal";
import { AddButton } from "@/components/add-button";
import { IconAction } from "@/components/icon-action";
import { Select } from "@/components/select";
import { DateInput } from "@/components/date-input";
import { Busy } from "@/components/spinner";
import { useDateAllowed, useDateLimits } from "@/components/entry-window";
import { useEffect, useMemo, useState } from "react";
import { api, ApiClientError } from "@/lib/client-api";
import { useSubmit } from "@/lib/use-submit";
import { Banner } from "@/components/banner";
import { useConfirm } from "@/components/confirm";
import { showDate, todayISO } from "@/lib/dates";
import { GREEN_TUBE_TRANSFERS, splitByShare } from "@/lib/erp/transfer-map";

type StockRow = { itemType: string; itemId: number; department: string; balance: number };
let keySeq = 0;
const nextKey = () => ++keySeq;

type Product = { id: number; size: string; valve_type: string; brand?: string };
type Transfer = { voucher_no: string; date: string; status: string; by: string; from_size: string; from_qty: number; to: { size: string; qty: number }[]; notes: string | null };
type Target = { key: number; size: string; valve: string; qty: string };

const byNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function TransferClient({ canAdd = false, canDelete = false }: { canAdd?: boolean; canDelete?: boolean }) {
  const limits = useDateLimits();
  const [entering, setEntering] = useState(false);
  const dateOk = useDateAllowed();
  const confirm = useConfirm();
  const [sizes, setSizes] = useState<string[]>([]);
  const [sizeValves, setSizeValves] = useState<Record<string, string[]>>({});
  const [allValves, setAllValves] = useState<string[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [list, setList] = useState<Transfer[]>([]);
  const [date, setDate] = useState(todayISO());
  const [logDate, setLogDate] = useState(todayISO());
  const [from, setFrom] = useState("");
  const [qty, setQty] = useState("");
  const [targets, setTargets] = useState<Target[]>([]);
  const [auto, setAuto] = useState(true);
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => {
    api<StockRow[]>("/api/stock").then((r) => setStock(Array.isArray(r) ? r : [])).catch(() => setStock([]));
    api<Product[]>("/api/products").then((r) => setProducts(Array.isArray(r) ? r : [])).catch(() => setProducts([]));
    api<Transfer[]>("/api/stock-transfer").then(setList).catch(() => setList([]));
  };
  useEffect(() => {
    load();
    api<{ name: string; group: string }[]>("/api/masters/inventory?group=Finished%20Goods")
      .then((rows) => setSizes([...new Set((Array.isArray(rows) ? rows : []).map((r) => r.name).filter(Boolean))].sort(byNumber)))
      .catch(() => setSizes([]));
    api<{ size: string; valve?: string }[]>("/api/catalog")
      .then((rows) => {
        const by: Record<string, string[]> = {};
        for (const r of Array.isArray(rows) ? rows : []) {
          const v = (r.valve ?? "").trim();
          if (!r.size || !v) continue;
          (by[r.size] ??= []);
          if (!by[r.size].includes(v)) by[r.size].push(v);
        }
        setSizeValves(by);
      })
      .catch(() => setSizeValves({}));
    api<{ name: string }[]>("/api/masters/inventory?group=Store%20Item")
      .then((rows) => setAllValves([...new Set((Array.isArray(rows) ? rows : []).map((r) => r.name).filter(Boolean))].sort(byNumber)))
      .catch(() => setAllValves([]));
  }, []);

  // Unpacked tubes (after Step 3, waiting for Packing): PCS per size / valve.
  const green = useMemo(() => {
    const label = new Map(products.filter((p) => p.valve_type && !p.brand).map((p) => [p.id, `${p.size}|${p.valve_type}`]));
    const m = new Map<string, number>();
    for (const r of stock) {
      if (r.itemType !== "PRODUCT" || r.department !== "QC") continue;
      const k = label.get(r.itemId);
      if (k && r.balance > 0) m.set(k, (m.get(k) ?? 0) + r.balance);
    }
    return m;
  }, [stock, products]);
  const sources = [...green.keys()].sort(byNumber); // "size|valve"
  const [fromSize, fromValve] = from.split("|");
  const showFrom = (k: string) => k.replace("|", " / ");
  const valvesFor = (size: string) => (sizeValves[size]?.length ? sizeValves[size] : allValves);
  // The valve a target size gets by default: the same valve when that size takes it, else its first valve.
  const valveFor = (size: string, want: string) => { const o = valvesFor(size); return o.includes(want) ? want : (o[0] ?? want); };
  const available = green.get(from) ?? 0;
  const suggested = GREEN_TUBE_TRANSFERS[fromSize] ?? [];

  // Fill the target sizes from the usual split whenever the source changes, or the PCS while untouched.
  const fill = (key: string, pcs: number) => {
    const [size, valve] = key.split("|");
    const s = GREEN_TUBE_TRANSFERS[size] ?? [];
    const split = splitByShare(pcs, s.map((x) => x.share));
    setTargets(s.length ? s.map((x, i) => ({ key: nextKey(), size: x.size, valve: valveFor(x.size, valve), qty: pcs ? String(split[i]) : "" })) : [{ key: nextKey(), size: "", valve: "", qty: pcs ? String(pcs) : "" }]);
    setAuto(true);
  };
  useEffect(() => {
    if (!from && sources.length) {
      const first = sources.find((s) => GREEN_TUBE_TRANSFERS[s.split("|")[0]]) ?? sources[0];
      setFrom(first);
      setQty(String(green.get(first) ?? ""));
      fill(first, green.get(first) ?? 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources.join("|"), from]);

  const chooseFrom = (key: string) => {
    setFrom(key);
    const pcs = green.get(key) ?? 0;
    setQty(pcs ? String(pcs) : "");
    fill(key, pcs);
  };
  const changeQty = (value: string) => {
    setQty(value);
    if (auto) {
      const pcs = Math.max(0, Math.floor(Number(value) || 0));
      const split = splitByShare(pcs, suggested.length === targets.length ? suggested.map((x) => x.share) : targets.map(() => 1));
      setTargets((cur) => cur.map((t, i) => ({ ...t, qty: pcs ? String(split[i]) : "" })));
    }
  };
  const update = (key: number, patch: Partial<Target>) => {
    setAuto(false);
    setTargets((cur) =>
      cur.map((t) => {
        if (t.key !== key) return t;
        const next = { ...t, ...patch };
        // A new size takes the source valve when it can, otherwise its first valve.
        if (patch.size !== undefined) next.valve = valveFor(patch.size, fromValve || t.valve);
        return next;
      }),
    );
  };

  const pcs = Math.floor(Number(qty) || 0);
  const filled = targets.filter((t) => t.size && t.valve && Number(t.qty) > 0);
  const total = filled.reduce((s, t) => s + Math.floor(Number(t.qty)), 0);
  const issues: string[] = [];
  if (!from) issues.push("Choose the size and valve to convert from.");
  if (pcs <= 0) issues.push("Enter the PCS to convert.");
  else if (pcs > available) issues.push(`Only ${available} PCS of ${showFrom(from)} are in Unpacked stock.`);
  if (filled.length === 0) issues.push("Choose at least one size and valve to convert to, with its PCS.");
  if (targets.some((t) => t.size === fromSize && t.valve === fromValve)) issues.push("A size and valve cannot be converted to itself.");
  const chosen = targets.filter((t) => t.size).map((t) => `${t.size}|${t.valve}`);
  if (new Set(chosen).size !== chosen.length) issues.push("Each size and valve can be listed once.");
  if (pcs > 0 && filled.length > 0 && total !== pcs) issues.push(`The sizes add up to ${total} PCS, but ${pcs} PCS are being converted. They must match.`);

  const missing = suggested.filter((s) => !sizes.includes(s.size)).map((s) => s.size);
  if (targets.some((t) => t.size && !t.valve)) issues.push("Choose the valve for every size.");
  const unknown = filled.filter((t) => !sizes.includes(t.size)).map((t) => t.size);
  if (unknown.length) issues.push(`${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not in Item Master (Finished Goods). Add ${unknown.length === 1 ? "it" : "them"} there or choose another size.`);

  const [postOnce, posting] = useSubmit(post);
  async function post() {
    if (issues.length) return;
    try {
      const d = await api<{ voucher_no: string }>("/api/stock-transfer", {
        method: "POST",
        body: JSON.stringify({ date, from_size: fromSize, from_valve: fromValve, from_qty: pcs, to: filled.map((t) => ({ size: t.size, valve: t.valve, qty: Math.floor(Number(t.qty)) })), notes: notes || undefined }),
      });
      setMsg({ ok: true, text: `${d.voucher_no} posted: ${pcs} PCS of ${showFrom(from)} converted to ${filled.map((t) => `${t.size} / ${t.valve} (${t.qty})`).join(", ")}.` });
      setNotes("");
      setFrom("");
      setEntering(false);
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiClientError ? e.message : "Could not post. Try again." });
    }
  }

  async function remove(no: string) {
    if (!(await confirm({ title: `Remove ${no}?`, body: "The PCS go back to the original size. This is refused if the new sizes were already packed.", confirm: "Remove", danger: true }))) return;
    try {
      await api(`/api/stock-transfer?no=${encodeURIComponent(no)}`, { method: "DELETE" });
      setMsg({ ok: true, text: `${no} removed.` });
      setFrom("");
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiClientError ? e.message : "Could not remove. Try again." });
    }
  }

  return (
    <div className="space-y-4">
      {msg && <Banner ok={msg.ok} onClose={() => setMsg(null)}>{msg.text}</Banner>}
      {canAdd && entering && (
      <Modal title="New size conversion" onClose={() => setEntering(false)} busy={posting} size="lg">
      <div>
        <p className="erp-hint">Moves unpacked tubes (after Step 3, waiting for Packing) from one size and valve to one or more others. The PCS taken out must equal the PCS added. Usual sizes are suggested first; any other size can be chosen.</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="erp-label">
            Date
            <DateInput className="erp-input" {...limits} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="erp-label">
            Convert from (size / valve)
            <Select className="erp-input" value={from} onChange={(e) => chooseFrom(e.target.value)}>
              {sources.length === 0 && <option value="">No unpacked tubes in stock</option>}
              {sources.map((s) => (
                <option key={s} value={s}>{showFrom(s)} · {green.get(s)} PCS</option>
              ))}
            </Select>
          </label>
          <label className="erp-label">
            PCS to convert
            <input className="erp-input" type="number" min={1} step={1} value={qty} placeholder="0" onChange={(e) => changeQty(e.target.value)} />
            {from && <span className="mt-1 block text-xs font-normal text-[#737373]">{available} PCS of {showFrom(from)} available</span>}
          </label>
        </div>

        <div className="mt-4 text-sm font-semibold">Convert To</div>
        <div className="mt-2 space-y-2">
          {targets.map((t) => (
            <div key={t.key} className="grid grid-cols-[1fr_1fr_2rem] items-center gap-2 md:max-w-2xl md:grid-cols-[1fr_1fr_8rem_2rem]">
              <Select className="erp-input m-0" value={t.size} onChange={(e) => update(t.key, { size: e.target.value })}>
                <option value="">Choose size…</option>
                {suggested.length > 0 && (
                  <optgroup label={`Usual for ${fromSize}`}>
                    {suggested.map((s) => (
                      <option key={s.size} value={s.size} disabled={!sizes.includes(s.size)}>
                        {s.size}{sizes.includes(s.size) ? "" : " (not in Item Master)"}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Other sizes">
                  {sizes.filter((s) => s !== fromSize && !suggested.some((x) => x.size === s)).map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </optgroup>
              </Select>
              <Select className="erp-input m-0" value={t.valve} onChange={(e) => update(t.key, { valve: e.target.value })}>
                <option value="">Valve…</option>
                {(valvesFor(t.size).includes(t.valve) || !t.valve ? valvesFor(t.size) : [t.valve, ...valvesFor(t.size)]).map((v) => <option key={v} value={v}>{v}</option>)}
              </Select>
              <input className="erp-input m-0 text-right max-md:col-span-2" type="number" min={1} step={1} placeholder="PCS" value={t.qty} onChange={(e) => update(t.key, { qty: e.target.value })} />
              <button
                type="button"
                aria-label="Remove size"
                className="text-sm font-semibold text-[#a3a3a3] hover:text-rose-700 disabled:opacity-30"
                disabled={targets.length === 1}
                onClick={() => { setAuto(false); setTargets((cur) => cur.filter((x) => x.key !== t.key)); }}
              >
                ✕
              </button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="erp-btn erp-btn-secondary" onClick={() => { setAuto(false); setTargets((cur) => [...cur, { key: nextKey(), size: "", valve: "", qty: "" }]); }}>
              + Add size
            </button>
            {suggested.length > 0 && (
              <button type="button" className="erp-btn erp-btn-secondary" onClick={() => fill(from, pcs)}>
                Use usual split
              </button>
            )}
          </div>
          {missing.length > 0 && <p className="text-xs font-semibold text-amber-700">{missing.join(", ")} {missing.length === 1 ? "is" : "are"} not in Item Master (Finished Goods). Add {missing.length === 1 ? "it" : "them"} there to use {missing.length === 1 ? "it" : "them"}.</p>}
        </div>

        <label className="erp-label mt-3 block md:max-w-xl">
          Remarks
          <input className="erp-input" value={notes} placeholder="Optional" onChange={(e) => setNotes(e.target.value)} />
        </label>

        <div className="mt-4 rounded-lg border border-[#e5e5e5] bg-[#fafafa] px-4 py-3 text-sm">
          <div className="text-xs font-medium uppercase tracking-wide text-[#a3a3a3]">Will post</div>
          {pcs > 0 && from ? (
            <div className="mt-1 text-[#171717]">
              <b>{pcs}</b> PCS of <b>{showFrom(from)}</b> out → {filled.length ? filled.map((t, i) => <span key={t.key}>{i ? ", " : ""}<b>{t.size} / {t.valve}</b> {t.qty} PCS</span>) : "—"}
            </div>
          ) : (
            <div className="mt-1 text-[#a3a3a3]">Choose a size, valve and PCS to see the conversion.</div>
          )}
          {issues.length > 0 && pcs > 0 && <ul className="mt-1 list-disc pl-5 text-xs font-semibold text-rose-700">{issues.map((x) => <li key={x}>{x}</li>)}</ul>}
        </div>
        <div className="erp-sticky-bar lg:contents">
          <button type="button" className="erp-btn mt-3" onClick={postOnce} disabled={posting || issues.length > 0}>
            {posting ? <Busy>Posting…</Busy> : "Post conversion"}
          </button>
        </div>
      </div>
      </Modal>
      )}

      <div className="erp-panel">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-base font-semibold">Size conversions on {showDate(logDate)}</h3>
          <label className="erp-label mt-0">Date<DateInput className="erp-input w-40" value={logDate} onChange={(e) => setLogDate(e.target.value)} /></label>
          {canAdd ? <AddButton label="New Conversion" onClick={() => { setMsg(null); setEntering(true); }} /> : <span className="text-xs text-[#a3a3a3]">View only</span>}
        </div>
        <div className="overflow-x-auto">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Voucher</th>
                <th className="w-28">Date</th>
                <th>From (size / valve)</th>
                <th className="text-right">PCS</th>
                <th>To</th>
                <th>Remarks</th>
                {canDelete && <th className="w-20" />}
              </tr>
            </thead>
            <tbody>
              {list.filter((t) => t.date === logDate).length === 0 && <tr><td colSpan={7} className="py-6 text-center text-[#a3a3a3]">No size conversions on {showDate(logDate)}.</td></tr>}
              {list.filter((t) => t.date === logDate).map((t) => {
                const voided = t.status === "VOID";
                return (
                  <tr key={t.voucher_no} className={voided ? "text-[#a3a3a3] line-through" : ""}>
                    <td className="whitespace-nowrap font-medium">{t.voucher_no}</td>
                    <td className="whitespace-nowrap">{showDate(t.date)}</td>
                    <td>{t.from_size}</td>
                    <td className="text-right tabular-nums">{t.from_qty}</td>
                    <td>{t.to.map((x) => `${x.size} (${x.qty})`).join(", ")}</td>
                    <td className="text-[#737373]">{t.notes}</td>
                    {canDelete && <td className="text-right">{!voided && dateOk(t.date) && <IconAction kind="delete" label="Remove" onClick={() => remove(t.voucher_no)} />}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
