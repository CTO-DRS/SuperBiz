import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { transferStock, postStockCount } from "@/lib/erp/inventory";
import {
  parseJsonWith,
  warehouseCreateSchema,
  stockTransferSchema,
  stockCountSchema,
} from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "inventory:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const [company, warehouses, stocks, movements, lots, transfers, counts] = await Promise.all([
    db.company.findUnique({ where: { id: companyId }, select: { inventoryMethod: true, policyLocked: true } }),
    db.warehouse.findMany({ where: { companyId, active: true }, orderBy: [{ isDefault: "desc" }, { code: "asc" }] }),
    db.warehouseStock.findMany({
      where: { companyId },
      include: {
        warehouse: { select: { code: true, name: true } },
        product: { select: { sku: true, name: true, unit: true, costPrice: true, reorderLevel: true } },
      },
    }),
    db.stockMovement.findMany({
      where: { companyId },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        warehouse: { select: { code: true, name: true } },
        product: { select: { sku: true, name: true } },
      },
    }),
    db.stockLot.findMany({
      where: { companyId, remainingQty: { gt: 0 } },
      orderBy: { receivedAt: "asc" },
      take: 100,
      include: { product: { select: { sku: true, name: true } } },
    }),
    db.stockTransfer.findMany({ where: { companyId }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.stockCount.findMany({ where: { companyId }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);

  return NextResponse.json({
    inventoryMethod: company?.inventoryMethod ?? "WEIGHTED_AVERAGE",
    policyLocked: company?.policyLocked ?? false,
    warehouses,
    stocks,
    movements,
    lots,
    transfers,
    counts,
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "inventory:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "";

  return withIdempotency(req, ctx.companyId, `POST:/api/inventory:${action}`, async () => {
    await ensureSeed(ctx.companyId);

    try {
      if (action === "create_warehouse") {
        const parsed = parseJsonWith(warehouseCreateSchema, raw);
        if (!parsed.ok) return parsed.res;
        const wh = await db.warehouse.create({
          data: {
            companyId: ctx.companyId,
            branchId: parsed.data.branchId ?? ctx.branchId,
            code: parsed.data.code,
            name: parsed.data.name,
          },
        });
        await recordAudit(db, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: "CREATE_WAREHOUSE",
          entityType: "Warehouse",
          entityId: wh.id,
          after: { code: wh.code, name: wh.name },
          ip: ctx.ip,
        });
        return NextResponse.json({ warehouse: wh }, { status: 201 });
      }

      if (action === "transfer") {
        const parsed = parseJsonWith(stockTransferSchema, raw);
        if (!parsed.ok) return parsed.res;
        const trf = await db.$transaction(async (tx) => {
          const t = await transferStock(tx, {
            companyId: ctx.companyId,
            fromWarehouseId: parsed.data.fromWarehouseId,
            toWarehouseId: parsed.data.toWarehouseId,
            items: parsed.data.items,
            note: parsed.data.note,
            createdBy: ctx.actor,
          });
          await recordAudit(tx, {
            companyId: ctx.companyId,
            userId: ctx.userId,
            actor: ctx.actor,
            actorRole: ctx.role,
            action: "STOCK_TRANSFER",
            entityType: "StockTransfer",
            entityId: t.id,
            after: { transferNo: t.transferNo, from: t.fromWarehouseId, to: t.toWarehouseId },
            ip: ctx.ip,
          });
          return t;
        });
        return NextResponse.json({ transfer: trf, message: `تم التحويل ${trf.transferNo}` }, { status: 201 });
      }

      if (action === "stock_count") {
        const parsed = parseJsonWith(stockCountSchema, raw);
        if (!parsed.ok) return parsed.res;
        const count = await db.$transaction(async (tx) => {
          const c = await postStockCount(tx, {
            companyId: ctx.companyId,
            warehouseId: parsed.data.warehouseId,
            lines: parsed.data.lines,
            note: parsed.data.note,
            createdBy: ctx.actor,
          });
          await recordAudit(tx, {
            companyId: ctx.companyId,
            userId: ctx.userId,
            actor: ctx.actor,
            actorRole: ctx.role,
            action: "STOCK_COUNT",
            entityType: "StockCount",
            entityId: c.id,
            after: { countNo: c.countNo, totalDiffValue: c.totalDiffValue, journalEntryId: c.journalEntryId },
            ip: ctx.ip,
          });
          return c;
        });
        return NextResponse.json({ count, message: `تم اعتماد الجرد ${count.countNo}` }, { status: 201 });
      }

      if (action === "set_valuation_method") {
        const method =
          raw && typeof raw === "object" && "method" in raw ? String((raw as { method: unknown }).method) : "";
        if (method !== "FIFO" && method !== "WEIGHTED_AVERAGE") {
          return NextResponse.json({ error: "سياسة التقييم يجب أن تكون FIFO أو WEIGHTED_AVERAGE" }, { status: 400 });
        }
        const company = await db.company.findUnique({ where: { id: ctx.companyId } });
        if (company?.policyLocked) {
          return NextResponse.json(
            { error: "لا يمكن تغيير سياسة تقييم المخزون بأثر رجعي بعد بدء الحركات المخزنية" },
            { status: 409 },
          );
        }
        const updated = await db.company.update({
          where: { id: ctx.companyId },
          data: { inventoryMethod: method },
        });
        await recordAudit(db, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: "SET_INVENTORY_POLICY",
          entityType: "Company",
          entityId: ctx.companyId,
          before: { inventoryMethod: company?.inventoryMethod },
          after: { inventoryMethod: method },
          ip: ctx.ip,
        });
        return NextResponse.json({ inventoryMethod: updated.inventoryMethod });
      }

      return NextResponse.json({ error: `إجراء مخزني غير معروف: ${action}` }, { status: 400 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ مخزني";
      const status =
        msg.startsWith("INSUFFICIENT_STOCK") || msg === "SAME_WAREHOUSE_TRANSFER"
          ? 409
          : msg.includes("NOT_FOUND")
            ? 404
            : 400;
      return NextResponse.json({ error: msg }, { status });
    }
  });
}
