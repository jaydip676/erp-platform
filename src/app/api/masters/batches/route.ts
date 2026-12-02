import { bustMasters, cachedMaster } from "@/lib/server-cache";
import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { ApiError, jsonError } from "@/lib/api-route";
import { prisma } from "@/lib/prisma";
import { formulaTag } from "@/lib/erp/codes";
import { audited } from "@/lib/audit";

export async function GET(req: Request) {
  try {
    await requireUser(req);
    return NextResponse.json(
      await cachedMaster(`m:masters/batches${new URL(req.url).search}`, async () => {
      const rows = await prisma.recipe.findMany({
        where: { active: true },
        include: {
          items: { include: { material: true } },
          masterRecipe: { select: { id: true, name: true, code: true, active: true } },
          finalRecipe: { select: { id: true, name: true, code: true, active: true } },
        },
        orderBy: { code: "asc" },
      });
      return (
        rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          batch_type: r.batchType,
          master_kg: r.masterKg,
          // A final formula is made from one master formula; a master formula is used by at most one final.
          master_recipe_id: r.masterRecipe?.active ? r.masterRecipe.id : null,
          master_name: r.masterRecipe?.active ? r.masterRecipe.name || r.masterRecipe.code : null,
          final_recipe_id: r.finalRecipe?.active ? r.finalRecipe.id : null,
          final_name: r.finalRecipe?.active ? r.finalRecipe.name || r.finalRecipe.code : null,
          total_kg: r.items.reduce((s, i) => s + Number(i.kgPerBatch), 0),
          items: r.items.map((i) => ({
            material_id: i.materialId,
            code: i.material.code,
            name: i.material.name,
            kg: Number(i.kgPerBatch),
            unit: "KGS",
            marking: i.marking,
            size: i.itemSize,
            quality: i.quality,
            mfg_use: i.mfgUse,
          })),
        }))
      );
      }),
    );
  } catch (e) {
    return jsonError(e);
  }
}

