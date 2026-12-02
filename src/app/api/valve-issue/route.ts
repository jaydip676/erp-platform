import { NextResponse } from "next/server";
import { requirePerm } from "@/lib/access";
import { jsonError } from "@/lib/api-route";
import { requireUser } from "@/lib/auth";
import { assertEntryDate, assertVoucherRight } from "@/lib/erp/rights";
import { issueSchema, listValveIssues, postValveIssue, valveStock, voidValveIssue } from "@/lib/erp/valve-issue";
import { audited } from "@/lib/audit";

/** Valve stock in Store and Plant, and the recent issues. */
export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams;
    const kind = q.get("kind") === "pouch" ? "pouch" : "valve";
    if (kind === "pouch") await requirePerm(req, "materials.pouch.view", "materials.pouchissue.view");
    else await requirePerm(req, "materials.store.view", "materials.issue.view");
    return NextResponse.json({ stock: await valveStock(), issues: await listValveIssues(q.get("from") ?? undefined, q.get("to") ?? undefined, kind) });
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePOST(req: Request) {
  try {
    const body = issueSchema.parse(await req.json());
    const u = await requirePerm(req, body.kind === "pouch" ? "materials.pouchissue.add" : "materials.issue.add");
    assertEntryDate(u, body.date);
    return NextResponse.json(await postValveIssue(u, body));
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePATCH(req: Request) {
  try {
    const u = await requireUser(req);
    const no = new URL(req.url).searchParams.get("no") ?? "";
    const body = issueSchema.parse(await req.json());
    await assertVoucherRight(u, no, "edit");
    assertEntryDate(u, body.date);
    return NextResponse.json(await postValveIssue(u, body, no));
  } catch (e) {
    return jsonError(e);
  }
}

async function handleDELETE(req: Request) {
  try {
    const u = await requireUser(req);
    const no = new URL(req.url).searchParams.get("no") ?? "";
    await assertVoucherRight(u, no, "delete");
    return NextResponse.json(await voidValveIssue(u, no));
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
export const PATCH = audited(handlePATCH);
export const DELETE = audited(handleDELETE);
