import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { jsonError } from "@/lib/api-route";
import { requireAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";

/** Activity log, read only. Admin only. Nothing here can change or remove a log row. */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const p = new URL(req.url).searchParams;
    const where: Prisma.AuditLogWhereInput = {};
    const user = p.get("user");
    if (user === "0") where.userId = null;
    else if (user && /^\d+$/.test(user)) where.userId = Number(user);
    const action = p.get("action");
    if (action === "FAILED") where.action = { endsWith: "_FAILED" };
    else if (action) where.action = action;
    const screen = p.get("screen");
    if (screen) where.entity = screen;
    const from = p.get("from");
    const to = p.get("to");
    if (from || to) {
      where.createdAt = {
        ...(from ? { gte: new Date(`${from}T00:00:00.000+05:30`) } : {}),
        ...(to ? { lte: new Date(`${to}T23:59:59.999+05:30`) } : {}),
      };
    }
    const q = (p.get("q") ?? "").trim();
    if (q) where.detail = { contains: q, mode: "insensitive" };

    const limit = Math.min(Math.max(Number(p.get("limit") ?? 50) || 50, 1), 5000);
    const page = Math.max(Number(p.get("page") ?? 1) || 1, 1);
    const [total, rows, users, screens] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, orderBy: { id: "desc" }, skip: (page - 1) * limit, take: limit, include: { user: { select: { username: true, displayName: true } } } }),
      prisma.user.findMany({ select: { id: true, username: true, displayName: true }, orderBy: { username: "asc" } }),
      prisma.auditLog.groupBy({ by: ["entity"], _count: { _all: true }, orderBy: { entity: "asc" } }),
    ]);
    return NextResponse.json({
      total,
      page,
      limit,
      users: users.map((u) => ({ id: u.id, name: u.displayName ? `${u.displayName} (${u.username})` : u.username })),
      screens: screens.map((s) => s.entity).filter(Boolean),
      rows: rows.map((r) => {
        let detail: Record<string, unknown> = {};
        try {
          detail = r.detail ? JSON.parse(r.detail) : {};
        } catch {
          detail = { summary: r.detail ?? "" };
        }
        const attempted = typeof detail.username === "string" ? detail.username : null;
        return {
          id: r.id,
          at: r.createdAt.toISOString(),
          user: r.user ? r.user.username : attempted ? `${attempted} (not signed in)` : "–",
          action: r.action ?? "",
          screen: r.entity ?? "",
          entity_id: r.entityId,
          summary: typeof detail.summary === "string" ? detail.summary : "",
          detail,
        };
      }),
    });
  } catch (e) {
    return jsonError(e);
  }
}
