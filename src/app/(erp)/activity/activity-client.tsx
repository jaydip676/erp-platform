"use client";

import { Fragment, useMemo, useState } from "react";
import { useEffect } from "react";
import { DateInput } from "@/components/date-input";
import { Select } from "@/components/select";
import { SkeletonRows } from "@/components/skeleton";
import { Banner } from "@/components/banner";
import { api, ApiClientError } from "@/lib/client-api";
import { todayISO } from "@/lib/dates";

type Row = {
  id: number;
  at: string;
  user: string;
  action: string;
  screen: string;
  entity_id: number | null;
  summary: string;
  detail: Record<string, unknown>;
};
type Resp = { total: number; page: number; limit: number; users: { id: number; name: string }[]; screens: string[]; rows: Row[] };

const PAGE = 50;
const ACTIONS: [string, string][] = [
  ["", "All actions"],
  ["CREATE", "Added"],
  ["UPDATE", "Changed"],
  ["DELETE", "Deleted"],
  ["LOGIN", "Signed in"],
  ["LOGOUT", "Signed out"],
  ["FAILED", "Failed or refused"],
];

const TONE: Record<string, string> = {
  CREATE: "bg-emerald-50 text-emerald-700",
  UPDATE: "bg-sky-50 text-sky-700",
  DELETE: "bg-rose-50 text-rose-700",
  LOGIN: "bg-[#f0f0f0] text-[#404040]",
  LOGOUT: "bg-[#f0f0f0] text-[#404040]",
};
const labelOf = (a: string) => (a.endsWith("_FAILED") ? "Failed" : ACTIONS.find(([k]) => k === a)?.[1] ?? a);

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true });

function daysAgo(iso: string, n: number) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

