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

type StockRow = { itemType: string; itemId: number; department: string; balance: number };
let keySeq = 0;
const nextKey = () => ++keySeq;

type Product = { id: number; size: string; valve_type: string; brand?: string };
type Transfer = { voucher_no: string; date: string; status: string; by: string; from: string; from_qty: number; to: { size: string; qty: number }[]; restocked: string[]; notes: string | null };
type Target = { key: number; size: string; valve: string; qty: string };

const byNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function UnpackClient({ canAdd = false, canDelete = false }: { canAdd?: boolean; canDelete?: boolean }) {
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
  const [brand, setBrand] = useState("");
  const [same, setSame] = useState(true);
  const [qty, setQty] = useState("");
  const [targets, setTargets] = useState<Target[]>([]);
  const [auto, setAuto] = useState(true);
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => {
    api<StockRow[]>("/api/stock").then((r) => setStock(Array.isArray(r) ? r : [])).catch(() => setStock([]));
    api<Product[]>("/api/products").then((r) => setProducts(Array.isArray(r) ? r : [])).catch(() => setProducts([]));
    api<Transfer[]>("/api/unpack-fg").then(setList).catch(() => setList([]));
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

  // Finished Goods (packed): PCS per size / valve / brand.
  const green = useMemo(() => {
    const label = new Map(products.filter((p) => p.valve_type && p.brand).map((p) => [p.id, `${p.size}|${p.valve_type}|${p.brand}`]));
    const m = new Map<string, number>();
    for (const r of stock) {
      if (r.itemType !== "PRODUCT" || r.department !== "FG") continue;
      const k = label.get(r.itemId);
      if (k && r.balance > 0) m.set(k, (m.get(k) ?? 0) + r.balance);
    }
    return m;
  }, [stock, products]);
  const sources = [...green.keys()].sort(byNumber); // "size|valve|brand"
  const brands = [...new Set(sources.map((k) => k.split("|")[2]))].sort(byNumber);
  const brandSources = sources.filter((k) => k.endsWith(`|${brand}`));
  const brandTotal = (b: string) => sources.filter((k) => k.endsWith(`|${b}`)).reduce((n, k) => n + (green.get(k) ?? 0), 0);
  const chooseBrand = (b: string) => {
    setBrand(b);
    setFrom("");
    setQty("");
    setTargets([]);
    setAuto(true);
  };
  const [fromSize, fromValve, fromBrand] = from.split("|");
  const showFrom = (k: string) => k.split("|").join(" / ");
  const showSV = (k: string) => k.split("|").slice(0, 2).join(" / ");
  const valvesFor = (size: string) => (sizeValves[size]?.length ? sizeValves[size] : allValves);
  const valveFor = (size: string, want: string) => { const o = valvesFor(size); return o.includes(want) ? want : (o[0] ?? want); };
  const available = green.get(from) ?? 0;
  const fill = (key: string, n: number) => {
    const [size, valve] = key.split("|");
    setTargets([{ key: nextKey(), size, valve, qty: n ? String(n) : "" }]);
    setAuto(true);
  };
  const chooseFrom = (key: string) => {
    setFrom(key);
    const n = green.get(key) ?? 0;
    setQty(n ? String(n) : "");
    fill(key, n);
  };
  const changeQty = (value: string) => {
    setQty(value);
    if (auto && targets.length === 1) setTargets((cur) => cur.map((t) => ({ ...t, qty: value })));
  };
  const update = (key: number, patch: Partial<Target>) => {
    setAuto(false);
    setTargets((cur) =>
      cur.map((t) => {
        if (t.key !== key) return t;
        const next = { ...t, ...patch };
        if (patch.size !== undefined) next.valve = valveFor(patch.size, fromValve || t.valve);
        return next;
      }),
    );
  };

  const pcs = Math.floor(Number(qty) || 0);
  // Same size and valve: the target is the source itself. Otherwise the rows below are used.
  const rows: Target[] = same ? (from ? [{ key: 0, size: fromSize, valve: fromValve, qty: String(Math.floor(Number(qty) || 0)) }] : []) : targets;
  const filled = rows.filter((t) => t.size && t.valve && Number(t.qty) > 0);
  const total = filled.reduce((s, t) => s + Math.floor(Number(t.qty)), 0);
  const issues: string[] = [];
  if (!from) issues.push("Choose the finished goods to unpack.");
  if (pcs <= 0) issues.push("Enter the PCS to unpack.");
  else if (pcs > available) issues.push(`Only ${available} PCS of ${showFrom(from)} are in Finished Goods.`);
  if (filled.length === 0) issues.push("Choose at least one size and valve to unpack into, with its PCS.");
  const chosen = rows.filter((t) => t.size).map((t) => `${t.size}|${t.valve}`);
  if (new Set(chosen).size !== chosen.length) issues.push("Each size and valve can be listed once.");
  if (pcs > 0 && filled.length > 0 && total !== pcs) issues.push(`The sizes add up to ${total} PCS, but ${pcs} PCS are being unpacked. They must match.`);

  if (rows.some((t) => t.size && !t.valve)) issues.push("Choose the valve for every size.");
  const unknown = filled.filter((t) => !sizes.includes(t.size)).map((t) => t.size);
  if (unknown.length) issues.push(`${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not in Item Master (Finished Goods). Add ${unknown.length === 1 ? "it" : "them"} there or choose another size.`);

  const [postOnce, posting] = useSubmit(post);
  async function post() {
    if (issues.length) return;
    try {
      const d = await api<{ voucher_no: string; restocked: string[] }>("/api/unpack-fg", {
        method: "POST",
        body: JSON.stringify({ date, from_size: fromSize, from_valve: fromValve, from_brand: fromBrand, from_qty: pcs, to: filled.map((t) => ({ size: t.size, valve: t.valve, qty: Math.floor(Number(t.qty)) })), notes: notes || undefined }),
      });
      setMsg({ ok: true, text: `${d.voucher_no} posted: ${pcs} PCS of ${showFrom(from)} unpacked to ${filled.map((t) => `${t.size} / ${t.valve} (${t.qty})`).join(", ")}.${d.restocked.length ? ` Put back: ${d.restocked.join(", ")}.` : ""}` });
      setNotes("");
      setFrom("");
      setEntering(false);
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiClientError ? e.message : "Could not post. Try again." });
    }
  }

  async function remove(no: string) {
    if (!(await confirm({ title: `Remove ${no}?`, body: "The PCS go back to Finished Goods and the packing materials are taken out again. This is refused if the unpacked tubes were already packed or the materials were used.", confirm: "Remove", danger: true }))) return;
    try {
      await api(`/api/unpack-fg?no=${encodeURIComponent(no)}`, { method: "DELETE" });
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
      <Modal title="New unpack" onClose={() => setEntering(false)} busy={posting} size="lg">
      <div>
        <p className="erp-hint">Takes packed Finished Goods back to Unpacked tubes (waiting for Packing). The packing materials used for that size and brand are put back. Keep the same size and valve, or choose new ones. The PCS taken out must equal the PCS added.</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <label className="erp-label">
            Date
            <DateInput className="erp-input" {...limits} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="erp-label">
            Brand
            <Select className="erp-input" value={brand} onChange={(e) => chooseBrand(e.target.value)}>
              <option value="">{brands.length === 0 ? "No finished goods in stock" : "Choose brand…"}</option>
              {brands.map((b) => (
                <option key={b} value={b}>{b} · {brandTotal(b)} PCS</option>
              ))}
            </Select>
          </label>
          <label className="erp-label">
            Unpack from (size / valve)
            <Select className="erp-input" value={from} onChange={(e) => chooseFrom(e.target.value)} disabled={!brand}>
              <option value="">{brand ? "Choose size / valve…" : "Choose the brand first"}</option>
              {brandSources.map((s) => (
                <option key={s} value={s}>{showSV(s)} · {green.get(s)} PCS</option>
              ))}
            </Select>
          </label>
          <label className="erp-label">
            PCS to unpack
            <input className="erp-input" type="number" min={1} step={1} value={qty} placeholder="0" onChange={(e) => changeQty(e.target.value)} />
            {from && <span className="mt-1 block text-xs font-normal text-[#737373]">{available} PCS of {showSV(from)} available</span>}
          </label>
        </div>

        <label className="mt-4 flex w-fit cursor-pointer items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={same}
            onChange={(e) => {
              setSame(e.target.checked);
              if (!e.target.checked && from) fill(from, pcs);
            }}
          />
          Unpack As Same Size And Valve
        </label>
        {!same && <div className="mt-3 text-sm font-semibold">Unpacked As</div>}
        {!same && (
        <div className="mt-2 space-y-2">
          {targets.map((t) => (
            <div key={t.key} className="grid grid-cols-[1fr_1fr_2rem] items-center gap-2 md:max-w-2xl md:grid-cols-[1fr_1fr_8rem_2rem]">
              <Select className="erp-input m-0" value={t.size} onChange={(e) => update(t.key, { size: e.target.value })}>
                <option value="">Choose size…</option>
                <optgroup label="Sizes">
                  {sizes.map((s) => (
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
              + Add Size
            </button>
          </div>
        </div>
        )}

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
            <div className="mt-1 text-[#a3a3a3]">Choose finished goods and PCS to see the unpack.</div>
          )}
          {issues.length > 0 && pcs > 0 && <ul className="mt-1 list-disc pl-5 text-xs font-semibold text-rose-700">{issues.map((x) => <li key={x}>{x}</li>)}</ul>}
        </div>
        <div className="erp-sticky-bar lg:contents">
          <button type="button" className="erp-btn mt-3" onClick={postOnce} disabled={posting || issues.length > 0}>
            {posting ? <Busy>Posting…</Busy> : "Post Unpack"}
          </button>
        </div>
      </div>
      </Modal>
      )}

      <div className="erp-panel">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-base font-semibold">Unpacked finished goods on {showDate(logDate)}</h3>
          <label className="erp-label mt-0">Date<DateInput className="erp-input w-40" value={logDate} onChange={(e) => setLogDate(e.target.value)} /></label>
          {canAdd ? <AddButton label="New Unpack" onClick={() => { setMsg(null); setEntering(true); }} /> : <span className="text-xs text-[#a3a3a3]">View only</span>}
        </div>
        <div className="overflow-x-auto">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Voucher</th>
                <th className="w-28">Date</th>
                <th>From</th>
                <th className="text-right">PCS</th>
                <th>Unpacked As</th>
                <th>Put Back</th>
                <th>Remarks</th>
                {canDelete && <th className="w-20" />}
              </tr>
            </thead>
            <tbody>
              {list.filter((t) => t.date === logDate).length === 0 && <tr><td colSpan={8} className="py-6 text-center text-[#a3a3a3]">No unpack entries on {showDate(logDate)}.</td></tr>}
              {list.filter((t) => t.date === logDate).map((t) => {
                const voided = t.status === "VOID";
                return (
                  <tr key={t.voucher_no} className={voided ? "text-[#a3a3a3] line-through" : ""}>
                    <td className="whitespace-nowrap font-medium">{t.voucher_no}</td>
                    <td className="whitespace-nowrap">{showDate(t.date)}</td>
                    <td>{t.from}</td>
                    <td className="text-right tabular-nums">{t.from_qty}</td>
                    <td>{t.to.map((x) => `${x.size} (${x.qty})`).join(", ")}</td>
                    <td className="text-[#737373]">{t.restocked.join(", ") || "–"}</td>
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
