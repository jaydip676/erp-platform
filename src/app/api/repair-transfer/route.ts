import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { ApiError, jsonError } from "@/lib/api-route";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { assertEntryDate, assertVoucherRight } from "@/lib/erp/rights";
import { listRepair, postRepairTransfer, repairSchema } from "@/lib/erp/repair";
import { reverseVoucherTx } from "@/lib/erp/voucher-reverse";
import { audited } from "@/lib/audit";

export async function GET(req: Request) {
  try {
    await requirePerm(req, "rejections.view");
    return NextResponse.json(await listRepair());
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePOST(req: Request) {
  try {
    const u = await requirePerm(req, "rejections.repair.add");
    const body = repairSchema.parse(await req.json());
    assertEntryDate(u, body.date);
    return NextResponse.json(await postRepairTransfer(u, body));
  } catch (e) {
    return jsonError(e);
  }
}

async function handleDELETE(req: Request) {
  try {
    const u = await requireUser(req);
    const no = new URL(req.url).searchParams.get("no") ?? "";
    const v = await assertVoucherRight(u, no, "delete");
    if (v.voucherType !== "REPAIR") throw new ApiError("Repair transfer not found", 404);
    // The OK PCS must still be in stock; Second and Scrap entries are taken out and the Repair pile grows back.
    await prisma.$transaction((tx) => reverseVoucherTx(tx, u, no, "Removed"));
    return NextResponse.json({ voucher_no: no });
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
export const DELETE = audited(handleDELETE);
