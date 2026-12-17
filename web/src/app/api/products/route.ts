import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { sarToQirsh } from "@/lib/money";
import { parseJsonWith, productCreateSchema, productPatchSchema } from "@/lib/schemas";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit } from "@/lib/erp/audit";
import { getDefaultWarehouseId } from "@/lib/erp/inventory";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "inventory:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  const archived = req.nextUrl.searchParams.get("archived") === "1";

  const rows = await db.product.findMany({
    where: {
      companyId,
      archived,
      ...(q ? { OR: [{ name: { contains: q } }, { sku: { contains: q } }, { barcode: { contains: q } }] } : {}),
    },
    include: { warehouseStocks: { include: { warehouse: { select: { id: true, code: true, name: true } } } } },
    orderBy: { createdAt: "asc" },
  });

  const stockValue = rows.reduce((s, p) => s + Math.round(p.stockQty * p.costPrice), 0);
  return NextResponse.json({ products: rows, stockValue, stockValueNum: stockValue / 100 });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "inventory:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;
  await ensureSeed(ctx.companyId);

  const raw = await req.json().catch(() => null);
  const parsed = parseJsonWith(productCreateSchema, raw);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;

  const name = b.name.trim().slice(0, 120);
  const sku = (b.sku ?? "").trim() || `SKU-${Date.now().toString(36).toUpperCase()}`;

  const exists = await db.product.findUnique({ where: { sku } });
  if (exists) return NextResponse.json({ error: `رمز SKU مستخدم مسبقًا: ${sku}` }, { status: 409 });

  const costPrice = sarToQirsh(b.costPrice ?? 0);
  const salePrice = sarToQirsh(b.salePrice ?? 0);
  const stockQty = b.stockQty ?? 0;

  const product = await db.$transaction(async (tx) => {
    const created = await tx.product.create({
      data: {
        companyId: ctx.companyId,
        name,
        sku,
        barcode: b.barcode ? String(b.barcode).trim() : null,
        unit: (b.unit ?? "حبة").trim().slice(0, 20) || "حبة",
        category: (b.category ?? "عام").trim().slice(0, 40) || "عام",
        costPrice,
        salePrice,
        stockQty,
        reorderLevel: b.reorderLevel ?? 5,
        hasVariants: b.hasVariants ?? false,
        isComposite: b.isComposite ?? false,
        trackLot: b.trackLot ?? false,
        trackSerial: b.trackSerial ?? false,
        uomConversionsJson: b.uomConversionsJson ?? null,
        variantsJson: b.variantsJson ?? null,
        bomItemsJson: b.bomItemsJson ?? null,
      },
    });

    const whId = b.warehouseId ?? ctx.warehouseId ?? (await getDefaultWarehouseId(tx, ctx.companyId));
    await tx.warehouseStock.upsert({
      where: { warehouseId_productId: { warehouseId: whId, productId: created.id } },
      create: { companyId: ctx.companyId, warehouseId: whId, productId: created.id, qty: stockQty },
      update: { qty: stockQty },
    });
    if (stockQty > 0) {
      await tx.stockLot.create({
        data: {
          companyId: ctx.companyId,
          warehouseId: whId,
          productId: created.id,
          lotNumber: "INIT",
          qty: stockQty,
          remainingQty: stockQty,
          unitCost: costPrice,
        },
      });
      await tx.stockMovement.create({
        data: {
          companyId: ctx.companyId,
          warehouseId: whId,
          productId: created.id,
          type: "IN",
          qty: stockQty,
          unitCost: costPrice,
          totalCost: Math.round(stockQty * costPrice),
          refType: "OPENING_STOCK",
          refId: created.id,
          note: "رصيد افتتاحي عند إنشاء الصنف",
          createdBy: ctx.actor,
        },
      });
    }

    await recordAudit(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      actor: ctx.actor,
      actorRole: ctx.role,
      action: "CREATE_PRODUCT",
      entityType: "Product",
      entityId: created.id,
      after: { sku, name, costPrice, salePrice, stockQty },
      ip: ctx.ip,
    });
    return created;
  });

  return NextResponse.json({ product }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "inventory:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const parsed = parseJsonWith(productPatchSchema, raw);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;

  const existing = await db.product.findFirst({ where: { id: b.id, companyId: ctx.companyId } });
  if (!existing) return NextResponse.json({ error: "المنتج غير موجود" }, { status: 404 });

  const data: Record<string, unknown> = {};
  if (b.name !== undefined) data.name = b.name.trim().slice(0, 120);
  if (b.category !== undefined) data.category = b.category.trim().slice(0, 40);
  if (b.unit !== undefined) data.unit = b.unit.trim().slice(0, 20);
  if (b.costPrice !== undefined) data.costPrice = sarToQirsh(b.costPrice);
  if (b.salePrice !== undefined) data.salePrice = sarToQirsh(b.salePrice);
  if (b.reorderLevel !== undefined) data.reorderLevel = b.reorderLevel;
  if (b.archived !== undefined) data.archived = b.archived;
  if (b.stockQty !== undefined) data.stockQty = b.stockQty;

  const product = await db.$transaction(async (tx) => {
    const updated = await tx.product.update({ where: { id: existing.id }, data });
    if (b.stockQty !== undefined && b.stockQty !== existing.stockQty) {
      const whId = ctx.warehouseId ?? (await getDefaultWarehouseId(tx, ctx.companyId));
      await tx.warehouseStock.upsert({
        where: { warehouseId_productId: { warehouseId: whId, productId: existing.id } },
        create: { companyId: ctx.companyId, warehouseId: whId, productId: existing.id, qty: b.stockQty },
        update: { qty: b.stockQty },
      });
    }
    await recordAudit(tx, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      actor: ctx.actor,
      actorRole: ctx.role,
      action: "UPDATE_PRODUCT",
      entityType: "Product",
      entityId: existing.id,
      before: { name: existing.name, stockQty: existing.stockQty, salePrice: existing.salePrice },
      after: data,
      ip: ctx.ip,
    });
    return updated;
  });

  return NextResponse.json({ product });
}
