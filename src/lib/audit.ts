import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/**
 * Activity log: one row in audit_logs for every create, change and delete made through the API, plus
 * sign-in and sign-out. Rows are only ever added. A failed or refused attempt is logged too (action ends with _FAILED).
 */

const SCREENS: [string, string][] = [
  ["opening-stock", "Opening stock"],
  ["purchase", "Inward material"],
  ["materials", "Inward material"],
  ["store-materials", "Store material receipt"],
  ["valve-issue", "Valve issue to plant"],
  ["defective-green", "Defective green tubes"],
  ["master-batch", "Master batch"],
  ["final-batch", "Final batch"],
  ["process/", "Production"],
  ["dispatch", "Dispatch"],
  ["stock-transfer", "Size conversion"],
  ["unpack-fg", "Unpack finished goods"],
  ["repair-transfer", "Repair transfer"],
  ["vouchers", "Vouchers"],
  ["users", "Users & permissions"],
  ["settings", "Settings"],
  ["catalog", "Product list"],
  ["clients", "Clients"],
  ["product-types", "Product types"],
  ["masters/batches", "Batch master"],
  ["masters/groups", "Item groups"],
  ["masters/inventory", "Item master"],
  ["masters/packing", "Packing master"],
  ["masters/qualities", "Quality grades"],
  ["masters/sizes", "Size master"],
];

const ACTION_OF: Record<string, string> = { POST: "CREATE", PUT: "UPDATE", PATCH: "UPDATE", DELETE: "DELETE" };
const VERB: Record<string, string> = { CREATE: "Added", UPDATE: "Changed", DELETE: "Deleted", LOGIN: "Signed in", LOGOUT: "Signed out" };

export const screenOf = (path: string) => {
  const p = path.replace(/^\/api\//, "");
  const hit = SCREENS.find(([k]) => p.startsWith(k));
  if (!hit) return p.split("/")[0] || "Other";
  if (hit[0] === "process/") return `Production (${p.split("/")[1] ?? ""})`;
  return hit[1];
};

const SECRET = /pass|token|secret|hash|authorization/i;

/** Copy of a value that is safe to store: secrets hidden, long text and long lists cut. */
function clean(v: unknown, depth = 0): unknown {
  if (v == null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  if (depth > 5) return "…";
  if (Array.isArray(v)) {
    const out = v.slice(0, 60).map((x) => clean(x, depth + 1));
    if (v.length > 60) out.push(`… ${v.length - 60} more`);
    return out;
  }
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = SECRET.test(k) ? "(hidden)" : clean(val, depth + 1);
    return out;
  }
  return String(v);
}

const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;

type Entry = {
  userId: number | null;
  action: string;
  entity: string;
  entityId?: number | null;
  detail: Record<string, unknown>;
};

/** Never throws: a problem with the log must not stop the real work. */
export async function writeLog(e: Entry) {
  try {
    let text = JSON.stringify(e.detail);
    if (text.length > 9000) text = JSON.stringify({ ...e.detail, request: "(too large to store)", result: undefined });
    await prisma.auditLog.create({
      data: { userId: e.userId, action: e.action.slice(0, 30), entity: e.entity.slice(0, 80), entityId: e.entityId ?? null, detail: text },
    });
  } catch (err) {
    console.error("[audit] could not write the activity log", err);
  }
}

const pick = (o: unknown, keys: string[]) => {
  const out: Record<string, unknown> = {};
  if (o && typeof o === "object") for (const k of keys) if ((o as Record<string, unknown>)[k] != null) out[k] = (o as Record<string, unknown>)[k];
  return out;
};
const RESULT_KEYS = ["voucher_no", "voucher_nos", "batch_no", "id", "detail", "message", "ok", "transfer_no", "dispatch_no"];

/** Wraps an API handler (POST, PATCH, PUT, DELETE) so each call is written to the activity log. */
export function audited<A extends unknown[]>(fn: (req: Request, ...a: A) => Promise<Response>) {
  return async (req: Request, ...a: A): Promise<Response> => {
    let body: unknown;
    try {
      const t = await req.clone().text();
      body = t ? JSON.parse(t) : undefined;
    } catch {
      body = undefined;
    }
    const user = await getCurrentUser(req).catch(() => null);
    let res: Response;
    try {
      res = await fn(req, ...a);
    } catch (err) {
      await record(req, user?.id ?? null, body, 500, null, err instanceof Error ? err.message : "Unexpected error");
      throw err;
    }
    let result: unknown = null;
    try {
      if ((res.headers.get("content-type") ?? "").includes("json")) result = await res.clone().json();
    } catch {
      result = null;
    }
    await record(req, user?.id ?? null, body, res.status, result);
    return res;
  };
}

async function record(req: Request, userId: number | null, body: unknown, status: number, result: unknown, thrown?: string) {
  const url = new URL(req.url);
  const base = ACTION_OF[req.method] ?? req.method;
  const failed = status >= 400;
  const screen = screenOf(url.pathname);
  const bodyObj = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const res = pick(result, RESULT_KEYS);
  const ref = String(res.voucher_no ?? bodyObj.voucher_no ?? url.searchParams.get("no") ?? url.searchParams.get("voucher_no") ?? res.batch_no ?? bodyObj.name ?? bodyObj.username ?? bodyObj.code ?? "").trim();
  const error = failed ? String((result as { detail?: unknown } | null)?.detail ?? thrown ?? `Failed (${status})`) : undefined;
  const summary = failed
    ? `Could not ${base.toLowerCase()} ${screen}${ref ? ` ${ref}` : ""}: ${error}`
    : `${VERB[base] ?? base} ${screen}${ref ? ` ${ref}` : ""}`;
  const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
  const entityId = /^\d+$/.test(last) ? Number(last) : typeof res.id === "number" ? res.id : typeof bodyObj.id === "number" ? bodyObj.id : null;
  await writeLog({
    userId,
    action: failed ? `${base}_FAILED` : base,
    entity: screen,
    entityId,
    detail: {
      summary,
      method: req.method,
      path: url.pathname,
      query: url.search ? Object.fromEntries(url.searchParams) : undefined,
      status,
      error,
      request: clean(body),
      result: failed ? undefined : clean(res),
      ip: clientIp(req),
    },
  });
}

export const requestIp = clientIp;
