"use client";

import { useState } from "react";
import { api, ApiClientError } from "@/lib/client-api";
import { useConfirm } from "@/components/confirm";

export type Setting = { value: boolean; updated_at: string | null; updated_by: string | null };
export type RuleKey = "packing_auto_deduction" | "pouch_allow_negative" | "extrusion_kg_limit" | "valve_plant_negative" | "raw_allow_negative" | "master_allow_negative";

type Rule = {
  title: string;
  /** Short state on the button. */
  onLabel: string;
  offLabel: string;
  onText: string;
  offText: string;
  /** The value that needs attention: the bar turns red in that state. */
  warnWhen: boolean;
  confirmOn: { title: string; body: string; confirm: string };
  confirmOff: { title: string; body: string; confirm: string };
  /** Small tag after the title, such as ADMIN. */
  tag: string;
  /** Heading it is listed under on the Settings page. */
  group: string;
  /** Where in the app it applies, shown as a small chip (Mixing, Step 1 …). */
  where: string;
  /** One plain sentence on what the switch is for. */
  help: string;
  /** A few words for the current state, shown under the title. */
  shortOn: string;
  shortOff: string;
};

export const RULES: Record<RuleKey, Rule> = {
  extrusion_kg_limit: {
    title: "Check KG at extrusion",
    onLabel: "On",
    offLabel: "Off",
    onText: "On: Actual KG consumed cannot be more than PCS × KG per piece + ExKg% (rounded up to a whole KG).",
    offText: "Off: any Actual KG consumed is accepted at Step 1.",
    warnWhen: false,
    confirmOn: { title: "Turn the KG limit on?", body: "From the next Step 1 entry, Actual KG consumed is checked against PCS × KG per piece + ExKg% again.", confirm: "Turn On" },
    confirmOff: {
      title: "Turn the KG limit off?",
      body: "Step 1 entries will accept any Actual KG consumed until you turn it back on. Entries already posted are not changed.",
      confirm: "Turn Off",
    },
    tag: "Admin",
    group: "Production",
    where: "Step 1 · Extrusion",
    help: "Stops a Step 1 entry that uses more KG than PCS × KG per piece + ExKg%.",
    shortOn: "Actual KG is limited to PCS × KG + ExKg%",
    shortOff: "Any Actual KG is accepted",
  },
  packing_auto_deduction: {
    title: "Auto-deduct packing items",
    onLabel: "On",
    offLabel: "Off",
    onText: "On: pouches, nut/washer/cap, valve pins and bags are deducted when tubes are packed.",
    offText: "Off: Step 4 posts without deducting any packing items.",
    warnWhen: false,
    confirmOn: { title: "Turn auto deduction on?", body: "From the next Step 4 entry, packing items are deducted from the packing store again.", confirm: "Turn On" },
    confirmOff: {
      title: "Turn auto deduction off?",
      body: "Step 4 entries will post without deducting pouches, nut/washer/cap, valve pins or bags until you turn it back on. Entries already posted are not changed.",
      confirm: "Turn Off",
    },
    tag: "Admin",
    group: "Production",
    where: "Step 4 · Packing",
    help: "Takes pouches, nut/washer/cap, valve pins and bags out of stock when tubes are packed.",
    shortOn: "Pouches, caps, pins and bags are deducted",
    shortOff: "Nothing is deducted",
  },
  pouch_allow_negative: {
    title: "Pouch can go negative",
    onLabel: "Allowed",
    offLabel: "Not allowed",
    onText: "Allowed: Step 4 can take pouches below zero. Receive stock to bring them back up.",
    offText: "Not allowed: Step 4 stops when a pouch is short in the store.",
    warnWhen: true,
    confirmOn: {
      title: "Allow negative stock for Pouch Items?",
      body: "Step 4 will post even when a pouch is short, and its stock can go below zero. Nut/Washer/Cap, Valve Pin and bags still need enough stock.",
      confirm: "Allow Negative Stock",
    },
    confirmOff: {
      title: "Stop negative stock for Pouch Items?",
      body: "Step 4 will stop again when a pouch is short. Pouches already below zero stay negative until stock is received.",
      confirm: "Stop Negative Stock",
    },
    tag: "Admin",
    group: "Stock",
    where: "Step 4 · Packing",
    help: "Lets Step 4 use more pouches than are in the Plant stock.",
    shortOn: "Stock can go below zero",
    shortOff: "Entry stops when stock is short",
  },
  valve_plant_negative: {
    title: "Plant valves can go negative",
    onLabel: "Allowed",
    offLabel: "Not allowed",
    onText: "Allowed: Step 2 (Press) can take valves below zero in the Plant stock. Issue valves to the plant to bring them back up.",
    offText: "Not allowed: Step 2 (Press) stops when the Plant does not have enough of the selected valve.",
    warnWhen: true,
    confirmOn: {
      title: "Allow negative valve stock in the Plant?",
      body: "Step 2 will post even when the Plant is short of a valve, and the Plant stock can go below zero. Issue valves from the Store to bring it back up.",
      confirm: "Allow Negative Stock",
    },
    confirmOff: {
      title: "Stop negative valve stock in the Plant?",
      body: "Step 2 will stop when the Plant does not have enough of the valve. Valves already below zero stay negative until more are issued.",
      confirm: "Stop Negative Stock",
    },
    tag: "Admin",
    group: "Stock",
    where: "Step 2 · Press",
    help: "Lets Step 2 use more valves than are in the Plant stock.",
    shortOn: "Plant stock can go below zero",
    shortOff: "Entry stops when plant stock is short",
  },
  master_allow_negative: {
    title: "Master batch KG can go negative",
    onLabel: "Allowed",
    offLabel: "Not allowed",
    onText: "Allowed: a Final batch can take more KG than the master batches have. The shortage goes below zero on the newest master batch first, then the one before it.",
    offText: "Not allowed: a Final batch stops when the master batches do not have enough KG.",
    warnWhen: true,
    confirmOn: {
      title: "Allow negative KG on Master batches?",
      body: "Final batches will post even when the master group is short. The missing KG shows as minus on the newest master batch (down to minus that batch's KG), then the next one.",
      confirm: "Allow Negative KG",
    },
    confirmOff: {
      title: "Stop negative KG on Master batches?",
      body: "Final batches will stop again when the master group is short. Batches already below zero stay negative.",
      confirm: "Stop Negative KG",
    },
    tag: "Admin",
    group: "Stock",
    where: "Mixing · Final batch",
    help: "Lets a Final batch be made when the master batches are short on KG.",
    shortOn: "Master KG can go below zero",
    shortOff: "Final batch stops when KG is short",
  },
  raw_allow_negative: {
    title: "Raw material can go negative",
    onLabel: "Allowed",
    offLabel: "Not allowed",
    onText: "Allowed: Master and Final batch mixing can use raw materials below zero stock. Receive stock to bring them back up.",
    offText: "Not allowed: mixing stops when a raw material is short in stock.",
    warnWhen: true,
    confirmOn: {
      title: "Allow negative stock for Raw Materials?",
      body: "Master and Final batches will post even when a raw material is short, and its stock can go below zero.",
      confirm: "Allow Negative Stock",
    },
    confirmOff: {
      title: "Stop negative stock for Raw Materials?",
      body: "Mixing will stop again when a raw material is short. Materials already below zero stay negative until stock is received.",
      confirm: "Stop Negative Stock",
    },
    tag: "Admin",
    group: "Stock",
    where: "Mixing · Master & Final batch",
    help: "Lets Master and Final batches use more raw material than is in stock.",
    shortOn: "Stock can go below zero",
    shortOff: "Entry stops when stock is short",
  },
};

