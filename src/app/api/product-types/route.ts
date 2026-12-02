import { bustMasters, cachedMaster } from "@/lib/server-cache";
import { requirePerm } from "@/lib/access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { ApiError, jsonError } from "@/lib/api-route";
import { prisma } from "@/lib/prisma";
import { audited } from "@/lib/audit";

/** Types every plant starts with. Matched case-insensitively, so existing CAR RADIAL / MOTOR CYCLE rows are reused. */
const DEFAULT_TYPES = ["Bicycle Tubes", "Car Radial", "Motor Cycle", "OTR"];

const nameSchema = z.object({ name: z.string().trim().min(1).max(80) });

/** Product types that exist on the product list but not yet in the type table (first run, imports). */
async function syncFromCatalog() {
  const [known, used] = await Promise.all([
    prisma.productType.findMany({ select: { name: true } }),
    prisma.catalogItem.findMany({ where: { active: true }, select: { category: true }, orderBy: { id: "asc" } }),
  ]);
  const have = new Set(known.map((t) => t.name.toLowerCase()));
  const missing: string[] = [];
  for (const { category } of [...used, ...DEFAULT_TYPES.map((category) => ({ category }))]) {
    const name = category.trim();
    if (!name || have.has(name.toLowerCase())) continue;
    have.add(name.toLowerCase());
    missing.push(name);
  }
  if (missing.length) await prisma.productType.createMany({ data: missing.map((name) => ({ name })), skipDuplicates: true });
}

export async function GET(req: Request) {
  try {
    await requireUser(req);
    return NextResponse.json(
      await cachedMaster(`m:product-types${new URL(req.url).search}`, async () => {
      await syncFromCatalog();
      const rows = await prisma.productType.findMany({ where: { active: true }, orderBy: { id: "asc" } });
      return (rows.map((t) => ({ id: t.id, name: t.name })));
      }),
    );
  } catch (e) {
    return jsonError(e);
  }
}

async function handlePOST(req: Request) {
  try {
    await requirePerm(req, "masters.products.add");
    const { name } = nameSchema.parse(await req.json());
    const existing = await prisma.productType.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });
    if (existing?.active) throw new ApiError(`${existing.name} is already a product type.`, 409);
    const row = existing
      ? await prisma.productType.update({ where: { id: existing.id }, data: { active: true } })
      : await prisma.productType.create({ data: { name } });
    return NextResponse.json({ id: row.id, name: row.name });
  } catch (e) {
    return jsonError(e);
  } finally {
    bustMasters();
  }
}

/** Renames a type. Its products move to the new name with it. */
async function handlePATCH(req: Request) {
  try {
    await requirePerm(req, "masters.products.edit");
    const body = z.object({ id: z.number().int(), name: z.string().trim().min(1).max(80) }).parse(await req.json());
    const type = await prisma.productType.findUnique({ where: { id: body.id } });
    if (!type || !type.active) throw new ApiError("Product type not found", 404);
    if (type.name === body.name) return NextResponse.json({ id: type.id, name: type.name });
    const clash = await prisma.productType.findFirst({ where: { id: { not: type.id }, name: { equals: body.name, mode: "insensitive" } } });
    if (clash?.active) throw new ApiError(`${clash.name} is already a product type.`, 409);
    await prisma.$transaction(async (tx) => {
      // A removed type with the same name would block the rename, so it gives up the name.
      if (clash) await tx.productType.update({ where: { id: clash.id }, data: { name: `${clash.name}~removed~${clash.id}` } });
      await tx.catalogItem.updateMany({ where: { category: type.name }, data: { category: body.name } });
      await tx.productType.update({ where: { id: type.id }, data: { name: body.name } });
    });
    return NextResponse.json({ id: type.id, name: body.name });
  } catch (e) {
    return jsonError(e);
  } finally {
    bustMasters();
  }
}

/** Removes a type and hides its products. Both are soft-deleted (active = false). */
async function handleDELETE(req: Request) {
  try {
    await requirePerm(req, "masters.products.delete");
    const id = z.number().int().parse(Number(new URL(req.url).searchParams.get("id")));
    const type = await prisma.productType.findUnique({ where: { id } });
    if (!type) throw new ApiError("Product type not found", 404);
    const [products] = await prisma.$transaction([
      prisma.catalogItem.updateMany({ where: { category: type.name, active: true }, data: { active: false } }),
      prisma.productType.update({ where: { id }, data: { active: false } }),
    ]);
    return NextResponse.json({ ok: true, products_removed: products.count });
  } catch (e) {
    return jsonError(e);
  } finally {
    bustMasters();
  }
}

export const POST = audited(handlePOST);
export const PATCH = audited(handlePATCH);
export const DELETE = audited(handleDELETE);