export function ActivityClient() {
  const today = todayISO();
  const [from, setFrom] = useState(daysAgo(today, 6));
  const [to, setTo] = useState(today);
  const [user, setUser] = useState("");
  const [screen, setScreen] = useState("");
  const [action, setAction] = useState("");
  const [q, setQ] = useState("");
  const [qNow, setQNow] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number | null>(null);
  const [res, setRes] = useState<{ key: string; data?: Resp; error?: string }>();
  // The last answer stays on screen while the next one loads.
  const [shown, setShown] = useState<Resp | null>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams({ from, to, page: String(page), limit: String(PAGE) });
    if (user) p.set("user", user);
    if (screen) p.set("screen", screen);
    if (action) p.set("action", action);
    if (qNow) p.set("q", qNow);
    return p.toString();
  }, [from, to, user, screen, action, qNow, page]);

  useEffect(() => {
    let live = true;
    api<Resp>(`/api/activity?${query}`)
      .then((data) => {
        if (!live) return;
        setRes({ key: query, data });
        setShown(data);
      })
      .catch((e) => live && setRes({ key: query, error: e instanceof ApiClientError ? e.message : "Could not load the activity log" }));
    return () => {
      live = false;
    };
  }, [query]);

  const loading = res?.key !== query;
  const data = res?.key === query && res.data ? res.data : shown;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
    setOpen(null);
  };

  async function exportCsv() {
    const p = new URLSearchParams(query);
    p.set("page", "1");
    p.set("limit", "5000");
    const all = await api<Resp>(`/api/activity?${p}`);
    const lines = [
      ["Time", "User", "Action", "Screen", "What happened", "Details"],
      ...all.rows.map((r) => [when(r.at), r.user, labelOf(r.action), r.screen, r.summary, JSON.stringify({ request: r.detail.request, result: r.detail.result, error: r.detail.error, ip: r.detail.ip })]),
    ];
    const csv = lines.map((l) => l.map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `activity-log-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="erp-panel">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="mb-1 text-lg font-semibold">Activity log</h2>
          <p className="erp-hint !mb-0">Every add, change, delete and sign in, with who did it and when. Admin only. Entries cannot be edited or removed.</p>
        </div>
        <button type="button" className="erp-btn erp-btn-secondary mt-0 h-[38px]" onClick={exportCsv} disabled={!data?.total}>
          Export to Excel
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="erp-label">
          From
          <DateInput className="erp-input w-40" value={from} max={to} onChange={(e) => reset(setFrom)(e.target.value)} />
        </label>
        <label className="erp-label">
          To
          <DateInput className="erp-input w-40" value={to} min={from} onChange={(e) => reset(setTo)(e.target.value)} />
        </label>
        <label className="erp-label">
          User
          <Select className="erp-input" style={{ width: 190 }} value={user} onChange={(e) => reset(setUser)(e.target.value)}>
            <option value="">All users</option>
            {data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            <option value="0">Not signed in</option>
          </Select>
        </label>
        <label className="erp-label">
          Screen
          <Select className="erp-input" style={{ width: 190 }} value={screen} onChange={(e) => reset(setScreen)(e.target.value)}>
            <option value="">All screens</option>
            {data?.screens.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </label>
        <label className="erp-label">
          Action
          <Select className="erp-input" style={{ width: 170 }} value={action} onChange={(e) => reset(setAction)(e.target.value)}>
            {ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </label>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            reset(setQNow)(q.trim());
          }}
        >
          <label className="erp-label">
            Search
            <input className="erp-input w-52" placeholder="Voucher no, name, value…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <button type="submit" className="erp-btn erp-btn-secondary mt-0 h-[38px]">Search</button>
        </form>
      </div>

      {res?.error && !loading && <Banner ok={false}>{res.error}</Banner>}

      <div className="mt-4 overflow-x-auto">
        <table className="erp-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>User</th>
              <th>Action</th>
              <th>Screen</th>
              <th>What happened</th>
            </tr>
          </thead>
          <tbody>
            {!data && <SkeletonRows rows={8} cols={5} />}
            {data?.rows.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-[#a3a3a3]">No activity matches these filters.</td></tr>}
            {data?.rows.map((r) => (
              <Fragment key={r.id}>
                <tr onClick={() => setOpen(open === r.id ? null : r.id)} className={`cursor-pointer ${open === r.id ? "bg-[#fafafa]" : ""}`}>
                  <td className="whitespace-nowrap tabular-nums">{when(r.at)}</td>
                  <td className="whitespace-nowrap font-medium">{r.user}</td>
                  <td>
                    <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${r.action.endsWith("_FAILED") ? "bg-amber-50 text-amber-700" : TONE[r.action] ?? "bg-[#f0f0f0] text-[#404040]"}`}>{labelOf(r.action)}</span>
                  </td>
                  <td className="whitespace-nowrap">{r.screen}</td>
                  <td className="min-w-[260px]">{r.summary}</td>
                </tr>
                {open === r.id && (
                  <tr className="bg-[#fafafa]">
                    <td colSpan={5} className="!py-3">
                      <div className="grid gap-3 text-xs md:grid-cols-2">
                        {r.detail.error != null && <div className="md:col-span-2 text-amber-700">Reason: {String(r.detail.error)}</div>}
                        <div>
                          <p className="mb-1 font-semibold text-[#525252]">What was sent</p>
                          <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-[#ececec] bg-white p-2.5">{r.detail.request == null ? "–" : JSON.stringify(r.detail.request, null, 2)}</pre>
                        </div>
                        <div>
                          <p className="mb-1 font-semibold text-[#525252]">Result</p>
                          <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-[#ececec] bg-white p-2.5">{r.detail.result == null ? "–" : JSON.stringify(r.detail.result, null, 2)}</pre>
                          <p className="mt-2 text-[#737373]">
                            {String(r.detail.method ?? "")} {String(r.detail.path ?? "")}
                            {r.detail.ip ? ` · from ${String(r.detail.ip)}` : ""}
                            {r.entity_id ? ` · record ${r.entity_id}` : ""}
                          </p>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.total > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-[#737373]">
          <span>{data.total.toLocaleString("en-IN")} entries · page {page} of {pages}</span>
          <div className="flex gap-2">
            <button type="button" className="erp-btn erp-btn-secondary mt-0" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <button type="button" className="erp-btn erp-btn-secondary mt-0" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
      )}
    </div>
  );
}
