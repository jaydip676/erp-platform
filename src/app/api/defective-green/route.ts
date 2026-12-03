import { NextResponse } from "next/server";
import { requirePerm } from "@/lib/access";
import { requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/api-route";
import { assertEntryDate, assertVoucherRight } from "@/lib/erp/rights";
import { assertDefective, defectiveSchema, greenTubeInfo, postDefectiveGreen } from "@/lib/erp/defective-green";
import { audited } from "@/lib/audit";

/** Standard KG per piece and green tubes in stock for a size (?size=). */
export async function GET(req: Request) {
  try {
    await requirePerm(req, "process.defective.view", "process.defective.add");
    const size = new URL(req.url).searchParams.get("size") ?? "";
    return NextResponse.json(await greenTubeInfo(size));
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePOST(req: Request) {
  try {
    const u = await requirePerm(req, "process.defective.add");
    const body = defectiveSchema.parse(await req.json());
    assertEntryDate(u, body.date);
    return NextResponse.json(await postDefectiveGreen(u, body));
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePATCH(req: Request) {
  try {
    const u = await requireUser(req);
    const no = new URL(req.url).searchParams.get("no") ?? "";
    const body = defectiveSchema.parse(await req.json());
    await assertDefective(no);
    await assertVoucherRight(u, no, "edit");
    assertEntryDate(u, body.date);
    return NextResponse.json(await postDefectiveGreen(u, body, no));
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
export const PATCH = audited(handlePATCH);
