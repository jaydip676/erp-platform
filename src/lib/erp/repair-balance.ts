import type { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/api-route";
import { prisma } from "@/lib/prisma";

type Db = Prisma.TransactionClient | typeof prisma;

/** What happens to repaired pieces: back to OK stock, or down to Second or Scrap. */
export const REPAIR_OUTCOMES = ["REPAIR_OK", "REPAIR_SECOND", "REPAIR_SCRAP"] as const;

/**
 * Repair PCS still waiting, per product: everything recorded as Repair (inspection, opening stock)
 * minus what repair transfers have already moved on. Removed vouchers do not count.
 */
export async function pendingRepairByProduct(db: Db, productId?: number) {
  const rows = await db.rejection.groupBy({
    by: ["productId", "rejectionType"],
    where: {
      rejectionType: { in: ["REPAIR", ...REPAIR_OUTCOMES] },
      productId: productId ?? { not: null },
      voucher: { status: { not: "VOID" } },
    },
    _sum: { quantity: true },
  });
  const m = new Map<number, number>();
  for (const r of rows) {
    if (r.productId == null) continue;
    m.set(r.productId, (m.get(r.productId) ?? 0) + (r.rejectionType === "REPAIR" ? 1 : -1) * (r._sum.quantity ?? 0));
  }
  return m;
}

/**
 * A voucher that recorded Repair PCS cannot be removed or changed once repair transfers have moved those
 * PCS on, because the repair pile would go below zero.
 */
export async function assertRepairNotUsed(tx: Prisma.TransactionClient, voucherId: number, voucherNo: string) {
  const mine = await tx.rejection.groupBy({
    by: ["productId"],
    where: { voucherId, rejectionType: "REPAIR", productId: { not: null } },
    _sum: { quantity: true },
  });
  for (const r of mine) {
    if (r.productId == null) continue;
    const pending = (await pendingRepairByProduct(tx, r.productId)).get(r.productId) ?? 0;
    const qty = r._sum.quantity ?? 0;
    if (pending - qty < 0) {
      throw new ApiError(`${voucherNo} recorded ${qty} Repair PCS and some were already moved on in a repair transfer, so it cannot be changed. Remove that repair transfer first.`, 409);
    }
  }
}
