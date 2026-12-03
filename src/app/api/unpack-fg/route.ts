import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-route";
import { requireUser } from "@/lib/auth";
import { assertEntryDate, assertVoucherRight } from "@/lib/erp/rights";
import { listUnpacks, postUnpack, unpackSchema, voidUnpack } from "@/lib/erp/unpack";
import { audited } from "@/lib/audit";

export async function GET(req: Request) {
  try {
    await requirePerm(req, "stock.unpack.view");
    return NextResponse.json(await listUnpacks());
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePOST(req: Request) {
  try {
    const u = await requirePerm(req, "stock.unpack.add");
    const body = unpackSchema.parse(await req.json());
    assertEntryDate(u, body.date);
    return NextResponse.json(await postUnpack(u, body));
  } catch (e) {
    return jsonError(e);
  }
}

async function handleDELETE(req: Request) {
  try {
    const u = await requireUser(req);
    const no = new URL(req.url).searchParams.get("no") ?? "";
    await assertVoucherRight(u, no, "delete");
    return NextResponse.json(await voidUnpack(u, no));
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
export const DELETE = audited(handleDELETE);
