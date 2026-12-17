/**
 * محرك المخزون المؤسسي — متعدد المستودعات، سجل حركات غير قابل للتعديل،
 * تتبع التشغيلات/السيريال/الصلاحية، وتقييم FIFO والمتوسط المرجح (Weighted Average).
 */
import { Prisma } from "@prisma/client";
import { postJournal } from "@/lib/journal";

export type InventoryMethod = "WEIGHTED_AVERAGE" | "FIFO";

export async function getDefaultWarehouseId(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const existing = await tx.warehouse.findFirst({
    where: { companyId, active: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
  if (existing) return existing.id;

  const company = await tx.company.upsert({
    where: { id: companyId },
    create: { id: companyId, code: companyId.slice(0, 12).toUpperCase(), name: "شركة سوبر بيز" },
    update: {},
  });
  const created = await tx.warehouse.create({
    data: { companyId: company.id, code: "WH-MAIN", name: "المستودع الرئيسي", isDefault: true },
  });
  return created.id;
}

export async function getCompanyInventoryMethod(
  tx: Prisma.TransactionClient,
  companyId: string,
): Promise<InventoryMethod> {
  const company = await tx.company.findUnique({ where: { id: companyId }, select: { inventoryMethod: true } });
  return company?.inventoryMethod === "FIFO" ? "FIFO" : "WEIGHTED_AVERAGE";
}

/**
 * استلام مخزون (شراء / مرتجع بيع / رصيد افتتاحي / تسوية موجبة)
 * يُحدّث WarehouseStock + StockLot (لـFIFO) + المتوسط المرجح + Product.stockQty + StockMovement
 */
export async function receiveStock(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    warehouseId?: string | null;
    productId: string;
    qty: number;
    unitCost: number; // قروش
    type: "IN" | "RETURN_IN" | "ADJUSTMENT";
    refType?: string;
    refId?: string;
    lotNumber?: string | null;
    serialNumber?: string | null;
    expiryDate?: Date | null;
    note?: string;
    createdBy?: string | null;
  },
): Promise<{ totalCost: number; warehouseId: string; newAvgCost: number }> {
  if (opts.qty <= 0) throw new Error("INVALID_QTY: receiveStock requires qty > 0");
  if (!Number.isSafeInteger(opts.unitCost) || opts.unitCost < 0) {
    throw new Error("INVALID_UNIT_COST: unitCost must be non-negative integer qirsh");
  }

  const warehouseId = opts.warehouseId || (await getDefaultWarehouseId(tx, opts.companyId));
  const product = await tx.product.findFirst({ where: { id: opts.productId, companyId: opts.companyId } });
  if (!product) throw new Error(`PRODUCT_NOT_FOUND:${opts.productId}`);

  const totalCost = Math.round(opts.qty * opts.unitCost);

  // تحديث المتوسط المرجح للتكلفة بدقة القروش
  const prevQty = Math.max(0, product.stockQty);
  const prevVal = Math.round(prevQty * product.costPrice);
  const newQtyTotal = prevQty + opts.qty;
  const newAvgCost = newQtyTotal > 0 ? Math.round((prevVal + totalCost) / newQtyTotal) : opts.unitCost;

  // 1) تحديث مخزون المستودع
  await tx.warehouseStock.upsert({
    where: { warehouseId_productId: { warehouseId, productId: product.id } },
    create: { companyId: opts.companyId, warehouseId, productId: product.id, qty: opts.qty },
    update: { qty: { increment: opts.qty } },
  });

  // 2) إضافة طبقة FIFO / تشغيلة
  await tx.stockLot.create({
    data: {
      companyId: opts.companyId,
      warehouseId,
      productId: product.id,
      lotNumber: opts.lotNumber || `LOT-${Date.now().toString(36).toUpperCase()}`,
      serialNumber: opts.serialNumber ?? null,
      expiryDate: opts.expiryDate ?? null,
      qty: opts.qty,
      remainingQty: opts.qty,
      unitCost: opts.unitCost,
    },
  });

  // 3) تحديث الإجمالي ومتوسط التكلفة في Product
  await tx.product.update({
    where: { id: product.id },
    data: {
      stockQty: { increment: opts.qty },
      costPrice: newAvgCost,
    },
  });

  // 4) تسجيل حركة المخزون غير القابلة للتعديل
  await tx.stockMovement.create({
    data: {
      companyId: opts.companyId,
      warehouseId,
      productId: product.id,
      type: opts.type,
      qty: opts.qty,
      unitCost: opts.unitCost,
      totalCost,
      lotNumber: opts.lotNumber ?? null,
      refType: opts.refType ?? null,
      refId: opts.refId ?? null,
      note: opts.note ?? null,
      createdBy: opts.createdBy ?? null,
    },
  });

  // تثبيت سياسة التقييم بعد أول حركة فعلية
  await tx.company.updateMany({
    where: { id: opts.companyId, policyLocked: false },
    data: { policyLocked: true },
  });

  return { totalCost, warehouseId, newAvgCost };
}

/**
 * صرف مخزون (بيع / مرتجع شراء / تسوية سالبة)
 * يحسب COGS بدقة القروش وفق سياسة الشركة (FIFO أو WEIGHTED_AVERAGE) ويمنع المخزون السالب.
 */
export async function consumeStock(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    warehouseId?: string | null;
    productId: string;
    qty: number;
    type: "OUT" | "RETURN_OUT" | "ADJUSTMENT";
    refType?: string;
    refId?: string;
    note?: string;
    createdBy?: string | null;
  },
): Promise<{ totalCost: number; unitCost: number; warehouseId: string }> {
  if (opts.qty <= 0) throw new Error("INVALID_QTY: consumeStock requires qty > 0");

  const warehouseId = opts.warehouseId || (await getDefaultWarehouseId(tx, opts.companyId));
  const product = await tx.product.findFirst({ where: { id: opts.productId, companyId: opts.companyId } });
  if (!product) throw new Error(`PRODUCT_NOT_FOUND:${opts.productId}`);

  // مزامنة مخزون المستودع الافتراضي للمنتجات الموروثة إن لم تُنشأ لها صفوف WarehouseStock بعد
  let whStock = await tx.warehouseStock.findUnique({
    where: { warehouseId_productId: { warehouseId, productId: product.id } },
  });
  if (!whStock && product.stockQty > 0) {
    const anyWhRows = await tx.warehouseStock.count({ where: { productId: product.id } });
    if (anyWhRows === 0) {
      whStock = await tx.warehouseStock.create({
        data: { companyId: opts.companyId, warehouseId, productId: product.id, qty: product.stockQty },
      });
    }
  }

  const available = whStock ? whStock.qty : 0;
  if (available + 1e-9 < opts.qty || product.stockQty + 1e-9 < opts.qty) {
    throw new Error(`INSUFFICIENT_STOCK:${product.name}:avail=${available}:req=${opts.qty}`);
  }

  const method = await getCompanyInventoryMethod(tx, opts.companyId);
  let totalCost = 0;

  if (method === "FIFO") {
    let remaining = opts.qty;
    const lots = await tx.stockLot.findMany({
      where: { companyId: opts.companyId, warehouseId, productId: product.id, remainingQty: { gt: 0 } },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
    });
    for (const lot of lots) {
      if (remaining <= 0) break;
      const take = Math.min(lot.remainingQty, remaining);
      totalCost += Math.round(take * lot.unitCost);
      await tx.stockLot.update({
        where: { id: lot.id },
        data: { remainingQty: lot.remainingQty - take },
      });
      remaining -= take;
    }
    if (remaining > 1e-9) {
      totalCost += Math.round(remaining * product.costPrice);
    }
  } else {
    totalCost = Math.round(opts.qty * product.costPrice);
  }

  const unitCost = Math.round(totalCost / opts.qty);

  // خصم من المستودع والإجمالي
  await tx.warehouseStock.update({
    where: { warehouseId_productId: { warehouseId, productId: product.id } },
    data: { qty: { decrement: opts.qty } },
  });
  await tx.product.update({
    where: { id: product.id },
    data: { stockQty: { decrement: opts.qty } },
  });

  await tx.stockMovement.create({
    data: {
      companyId: opts.companyId,
      warehouseId,
      productId: product.id,
      type: opts.type,
      qty: -opts.qty,
      unitCost,
      totalCost,
      refType: opts.refType ?? null,
      refId: opts.refId ?? null,
      note: opts.note ?? null,
      createdBy: opts.createdBy ?? null,
    },
  });

  return { totalCost, unitCost, warehouseId };
}

/**
 * تحويل مخزون ذري بين مستودعين مع الحفاظ على التكلفة وسجل الحركات.
 */
export async function transferStock(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    items: Array<{ productId: string; qty: number }>;
    note?: string;
    createdBy?: string | null;
  },
) {
  if (opts.fromWarehouseId === opts.toWarehouseId) {
    throw new Error("SAME_WAREHOUSE_TRANSFER");
  }
  const [fromWh, toWh] = await Promise.all([
    tx.warehouse.findFirst({ where: { id: opts.fromWarehouseId, companyId: opts.companyId } }),
    tx.warehouse.findFirst({ where: { id: opts.toWarehouseId, companyId: opts.companyId } }),
  ]);
  if (!fromWh || !toWh) throw new Error("WAREHOUSE_NOT_FOUND");

  const transferNo = `TRF-${Date.now().toString(36).toUpperCase()}`;
  const recordedItems: Array<{ productId: string; qty: number; unitCost: number }> = [];

  for (const item of opts.items) {
    const product = await tx.product.findFirst({ where: { id: item.productId, companyId: opts.companyId } });
    if (!product) throw new Error(`PRODUCT_NOT_FOUND:${item.productId}`);

    let src = await tx.warehouseStock.findUnique({
      where: { warehouseId_productId: { warehouseId: fromWh.id, productId: product.id } },
    });
    if (!src && product.stockQty > 0) {
      const anyWh = await tx.warehouseStock.count({ where: { productId: product.id } });
      if (anyWh === 0) {
        src = await tx.warehouseStock.create({
          data: { companyId: opts.companyId, warehouseId: fromWh.id, productId: product.id, qty: product.stockQty },
        });
      }
    }
    if (!src || src.qty + 1e-9 < item.qty) {
      throw new Error(`INSUFFICIENT_STOCK:${product.name}`);
    }

    const totalCost = Math.round(item.qty * product.costPrice);
    await tx.warehouseStock.update({
      where: { warehouseId_productId: { warehouseId: fromWh.id, productId: product.id } },
      data: { qty: { decrement: item.qty } },
    });
    await tx.warehouseStock.upsert({
      where: { warehouseId_productId: { warehouseId: toWh.id, productId: product.id } },
      create: { companyId: opts.companyId, warehouseId: toWh.id, productId: product.id, qty: item.qty },
      update: { qty: { increment: item.qty } },
    });

    // نقل طبقة FIFO إلى المستودع الوجهة
    await tx.stockLot.create({
      data: {
        companyId: opts.companyId,
        warehouseId: toWh.id,
        productId: product.id,
        lotNumber: transferNo,
        qty: item.qty,
        remainingQty: item.qty,
        unitCost: product.costPrice,
      },
    });

    await tx.stockMovement.createMany({
      data: [
        {
          companyId: opts.companyId,
          warehouseId: fromWh.id,
          productId: product.id,
          type: "TRANSFER_OUT",
          qty: -item.qty,
          unitCost: product.costPrice,
          totalCost,
          refType: "TRANSFER",
          refId: transferNo,
          note: opts.note ?? `تحويل إلى ${toWh.name}`,
          createdBy: opts.createdBy ?? null,
        },
        {
          companyId: opts.companyId,
          warehouseId: toWh.id,
          productId: product.id,
          type: "TRANSFER_IN",
          qty: item.qty,
          unitCost: product.costPrice,
          totalCost,
          refType: "TRANSFER",
          refId: transferNo,
          note: opts.note ?? `تحويل من ${fromWh.name}`,
          createdBy: opts.createdBy ?? null,
        },
      ],
    });
    recordedItems.push({ productId: product.id, qty: item.qty, unitCost: product.costPrice });
  }

  return tx.stockTransfer.create({
    data: {
      companyId: opts.companyId,
      transferNo,
      fromWarehouseId: fromWh.id,
      toWarehouseId: toWh.id,
      status: "COMPLETED",
      itemsJson: JSON.stringify(recordedItems),
      note: opts.note ?? null,
      createdBy: opts.createdBy ?? null,
    },
  });
}