/** The order the groups are listed in on the Settings page. */
export const GROUP_ORDER = ["Stock", "Production"];

export const isRisky = (name: RuleKey, value: boolean) => value === RULES[name].warnWhen;

const stamp = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/** One plant-wide setting: title, a few words on the current state, and a switch. Relaxed states show in amber. */
export function SettingRule({
  name,
  setting,
  canEdit = true,
  onSaved,
}: {
  name: RuleKey;
  setting: Setting | null | undefined;
  canEdit?: boolean;
  onSaved: (all: Record<string, Setting>) => void;
}) {
  const confirm = useConfirm();
  const rule = RULES[name];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const loading = setting === undefined;
  const on = setting?.value ?? false;
  const warn = !loading && on === rule.warnWhen;

  async function flip() {
    if (!canEdit || busy || !setting) return;
    const next = !on;
    const ask = next ? rule.confirmOn : rule.confirmOff;
    if (!(await confirm({ ...ask, danger: next === rule.warnWhen }))) return;
    setBusy(true);
    setErr("");
    try {
      onSaved(await api<Record<string, Setting>>("/api/settings", { method: "PATCH", body: JSON.stringify({ key: name, value: next }) }));
    } catch (e) {
      setErr(e instanceof ApiClientError ? e.message : "Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const id = `setting-${name}`;
  const changed = setting?.updated_by ? `Changed by ${setting.updated_by}${setting.updated_at ? ` · ${stamp(setting.updated_at)}` : ""}` : undefined;

  return (
    <div className="flex items-center justify-between gap-5 px-6 py-5 max-sm:px-4 max-sm:py-4">
      <div className="min-w-0">
        <label htmlFor={id} className="block cursor-pointer text-[16px] font-semibold text-[#0a0a0a] max-sm:text-[15px]" title={rule.help}>
          {rule.title}
        </label>
        {loading ? (
          <span className="mt-2 block h-4 w-40 animate-pulse rounded bg-[#f0f0f0]" />
        ) : (
          <p className="m-0 mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[14.5px] max-sm:text-[14px]" title={changed}>
            <span className="rounded-md bg-[#f4f4f5] px-2 py-0.5 text-[13px] font-medium text-[#525252]">{rule.where}</span>
            <span className={`inline-flex items-center gap-1.5 ${err ? "text-rose-700" : warn ? "text-amber-700" : "text-[#737373]"}`}>
              {warn && !err && <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden />}
              {err || (on ? rule.shortOn : rule.shortOff)}
            </span>
          </p>
        )}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={on}
        aria-busy={busy}
        disabled={!canEdit || busy || !setting}
        onClick={flip}
        className={`relative h-8 w-14 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717] disabled:cursor-not-allowed ${
          !setting ? "bg-[#ececec]" : on ? (warn ? "bg-amber-500" : "bg-[#171717]") : "bg-[#d4d4d4] hover:bg-[#c4c4c4]"
        } ${busy ? "opacity-60" : ""}`}
      >
        <span className={`absolute left-[3px] top-[3px] h-[26px] w-[26px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.25)] transition-transform duration-200 ${on ? "translate-x-6" : ""}`} />
      </button>
    </div>
  );
}
