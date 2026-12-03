import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-route";
import { requireUser } from "@/lib/auth";
import { assertEntryDate, assertVoucherRight } from "@/lib/erp/rights";
import { listTransfers, postUnpackedTransfer, transferSchema, voidGreenTransfer } from "@/lib/erp/transfer";
import { audited } from "@/lib/audit";

export async function GET(req: Request) {
  try {
    await requirePerm(req, "stock.transfer.view");
    return NextResponse.json(await listTransfers());
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePOST(req: Request) {
  try {
    const u = await requirePerm(req, "stock.transfer.add");
    const body = transferSchema.parse(await req.json());
    assertEntryDate(u, body.date);
    return NextResponse.json(await postUnpackedTransfer(u, body));
  } catch (e) {
    return jsonError(e);
  }
}

async function handleDELETE(req: Request) {
  try {
    const u = await requireUser(req);
    const no = new URL(req.url).searchParams.get("no") ?? "";
    await assertVoucherRight(u, no, "delete");
    return NextResponse.json(await voidGreenTransfer(u, no));
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
export const DELETE = audited(handleDELETE);