/**
 * جرد مخزني وتسوية فروقات الجرد مع ترحيل قيد محاسبي متوازن تلقائيًا (1300 المخزون ↔ 5010 فروقات الجرد).
 */
export async function postStockCount(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    warehouseId: string;
    lines: Array<{ productId: string; countedQty: number }>;
    note?: string;
    createdBy?: string | null;
  },
) {
  const wh = await tx.warehouse.findFirst({ where: { id: opts.warehouseId, companyId: opts.companyId } });
  if (!wh) throw new Error("WAREHOUSE_NOT_FOUND");

  const countNo = `CNT-${Date.now().toString(36).toUpperCase()}`;
  const resultLines: Array<{
    productId: string;
    name: string;
    systemQty: number;
    countedQty: number;
    diffQty: number;
    unitCost: number;
    diffValue: number;
  }> = [];

  let totalDiffValue = 0;

  for (const line of opts.lines) {
    const product = await tx.product.findFirst({ where: { id: line.productId, companyId: opts.companyId } });
    if (!product) throw new Error(`PRODUCT_NOT_FOUND:${line.productId}`);

    const whStock = await tx.warehouseStock.findUnique({
      where: { warehouseId_productId: { warehouseId: wh.id, productId: product.id } },
    });
    const systemQty = whStock ? whStock.qty : 0;
    const diffQty = line.countedQty - systemQty;
    const diffValue = Math.round(diffQty * product.costPrice);
    totalDiffValue += diffValue;

    if (diffQty > 0) {
      await receiveStock(tx, {
        companyId: opts.companyId,
        warehouseId: wh.id,
        productId: product.id,
        qty: diffQty,
        unitCost: product.costPrice,
        type: "ADJUSTMENT",
        refType: "STOCK_COUNT",
        refId: countNo,
        note: opts.note ?? `زيادة جرد ${countNo}`,
        createdBy: opts.createdBy,
      });
    } else if (diffQty < 0) {
      await consumeStock(tx, {
        companyId: opts.companyId,
        warehouseId: wh.id,
        productId: product.id,
        qty: Math.abs(diffQty),
        type: "ADJUSTMENT",
        refType: "STOCK_COUNT",
        refId: countNo,
        note: opts.note ?? `عجز جرد ${countNo}`,
        createdBy: opts.createdBy,
      });
    }

    resultLines.push({
      productId: product.id,
      name: product.name,
      systemQty,
      countedQty: line.countedQty,
      diffQty,
      unitCost: product.costPrice,
      diffValue,
    });
  }

  let journalEntryId: string | null = null;
  if (totalDiffValue !== 0) {
    const absVal = Math.abs(totalDiffValue);
    const je = await postJournal(tx, {
      companyId: opts.companyId,
      date: new Date(),
      memo: `تسوية جرد مخزني ${countNo}`,
      refType: "INVENTORY",
      refId: countNo,
      createdBy: opts.createdBy ?? undefined,
      lines:
        totalDiffValue > 0
          ? [
              { account: "1300", debit: absVal, credit: 0 },
              { account: "5010", debit: 0, credit: absVal },
            ]
          : [
              { account: "5010", debit: absVal, credit: 0 },
              { account: "1300", debit: 0, credit: absVal },
            ],
    });
    journalEntryId = (je as { id?: string })?.id ?? null;
  }

  return tx.stockCount.create({
    data: {
      companyId: opts.companyId,
      warehouseId: wh.id,
      countNo,
      status: "POSTED",
      linesJson: JSON.stringify(resultLines),
      totalDiffValue,
      journalEntryId,
      note: opts.note ?? null,
      createdBy: opts.createdBy ?? null,
    },
  });
}
