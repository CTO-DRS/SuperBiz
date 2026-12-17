import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { postJournal, ACCOUNTS } from "@/lib/journal";
import { buildZatcaQrBase64, invoiceUuid, qrDataUrl } from "@/lib/zatca";
import { buildZatcaUblXml, hashInvoiceXml, type ZatcaDocKind } from "@/lib/zatca-phase2";
import { invoiceCancelSchema, invoiceCreateSchema, parseJsonWith } from "@/lib/schemas";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { assertPeriodOpen } from "@/lib/erp/accounting";
import { consumeStock, receiveStock } from "@/lib/erp/inventory";
import { ZATCA_GENESIS_PIH } from "@/lib/erp/bootstrap";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "sales:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const id = req.nextUrl.searchParams.get("id");
  if (id) {
    const invoice = await db.invoice.findFirst({
      where: { id, companyId },
      include: { items: true, party: { select: { name: true, phone: true, taxNumber: true } } },
    });
    if (!invoice) return NextResponse.json({ error: "الفاتورة غير موجودة" }, { status: 404 });
    return NextResponse.json({
      invoice,
      zatcaQrImage: invoice.zatcaQr ? await qrDataUrl(invoice.zatcaQr) : null,
    });
  }

  const status = req.nextUrl.searchParams.get("status");
  const type = req.nextUrl.searchParams.get("type");
  const invoices = await db.invoice.findMany({
    where: {
      companyId,
      ...(status && status !== "ALL" ? { status } : {}),
      ...(type && type !== "ALL" ? { type } : {}),
    },
    orderBy: { date: "desc" },
    take: 150,
    include: { party: { select: { name: true } } },
  });
  return NextResponse.json({ invoices });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const raw = await req.json().catch(() => null);
  const parsed = parseJsonWith(invoiceCreateSchema, raw);
  if (!parsed.ok) return parsed.res;
  const body = parsed.data;

  const docType = body.type ?? "SALE";
  const isPurchaseSide = docType === "PURCHASE" || docType === "PURCHASE_RETURN";
  const requiredPerm = isPurchaseSide ? "purchasing:write" : "sales:write";

  const auth = await authorize(req, requiredPerm, {
    branchId: body.branchId,
    warehouseId: body.warehouseId,
  });
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  return withIdempotency(req, ctx.companyId, "POST:/api/invoices", async () => {
    await ensureSeed(ctx.companyId);

    // التحقق من صلاحية الخصم عند وجود خصم يدوي
    const totalDiscount = body.items.reduce((s, it) => s + Math.max(0, Math.round(it.discount ?? 0)), 0);
    if (totalDiscount > 0 && !ctx.permissions.has("sales:discount") && !isPurchaseSide) {
      return NextResponse.json(
        { error: "لا تملك صلاحية منح خصم على الفواتير (sales:discount)", code: "FORBIDDEN" },
        { status: 403 },
      );
    }

    const clean = body.items.map((it) => ({
      productId: it.productId ? String(it.productId) : null,
      desc: String(it.desc ?? "").trim() || "بند",
      qty: it.qty,
      unitPrice: Math.max(0, Math.round(it.unitPrice ?? 0)),
      discount: Math.max(0, Math.round(it.discount ?? 0)),
      taxCategory: (it.taxCategory ?? "S") as "S" | "Z" | "E" | "O",
      lotNumber: it.lotNumber ?? null,
    }));

    const credit = Boolean(body.credit);
    const taxRate = body.taxRate ?? 15;
    const partyId = body.partyId ?? null;
    const landedCost = Math.max(0, Math.round(body.landedCost ?? 0));

    if (credit && !partyId) {
      return NextResponse.json(
        { error: isPurchaseSide ? "الشراء الآجل يتطلب اختيار المورد" : "البيع الآجل يتطلب اختيار العميل (ذمم مدينة)" },
        { status: 400 },
      );
    }

    // فحص المنتجات داخل الشركة فقط (عزل تام)
    const productIds = clean.map((i) => i.productId).filter((x): x is string => Boolean(x));
    const products = productIds.length
      ? await db.product.findMany({ where: { id: { in: productIds }, companyId: ctx.companyId } })
      : [];
    const productMap = new Map(products.map((p) => [p.id, p]));

    for (const it of clean) {
      if (!it.productId) continue;
      const p = productMap.get(it.productId);
      if (!p) return NextResponse.json({ error: "منتج غير موجود في هذه الشركة" }, { status: 400 });
      if (p.archived) return NextResponse.json({ error: `المنتج مؤرشف: ${p.name}` }, { status: 400 });
      if ((docType === "SALE" || docType === "PURCHASE_RETURN") && p.stockQty + 1e-9 < it.qty) {
        return NextResponse.json(
          { error: `المخزون لا يكفي: ${p.name} (المتاح ${p.stockQty})` },
          { status: 400 },
        );
      }
      if (!isPurchaseSide) {
        // البيع والمرتجع: السعر من قاعدة البيانات (أو السعر الممرر للبنود الحرة فقط)
        it.unitPrice = p.salePrice;
      } else if (it.unitPrice === 0) {
        it.unitPrice = p.costPrice;
      }
      if (!it.desc || it.desc === "بند") it.desc = p.name;
    }

    // دقة القروش: تقريب كل سطر إلى عدد صحيح لمنع أخطاء الفاصلة العائمة
    const lineTotals = clean.map((it) => Math.max(0, Math.round(it.unitPrice * it.qty) - it.discount));
    const subtotal = lineTotals.reduce((s, v) => s + v, 0);
    const taxAmount = Math.round((subtotal * taxRate) / 100);
    const total = subtotal + taxAmount;

    // فحص حد الائتمان للعميل عند البيع الآجل
    let partyRecord = null as Awaited<ReturnType<typeof db.party.findFirst>>;
    if (partyId) {
      partyRecord = await db.party.findFirst({ where: { id: partyId, companyId: ctx.companyId } });
      if (!partyRecord) {
        return NextResponse.json({ error: "الطرف غير موجود في هذه الشركة" }, { status: 404 });
      }
      if (credit && docType === "SALE" && partyRecord.creditLimit > 0) {
        const openSales = await db.invoice.findMany({
          where: { companyId: ctx.companyId, partyId, type: "SALE", status: { in: ["UNPAID", "PARTIAL"] } },
          select: { total: true, paid: true },
        });
        const currentAR = openSales.reduce((s, i) => s + Math.max(0, i.total - i.paid), 0);
        if (currentAR + total > partyRecord.creditLimit) {
          return NextResponse.json(
            { error: "تجاوز حد الائتمان المسموح للعميل", code: "CREDIT_LIMIT_EXCEEDED" },
            { status: 400 },
          );
        }
      }
    }

    // معالجة الدفع المتعدد (Multi-payment splits)
    const splits = body.paymentSplits ?? [];
    const splitsTotal = splits.reduce((s, sp) => s + sp.amount, 0);
    if (splits.length > 0 && splitsTotal > total) {
      return NextResponse.json({ error: "مجموع دفعات السداد يتجاوز إجمالي الفاتورة" }, { status: 400 });
    }

    const paid = splits.length > 0 ? splitsTotal : credit ? 0 : total;
    const status = paid >= total ? "PAID" : paid > 0 ? "PARTIAL" : "UNPAID";
    const date = body.date ? new Date(body.date) : new Date();

    try {
      const created = await db.$transaction(async (tx) => {
        const periodId = await assertPeriodOpen(tx, ctx.companyId, date);

        // حساب الرقم التسلسلي + ICV + PIH داخل المعاملة الذرية
        const prefixMap: Record<string, string> = {
          SALE: "INV",
          RETURN: "RET",
          CREDIT_NOTE: "CN",
          DEBIT_NOTE: "DN",
          PURCHASE: "PINV",
          PURCHASE_RETURN: "PRET",
        };
        const prefix = prefixMap[docType] ?? "INV";
        const seq = (await tx.invoice.count({ where: { companyId: ctx.companyId } })) + 1;
        const baseNum = `${prefix}-${1000 + seq}`;
        const clash = await tx.invoice.findUnique({ where: { number: baseNum } });
        const finalNumber = clash ? `${baseNum}-${Date.now().toString(36).slice(-4).toUpperCase()}` : baseNum;

        // تحديث المخزون وحساب COGS الحقيقي (FIFO أو المتوسط المرجح)
        let costTotal = 0;
        let resolvedWarehouseId: string | null = body.warehouseId ?? ctx.warehouseId ?? null;

        for (let idx = 0; idx < clean.length; idx++) {
          const it = clean[idx]!;
          if (!it.productId) continue;

          if (docType === "SALE") {
            const consumed = await consumeStock(tx, {
              companyId: ctx.companyId,
              warehouseId: resolvedWarehouseId,
              productId: it.productId,
              qty: it.qty,
              type: "OUT",
              refType: "INVOICE",
              refId: finalNumber,
              createdBy: ctx.actor,
            });
            costTotal += consumed.totalCost;
            resolvedWarehouseId = consumed.warehouseId;
          } else if (docType === "RETURN" || docType === "CREDIT_NOTE") {
            const prod = productMap.get(it.productId)!;
            const rec = await receiveStock(tx, {
              companyId: ctx.companyId,
              warehouseId: resolvedWarehouseId,
              productId: it.productId,
              qty: it.qty,
              unitCost: prod.costPrice,
              type: "RETURN_IN",
              refType: "INVOICE",
              refId: finalNumber,
              lotNumber: it.lotNumber,
              createdBy: ctx.actor,
            });
            costTotal += rec.totalCost;
            resolvedWarehouseId = rec.warehouseId;
          } else if (docType === "PURCHASE") {
            // توزيع التكاليف الإضافية (Landed Cost) تناسبيًا على قيمة بنود الشراء
            const lineVal = lineTotals[idx]!;
            const allocatedLanded = subtotal > 0 ? Math.round((landedCost * lineVal) / subtotal) : 0;
            const effUnitCost = Math.round((lineVal + allocatedLanded) / it.qty);
            const rec = await receiveStock(tx, {
              companyId: ctx.companyId,
              warehouseId: resolvedWarehouseId,
              productId: it.productId,
              qty: it.qty,
              unitCost: effUnitCost,
              type: "IN",
              refType: "PURCHASE",
              refId: finalNumber,
              lotNumber: it.lotNumber,
              createdBy: ctx.actor,
            });
            costTotal += rec.totalCost;
            resolvedWarehouseId = rec.warehouseId;
          } else if (docType === "PURCHASE_RETURN") {
            const consumed = await consumeStock(tx, {
              companyId: ctx.companyId,
              warehouseId: resolvedWarehouseId,
              productId: it.productId,
              qty: it.qty,
              type: "RETURN_OUT",
              refType: "PURCHASE_RETURN",
              refId: finalNumber,
              createdBy: ctx.actor,
            });
            costTotal += consumed.totalCost;
            resolvedWarehouseId = consumed.warehouseId;
          }
        }

        // توليد ZATCA Phase 1 QR + UBL 2.1 XML + Hash + PIH لفواتير المبيعات والإشعارات
        const zCfg = await tx.zatcaConfig.findUnique({ where: { companyId: ctx.companyId } });
        const icv = (zCfg?.lastIcv ?? seq - 1) + 1;
        const prevPih = zCfg?.lastPih ?? ZATCA_GENESIS_PIH;
        const uuid = invoiceUuid();
        const sellerName = zCfg?.sellerName ?? "متجر سوبر بيز";
        const sellerVat = zCfg?.vatNumber ?? "310123456700003";

        const zatcaQr = !isPurchaseSide
          ? buildZatcaQrBase64({
              seller: { name: sellerName, vat: sellerVat },
              date,
              totalQirsh: total,
              vatQirsh: taxAmount,
            })
          : null;

        const ublKind: ZatcaDocKind =
          docType === "RETURN" || docType === "CREDIT_NOTE"
            ? "CREDIT_NOTE"
            : docType === "DEBIT_NOTE"
              ? "DEBIT_NOTE"
              : "INVOICE";
        const subtype = body.invoiceSubtype ?? (partyRecord?.taxNumber ? "0100000" : "0200000");

        let originalInvoiceNumber: string | null = null;
        if (body.originalInvoiceId) {
          const orig = await tx.invoice.findFirst({
            where: { id: body.originalInvoiceId, companyId: ctx.companyId },
            select: { number: true },
          });
          originalInvoiceNumber = orig?.number ?? null;
        }

        const ublXml = !isPurchaseSide
          ? buildZatcaUblXml({
              kind: ublKind,
              number: finalNumber,
              uuid,
              issueDate: date,
              subtype,
              paymentMeansCode: body.paymentMeansCode ?? (credit ? "42" : "10"),
              seller: {
                name: sellerName,
                vatNumber: sellerVat,
                crNumber: zCfg?.crNumber,
                street: zCfg?.street,
                buildingNo: zCfg?.buildingNo,
                district: zCfg?.district,
                city: zCfg?.city,
                postalCode: zCfg?.postalCode,
                countryCode: zCfg?.countryCode ?? "SA",
              },
              buyer: partyRecord
                ? {
                    name: partyRecord.name,
                    vatNumber: partyRecord.taxNumber,
                    crNumber: partyRecord.crNumber,
                    street: partyRecord.street,
                    city: partyRecord.city,
                    countryCode: partyRecord.countryCode,
                  }
                : null,
              originalInvoiceNumber,
              reason: body.note ?? (ublKind !== "INVOICE" ? "تسوية فاتورة" : null),
              icv,
              pih: prevPih,
              lines: clean.map((it, i) => {
                const ext = lineTotals[i]!;
                return {
                  id: i + 1,
                  name: it.desc,
                  qty: it.qty,
                  unitPriceQirsh: it.unitPrice,
                  discountQirsh: it.discount,
                  lineExtensionQirsh: ext,
                  taxCategory: it.taxCategory,
                  taxRate: it.taxCategory === "S" ? taxRate : 0,
                  taxAmountQirsh: it.taxCategory === "S" ? Math.round((ext * taxRate) / 100) : 0,
                };
              }),
              subtotalQirsh: subtotal,
              discountQirsh: totalDiscount,
              taxAmountQirsh: taxAmount,
              totalQirsh: total,
              prepaidQirsh: paid,
            })
          : null;

        const invoiceHash = ublXml ? hashInvoiceXml(ublXml) : null;
        if (zCfg && invoiceHash) {
          await tx.zatcaConfig.update({
            where: { companyId: ctx.companyId },
            data: { lastIcv: icv, lastPih: invoiceHash },
          });
        }

        const invoice = await tx.invoice.create({
          data: {
            companyId: ctx.companyId,
            branchId: body.branchId ?? ctx.branchId ?? null,
            warehouseId: resolvedWarehouseId,
            shiftId: body.shiftId ?? null,
            number: finalNumber,
            partyId,
            type: docType,
            originalInvoiceId: body.originalInvoiceId ?? null,
            credit,
            date,
            subtotal,
            discount: totalDiscount,
            landedCost,
            taxRate,
            taxAmount,
            total,
            paid,
            costTotal,
            status,
            currency: "SAR",
            paymentMeansCode: body.paymentMeansCode ?? (credit ? "42" : "10"),
            paymentSplitsJson: splits.length > 0 ? JSON.stringify(splits) : null,
            uuid,
            icv,
            pih: !isPurchaseSide ? prevPih : null,
            invoiceHash,
            invoiceTypeCode: ublKind === "CREDIT_NOTE" ? "381" : ublKind === "DEBIT_NOTE" ? "383" : "388",
            invoiceSubtype: subtype,
            zatcaQr,
            ublXml,
            zatcaStatus: !isPurchaseSide ? "LOCAL" : "LOCAL",
            note: body.note ?? null,
            createdBy: ctx.actor,
            items: {
              create: clean.map((it, i) => ({
                productId: it.productId,
                desc: it.desc,
                qty: it.qty,
                unitPrice: it.unitPrice,
                discount: it.discount,
                taxCategory: it.taxCategory,
                taxRate: it.taxCategory === "S" ? taxRate : 0,
                lineTotal: lineTotals[i]!,
                lotNumber: it.lotNumber,
              })),
            },
          },
        });

        // تحديث إحصائيات الوردية إن كانت الفاتورة من نقطة البيع
        if (body.shiftId && docType === "SALE") {
          const cashSplit =
            splits.length > 0
              ? splits.filter((s) => s.method === "CASH").reduce((sum, s) => sum + s.amount, 0)
              : body.paymentMeansCode === "48" || body.paymentMeansCode === "30"
                ? 0
                : paid;
          await tx.posShift.updateMany({
            where: { id: body.shiftId, companyId: ctx.companyId, status: "OPEN" },
            data: {
              salesCount: { increment: 1 },
              salesTotal: { increment: total },
              expectedCash: { increment: cashSplit },
            },
          });
        }

        // القيد المزدوج الآلي — متوازن حتميًا لكل أنواع الفواتير
        const cashDebitLines =
          splits.length > 0
            ? splits.map((sp) => ({
                account: sp.method === "CASH" ? ACCOUNTS.CASH : ACCOUNTS.BANK,
                debit: sp.amount,
                credit: 0,
              }))
            : [{ account: body.paymentMeansCode === "48" || body.paymentMeansCode === "30" ? ACCOUNTS.BANK : ACCOUNTS.CASH, debit: paid, credit: 0 }];

        if (docType === "SALE" || docType === "DEBIT_NOTE") {
          await postJournal(tx, {
            companyId: ctx.companyId,
            branchId: body.branchId ?? ctx.branchId ?? null,
            periodId,
            date,
            memo: `فاتورة بيع ${finalNumber}${credit ? " (آجل)" : ""}`,
            refType: "INVOICE",
            refId: invoice.id,
            createdBy: ctx.actor,
            lines: [
              ...cashDebitLines,
              { account: ACCOUNTS.AR, debit: total - paid, credit: 0, partyId },
              { account: ACCOUNTS.SALES, debit: 0, credit: subtotal },
              { account: ACCOUNTS.VAT, debit: 0, credit: taxAmount },
              { account: ACCOUNTS.COGS, debit: costTotal, credit: 0 },
              { account: ACCOUNTS.INVENTORY, debit: 0, credit: costTotal },
            ],
          });
        } else if (docType === "RETURN" || docType === "CREDIT_NOTE") {
          await postJournal(tx, {
            companyId: ctx.companyId,
            branchId: body.branchId ?? ctx.branchId ?? null,
            periodId,
            date,
            memo: `مرتجع مبيعات / إشعار دائن ${finalNumber}`,
            refType: "INVOICE",
            refId: invoice.id,
            createdBy: ctx.actor,
            lines: [
              { account: ACCOUNTS.SALES, debit: subtotal, credit: 0 },
              { account: ACCOUNTS.VAT, debit: taxAmount, credit: 0 },
              { account: ACCOUNTS.CASH, debit: 0, credit: paid },
              { account: ACCOUNTS.AR, debit: 0, credit: total - paid, partyId },
              { account: ACCOUNTS.INVENTORY, debit: costTotal, credit: 0 },
              { account: ACCOUNTS.COGS, debit: 0, credit: costTotal },
            ],
          });
        } else if (docType === "PURCHASE") {
          const invDebit = subtotal + landedCost;
          const totalOut = total + landedCost;
          const paidNow = credit ? 0 : totalOut;
          await postJournal(tx, {
            companyId: ctx.companyId,
            branchId: body.branchId ?? ctx.branchId ?? null,
            periodId,
            date,
            memo: `فاتورة مشتريات ${finalNumber}${credit ? " (آجل)" : ""}`,
            refType: "PURCHASE",
            refId: invoice.id,
            createdBy: ctx.actor,
            lines: [
              { account: ACCOUNTS.INVENTORY, debit: invDebit, credit: 0 },
              { account: ACCOUNTS.INPUT_VAT, debit: taxAmount, credit: 0 },
              { account: ACCOUNTS.CASH, debit: 0, credit: paidNow },
              { account: ACCOUNTS.AP, debit: 0, credit: totalOut - paidNow, partyId },
            ],
          });
        } else if (docType === "PURCHASE_RETURN") {
          await postJournal(tx, {
            companyId: ctx.companyId,
            branchId: body.branchId ?? ctx.branchId ?? null,
            periodId,
            date,
            memo: `مرتجع مشتريات ${finalNumber}`,
            refType: "PURCHASE_RETURN",
            refId: invoice.id,
            createdBy: ctx.actor,
            lines: [
              { account: ACCOUNTS.CASH, debit: paid, credit: 0 },
              { account: ACCOUNTS.AP, debit: total - paid, credit: 0, partyId },
              { account: ACCOUNTS.INVENTORY, debit: 0, credit: subtotal },
              { account: ACCOUNTS.INPUT_VAT, debit: 0, credit: taxAmount },
            ],
          });
        }

        await recordAudit(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: `CREATE_${docType}`,
          entityType: "Invoice",
          entityId: invoice.id,
          after: { number: finalNumber, total, taxAmount, costTotal, status },
          ip: ctx.ip,
        });

        return invoice;
      });

      return NextResponse.json(
        {
          invoice: created,
          zatcaQrImage: created.zatcaQr ? await qrDataUrl(created.zatcaQr) : null,
          message: `تم إصدار المستند ${created.number}`,
        },
        { status: 201 },
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ غير معروف";
      const code = msg.startsWith("FISCAL_PERIOD_CLOSED")
        ? 409
        : msg.startsWith("INSUFFICIENT_STOCK")
          ? 400
          : 500;
      return NextResponse.json({ error: `فشل الحفظ: ${msg}` }, { status: code });
    }
  });
}

