import { requirePerm } from "@/lib/access";
import { requireUser } from "@/lib/auth";
import { assertEntryDate, assertVoucherRight } from "@/lib/erp/rights";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-route";
import { openingStockSchema } from "@/lib/schemas";
import { postOpeningStock } from "@/lib/erp/transactions";
import { plantableIds, editOpening, listOpenings, openingBulkSchema, openingForEdit, postOpeningBulk, voidOpening } from "@/lib/erp/opening";
import { audited } from "@/lib/audit";

export async function GET(req: Request) {
  try {
    await requirePerm(req, "masters.opening.view");
    // One entry as editable lines, for the Edit popup.
    const no = new URL(req.url).searchParams.get("no");
    if (new URL(req.url).searchParams.get("plantable")) return NextResponse.json(await plantableIds());
    if (no) return NextResponse.json(await openingForEdit(no));
    return NextResponse.json(await listOpenings());
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePOST(req: Request) {
  try {
    const u = await requirePerm(req, "masters.opening.add");
    const json = await req.json();
    // Many lines at once (the Opening Stock screen), or the older one-line form.
    if (json && Array.isArray(json.lines)) {
      const body = openingBulkSchema.parse(json);
      assertEntryDate(u, body.date);
      return NextResponse.json(await postOpeningBulk(u, body));
    }
    const one = openingStockSchema.parse(json);
    assertEntryDate(u, one.date);
    return NextResponse.json(await postOpeningStock(u, one));
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePATCH(req: Request) {
  try {
    const u = await requirePerm(req, "masters.opening.edit");
    const no = new URL(req.url).searchParams.get("no") ?? "";
    const body = openingBulkSchema.parse(await req.json());
    await assertVoucherRight(u, no, "edit");
    assertEntryDate(u, body.date);
    return NextResponse.json(await editOpening(u, no, body));
  } catch (e) {
    return jsonError(e);
  }
}

async function handleDELETE(req: Request) {
  try {
    const u = await requireUser(req);
    const no = new URL(req.url).searchParams.get("no") ?? "";
    await assertVoucherRight(u, no, "delete");
    return NextResponse.json(await voidOpening(u, no));
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
export const PATCH = audited(handlePATCH);
export const DELETE = audited(handleDELETE);