/** Next free code in the BM-0001, BM-0002 ... sequence. Deleted formulas keep their number, so it is never reused. */
async function nextCode() {
  const rows = await prisma.recipe.findMany({ select: { code: true } });
  let max = 0;
  for (const r of rows) {
    const m = /^BM-(\d+)$/.exec(r.code);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `BM-${String(max + 1).padStart(4, "0")}`;
}

/**
 * A final formula must be linked to one active master formula, and a master formula can have only one final.
 * Returns the id to save (null for a master formula).
 */
async function checkMasterLink(batchType: "MASTER" | "FINAL", masterRecipeId: number | null | undefined, selfId: number | null) {
  if (batchType === "MASTER") {
    // A master formula that a final formula is made from cannot become a final itself.
    if (selfId != null) {
      const used = await prisma.recipe.findFirst({ where: { masterRecipeId: selfId, active: true }, select: { name: true, code: true } });
      if (used) throw new ApiError(`${used.name || used.code} is made from this master formula, so it must stay a master formula.`, 409);
    }
    return null;
  }
  if (!masterRecipeId) throw new ApiError("Choose the master batch formula this final formula is made from.");
  const master = await prisma.recipe.findFirst({ where: { id: masterRecipeId, active: true } });
  if (!master || (master.batchType || "MASTER") !== "MASTER") throw new ApiError("Choose a master batch formula.");
  const taken = await prisma.recipe.findFirst({ where: { masterRecipeId, active: true, ...(selfId != null ? { id: { not: selfId } } : {}) }, select: { name: true, code: true } });
  if (taken) throw new ApiError(`${master.name || master.code} is already used by ${taken.name || taken.code}. A master formula has only one final formula.`, 409);
  return masterRecipeId;
}

const createSchema = z.object({
  code: z.string().optional(),
  name: z.string().min(1),
  batch_type: z.enum(["MASTER", "FINAL"]),
  master_kg: z.number().positive().optional().default(60),
  /** Final formulas: the master formula it is made from. */
  master_recipe_id: z.number().int().nullable().optional(),
  items: z.array(z.object({
    material_id: z.number().int(),
    kg: z.number().positive(),
    marking: z.string().optional().default(""),
    size: z.string().optional().default(""),
    quality: z.string().optional().default(""),
    mfg_use: z.string().optional().default(""),
  })).min(1),
});

async function handlePOST(req: Request) {
  try {
    await requirePerm(req, "masters.batches.add");
    const body = createSchema.parse(await req.json());
    const code = await nextCode();
    const masterRecipeId = await checkMasterLink(body.batch_type, body.master_recipe_id, null);
    const existing = null as null | { id: number };
    if (existing) {
      // The code belonged to a deleted formula: replace it instead of failing on the unique code.
      const revived = await prisma.$transaction(async (tx) => {
        await tx.recipeItem.deleteMany({ where: { recipeId: existing.id } });
        return tx.recipe.update({
          where: { id: existing.id },
          data: {
            name: body.name.trim(),
            batchType: body.batch_type,
            masterKg: body.master_kg,
            masterRecipeId,
            active: true,
            items: {
              create: body.items.map((i) => ({
                materialId: i.material_id,
                kgPerBatch: i.kg,
                marking: i.marking,
                itemSize: i.size,
                quality: i.quality,
                mfgUse: i.mfg_use,
              })),
            },
          },
        });
      });
      return NextResponse.json({ id: revived.id, code: revived.code });
    }
    const row = await prisma.recipe.create({
      data: {
        code,
        name: body.name.trim(),
        batchType: body.batch_type,
        masterKg: body.master_kg,
        masterRecipeId,
        items: {
          create: body.items.map((i) => ({
            materialId: i.material_id,
            kgPerBatch: i.kg,
            marking: i.marking,
            itemSize: i.size,
            quality: i.quality,
            mfgUse: i.mfg_use,
          })),
        },
      },
    });
    return NextResponse.json({ id: row.id, code: row.code });
  } catch (e) {
    return jsonError(e);
  } finally {
    bustMasters();
  }
}

/** Removes a saved formula from the list. Posted batches are not affected. */
async function handleDELETE(req: Request) {
  try {
    await requirePerm(req, "masters.batches.delete");
    const id = z.number().int().parse(Number(new URL(req.url).searchParams.get("id")));
    const recipe = await prisma.recipe.findFirst({ where: { id, active: true } });
    if (!recipe) throw new ApiError("Batch formula not found", 404);
    const finalOf = await prisma.recipe.findFirst({ where: { masterRecipeId: id, active: true }, select: { name: true, code: true } });
    if (finalOf) throw new ApiError(`${finalOf.name || finalOf.code} is made from this master formula. Delete or change that final formula first.`, 409);
    // The link is released, so another final formula can use the master formula later.
    await prisma.recipe.update({ where: { id }, data: { active: false, masterRecipeId: null } });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  } finally {
    bustMasters();
  }
}

async function handlePATCH(req: Request) {
  try {
    await requirePerm(req, "masters.batches.edit");
    const body = createSchema.extend({ id: z.number().int() }).parse(await req.json());
    const current = await prisma.recipe.findFirst({ where: { id: body.id, active: true } });
    if (!current) throw new ApiError("Batch formula not found", 404);
    const code = current.code;
    const masterRecipeId = await checkMasterLink(body.batch_type, body.master_recipe_id, body.id);
    const materialIds = body.items.map((i) => i.material_id);
    if (new Set(materialIds).size !== materialIds.length) throw new ApiError("A material is listed twice. Combine the KG on one line.");
    // Batch numbers carry the formula name (MB-MASTERV2-..., FB-FINALV2-MB-MASTERV2-...).
    // On a rename, the batches already made move to the new name so they stay in one group.
    const oldTag = formulaTag(current);
    const newTag = formulaTag({ name: body.name.trim(), code });
    if (oldTag !== newTag) {
      const others = await prisma.recipe.findMany({ where: { active: true, id: { not: body.id } }, select: { name: true, code: true } });
      if (others.some((r) => formulaTag(r) === newTag)) throw new ApiError(`Another formula already uses the name ${body.name.trim()}.`, 409);
    }
    const row = await prisma.$transaction(async (tx) => {
      if (oldTag !== newTag) {
        const isMaster = (current.batchType || "MASTER") === "MASTER";
        const pattern = isMaster ? [`MB-${oldTag}-`, `-MB-${oldTag}-`] : [`FB-${oldTag}-`];
        const batches = await tx.batch.findMany({ where: { OR: pattern.map((p) => ({ batchNo: { contains: p } })) }, select: { id: true, batchNo: true } });
        for (const b of batches) {
          let next = b.batchNo;
          if (isMaster) {
            if (next.startsWith(`MB-${oldTag}-`)) next = `MB-${newTag}-` + next.slice(`MB-${oldTag}-`.length);
            next = next.replace(`-MB-${oldTag}-`, `-MB-${newTag}-`);
          } else if (next.startsWith(`FB-${oldTag}-`)) {
            next = `FB-${newTag}-` + next.slice(`FB-${oldTag}-`.length);
          }
          if (next !== b.batchNo) await tx.batch.update({ where: { id: b.id }, data: { batchNo: next } });
        }
      }
      await tx.recipeItem.deleteMany({ where: { recipeId: body.id } });
      return tx.recipe.update({
        where: { id: body.id },
        data: {
          code,
          name: body.name.trim(),
          batchType: body.batch_type,
          masterKg: body.master_kg,
          masterRecipeId,
          items: {
            create: body.items.map((i) => ({
              materialId: i.material_id,
              kgPerBatch: i.kg,
              marking: i.marking,
              itemSize: i.size,
              quality: i.quality,
              mfgUse: i.mfg_use,
            })),
          },
        },
      });
    });
    return NextResponse.json({ id: row.id, code: row.code });
  } catch (e) {
    return jsonError(e);
  } finally {
    bustMasters();
  }
}

export const POST = audited(handlePOST);
export const DELETE = audited(handleDELETE);
export const PATCH = audited(handlePATCH);
