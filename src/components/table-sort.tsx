"use client";

import { useEffect } from "react";

type Sort = { col: number; dir: 1 | -1 };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function cellText(c: HTMLTableCellElement | undefined) {
  if (!c) return "";
  const f = c.querySelector("input,select,textarea") as HTMLInputElement | null;
  return (f ? f.value : c.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Numbers (4,975.925 · 12 PCS · 5%), dates (31-12-2026) or plain text. Blank and dash cells are empty. */
function keyOf(text: string): { empty: boolean; num: number | null; text: string } {
  if (text === "" || text === "–" || text === "-") return { empty: true, num: null, text };
  const d = /^(\d{2})-(\d{2})-(\d{4})(?!\d)/.exec(text);
  if (d) return { empty: false, num: Number(`${d[3]}${d[2]}${d[1]}`), text };
  if (/^[-+]?[\d,]*\.?\d+\s*(%|[a-zA-Z]{0,4})?$/.test(text)) {
    const n = Number(text.replace(/,/g, "").match(/^[-+]?\d*\.?\d+/)?.[0]);
    if (Number.isFinite(n)) return { empty: false, num: n, text };
  }
  return { empty: false, num: null, text };
}

/** Rows that only hold one wide cell (a detail line, a note) stay attached to the row above them. */
const isDetail = (r: HTMLTableRowElement) => r.cells.length === 1 && r.cells[0].colSpan > 1;

/**
 * Click any column heading of a list table to sort by it; click again to reverse.
 * Works on every `.erp-table` without changes to the screens. Entry grids (tables with input boxes) are left alone.
 */
export function TableSort() {
  useEffect(() => {
    const sorted = new Map<HTMLTableElement, Sort>();
    let ignore = false;

    function apply(table: HTMLTableElement, s: Sort) {
      for (const body of Array.from(table.tBodies)) {
        const rows = Array.from(body.rows);
        if (rows.length === 0 || isDetail(rows[0])) continue; // empty message
        const groups: HTMLTableRowElement[][] = [];
        for (const r of rows) {
          if (isDetail(r) && groups.length) groups[groups.length - 1].push(r);
          else groups.push([r]);
        }
        const keyed = groups.map((g, i) => ({ g, i, k: keyOf(cellText(g[0].cells[s.col])) }));
        keyed.sort((a, b) => {
          if (a.k.empty !== b.k.empty) return a.k.empty ? 1 : -1; // blanks always last
          let c = 0;
          if (a.k.num !== null && b.k.num !== null) c = a.k.num - b.k.num;
          else c = collator.compare(a.k.text, b.k.text);
          return c === 0 ? a.i - b.i : c * s.dir;
        });
        const same = keyed.every((x, i) => x.i === i);
        if (same) continue;
        ignore = true;
        for (const x of keyed) for (const r of x.g) body.appendChild(r);
        ignore = false;
      }
    }

    function mark(table: HTMLTableElement, th: HTMLTableCellElement | null, dir: 1 | -1) {
      table.querySelectorAll("thead th").forEach((h) => {
        h.removeAttribute("data-sort");
        h.removeAttribute("aria-sort");
      });
      if (th) {
        th.setAttribute("data-sort", dir === 1 ? "asc" : "desc");
        th.setAttribute("aria-sort", dir === 1 ? "ascending" : "descending");
      }
    }

    function onClick(e: MouseEvent) {
      const th = (e.target as Element | null)?.closest?.("table.erp-table thead th") as HTMLTableCellElement | null;
      if (!th) return;
      const table = th.closest("table") as HTMLTableElement;
      if (table.hasAttribute("data-nosort") || table.tBodies.length === 0) return;
      if (table.tBodies[0].querySelector("input,select,textarea")) return;
      if (!(th.textContent ?? "").trim() || th.colSpan > 1) return;
      let col = 0;
      for (const sib of Array.from(th.parentElement!.children) as HTMLTableCellElement[]) {
        if (sib === th) break;
        col += sib.colSpan || 1;
      }
      // A heading that starts out marked (the list arrives sorted by it) counts as already sorted.
      const prev = sorted.get(table) ?? (th.dataset.sort ? { col, dir: th.dataset.sort === "desc" ? (-1 as const) : (1 as const) } : undefined);
      const s: Sort = { col, dir: prev && prev.col === col && prev.dir === 1 ? -1 : 1 };
      sorted.set(table, s);
      apply(table, s);
      mark(table, th, s.dir);
    }
    document.addEventListener("click", onClick);

    // Rows that load or change later (new entry, date change) fall into the current sort order.
    let queued = false;
    const obs = new MutationObserver((list) => {
      if (ignore || sorted.size === 0) return;
      for (const t of [...sorted.keys()]) if (!t.isConnected) sorted.delete(t);
      const hit = [...sorted.keys()].filter((t) => list.some((m) => t.tBodies[0]?.contains(m.target)));
      if (hit.length === 0 || queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        for (const t of hit) {
          const s = sorted.get(t);
          if (s && t.isConnected) apply(t, s);
        }
        obs.takeRecords();
      });
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => {
      document.removeEventListener("click", onClick);
      obs.disconnect();
    };
  }, []);
  return null;
}
