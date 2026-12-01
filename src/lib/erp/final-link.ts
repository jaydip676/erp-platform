import { ApiError } from "@/lib/api-route";
import { prisma } from "@/lib/prisma";
import { formulaTag } from "@/lib/erp/codes";

/** The master batch group a master formula's batches are numbered under, e.g. MB-MASTERV2. */
export const groupOfFormula = (r: { name: string | null; code: string }) => `MB-${formulaTag(r)}`;

/**
 * A final formula is made from one master formula, and that master formula has only that final formula.
 * Refuses a final batch that mixes them up: the wrong master group for the formula, or a manual
 * (no formula) final batch from a master group that already has its own final formula.
 */
export async function assertFinalLink(formulaId: number | null | undefined, group: string) {
  if (formulaId) {
    const f = await prisma.recipe.findFirst({ where: { id: formulaId, active: true }, include: { masterRecipe: true } });
    if (!f) throw new ApiError("Formula not found", 404);
    const label = f.name || f.code;
    if (!f.masterRecipe || !f.masterRecipe.active) throw new ApiError(`${label} is not linked to a master batch formula yet. Set it in Batch Master first.`, 409);
    const expected = groupOfFormula(f.masterRecipe);
    if (expected !== group) throw new ApiError(`${label} is made from ${f.masterRecipe.name || f.masterRecipe.code} batches (${expected}), not ${group}.`, 409);
    return;
  }
  const masters = await prisma.recipe.findMany({
    where: { active: true, batchType: "MASTER" },
    select: { name: true, code: true, finalRecipe: { select: { name: true, code: true, active: true } } },
  });
  const m = masters.find((x) => groupOfFormula(x) === group);
  if (m?.finalRecipe?.active) {
    throw new ApiError(`${group} is made into ${m.finalRecipe.name || m.finalRecipe.code}. Use that final formula for it.`, 409);
  }
}
