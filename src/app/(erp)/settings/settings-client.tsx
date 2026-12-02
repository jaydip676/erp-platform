"use client";

import { useEffect, useState } from "react";
import { GROUP_ORDER, RULES, SettingRule, type RuleKey, type Setting } from "@/components/setting-rule";
import { api } from "@/lib/client-api";

/**
 * Every setting from RULES, grouped by area. A new setting only needs adding to
 * SETTINGS (lib/erp/settings.ts) and RULES (components/setting-rule.tsx); it then shows here.
 */
export function SettingsClient() {
  const keys = Object.keys(RULES) as RuleKey[];
  const groups = [...new Set(keys.map((k) => RULES[k].group))].sort((a, b) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b));
  const [all, setAll] = useState<Record<string, Setting> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // The API also sends packing_auto_deduction as a plain true/false (for older screens); turn it back into a setting.
    api<Record<string, Setting | boolean | string | null>>("/api/settings")
      .then((r) => {
        const out: Record<string, Setting> = {};
        for (const k of keys) {
          const v = r[k];
          if (typeof v === "boolean") out[k] = { value: v, updated_at: null, updated_by: typeof r.updated_by === "string" ? r.updated_by : null };
          else if (v && typeof v === "object") out[k] = v;
        }
        setAll(out);
      })
      .catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="max-w-3xl space-y-8">
      {failed && <p className="m-0 text-[14.5px] text-rose-700">Could not load settings. Refresh the page.</p>}
      {groups.map((g) => (
        <section key={g}>
          <h2 className="mb-3 px-1 text-[13px] font-semibold uppercase tracking-wider text-[#8a8a8a]">{g}</h2>
          <div className="divide-y divide-[#f0f0f0] overflow-hidden rounded-2xl border border-[#e5e5e5] bg-white shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
            {keys
              .filter((k) => RULES[k].group === g)
              // In plant order: Mixing, then Step 1, 2, 4.
              .sort((a, b) => RULES[a].where.localeCompare(RULES[b].where, undefined, { numeric: true }))
              .map((k) => (
                <SettingRule key={k} name={k} setting={all ? (all[k] ?? null) : failed ? null : undefined} onSaved={setAll} />
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