/** إلغاء آمن — قيد تعويضي + إرجاع المخزون (منع الحذف المباشر) */
export async function PATCH(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "sales:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const parsed = parseJsonWith(invoiceCancelSchema, raw);
  if (!parsed.ok) return parsed.res;

  const invoice = await db.invoice.findFirst({
    where: { id: parsed.data.id, companyId: ctx.companyId },
    include: { items: true },
  });
  if (!invoice) return NextResponse.json({ error: "الفاتورة غير موجودة" }, { status: 404 });
  if (invoice.status === "VOID") return NextResponse.json({ error: "الفاتورة ملغاة مسبقًا" }, { status: 409 });

  try {
    await db.$transaction(async (tx) => {
      const now = new Date();
      const periodId = await assertPeriodOpen(tx, ctx.companyId, now);

      await tx.invoice.update({
        where: { id: invoice.id },
        data: { status: "VOID" },
      });

      for (const it of invoice.items) {
        if (!it.productId) continue;
        if (invoice.type === "SALE" || invoice.type === "PURCHASE_RETURN") {
          const prod = await tx.product.findUnique({ where: { id: it.productId } });
          await receiveStock(tx, {
            companyId: ctx.companyId,
            warehouseId: invoice.warehouseId,
            productId: it.productId,
            qty: it.qty,
            unitCost: prod?.costPrice ?? 0,
            type: "RETURN_IN",
            refType: "VOID",
            refId: invoice.id,
            note: `إلغاء ${invoice.number}`,
            createdBy: ctx.actor,
          });
        } else {
          await consumeStock(tx, {
            companyId: ctx.companyId,
            warehouseId: invoice.warehouseId,
            productId: it.productId,
            qty: it.qty,
            type: "RETURN_OUT",
            refType: "VOID",
            refId: invoice.id,
            note: `إلغاء ${invoice.number}`,
            createdBy: ctx.actor,
          });
        }
      }

      const arPart = invoice.total - invoice.paid;
      if (invoice.type === "RETURN" || invoice.type === "CREDIT_NOTE") {
        await postJournal(tx, {
          companyId: ctx.companyId,
          periodId,
          date: now,
          memo: `إلغاء مرتجع ${invoice.number}`,
          refType: "VOID",
          refId: invoice.id,
          createdBy: ctx.actor,
          lines: [
            { account: ACCOUNTS.CASH, debit: invoice.paid, credit: 0 },
            { account: ACCOUNTS.AR, debit: arPart, credit: 0 },
            { account: ACCOUNTS.SALES, debit: 0, credit: invoice.subtotal },
            { account: ACCOUNTS.VAT, debit: 0, credit: invoice.taxAmount },
            { account: ACCOUNTS.INVENTORY, debit: 0, credit: invoice.costTotal },
            { account: ACCOUNTS.COGS, debit: invoice.costTotal, credit: 0 },
          ],
        });
      } else if (invoice.type === "PURCHASE") {
        const invVal = invoice.subtotal + invoice.landedCost;
        const totOut = invoice.total + invoice.landedCost;
        await postJournal(tx, {
          companyId: ctx.companyId,
          periodId,
          date: now,
          memo: `إلغاء فاتورة مشتريات ${invoice.number}`,
          refType: "VOID",
          refId: invoice.id,
          createdBy: ctx.actor,
          lines: [
            { account: ACCOUNTS.CASH, debit: invoice.paid, credit: 0 },
            { account: ACCOUNTS.AP, debit: totOut - invoice.paid, credit: 0 },
            { account: ACCOUNTS.INVENTORY, debit: 0, credit: invVal },
            { account: ACCOUNTS.INPUT_VAT, debit: 0, credit: invoice.taxAmount },
          ],
        });
      } else {
        await postJournal(tx, {
          companyId: ctx.companyId,
          periodId,
          date: now,
          memo: `إلغاء فاتورة ${invoice.number}`,
          refType: "VOID",
          refId: invoice.id,
          createdBy: ctx.actor,
          lines: [
            { account: ACCOUNTS.CASH, debit: 0, credit: invoice.paid },
            { account: ACCOUNTS.AR, debit: 0, credit: arPart },
            { account: ACCOUNTS.SALES, debit: invoice.subtotal, credit: 0 },
            { account: ACCOUNTS.VAT, debit: invoice.taxAmount, credit: 0 },
            { account: ACCOUNTS.INVENTORY, debit: invoice.costTotal, credit: 0 },
            { account: ACCOUNTS.COGS, debit: 0, credit: invoice.costTotal },
          ],
        });
      }

      await recordAudit(tx, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        actor: ctx.actor,
        actorRole: ctx.role,
        action: "VOID_INVOICE",
        entityType: "Invoice",
        entityId: invoice.id,
        after: { number: invoice.number, status: "VOID" },
        ip: ctx.ip,
      });
    });

    return NextResponse.json({ ok: true, message: `أُلغيت الفاتورة ${invoice.number} وعُكس أثرها بالكامل` });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "خطأ غير معروف";
    const status = msg.startsWith("FISCAL_PERIOD_CLOSED") ? 409 : 500;
    return NextResponse.json({ error: `فشل الإلغاء: ${msg}` }, { status });
  }
}
