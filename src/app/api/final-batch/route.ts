import { assertEntryDate } from "@/lib/erp/rights";
import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-route";
import { finalBatchSchema } from "@/lib/schemas";
import { postFinalBatch } from "@/lib/erp/transactions";
import { audited } from "@/lib/audit";

async function handlePOST(req: Request) {
  try {
    const u = await requirePerm(req, "mixing.final.add");
    const body = finalBatchSchema.parse(await req.json());
    assertEntryDate(u, body.date);
    const result = await postFinalBatch(u, body);
    return NextResponse.json(result);
  } catch (e) {
    return jsonError(e);
  }
}

export const POST = audited(handlePOST);
