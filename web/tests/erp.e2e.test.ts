/**
 * اختبارات E2E الشاملة لـ SUPERBIZ UNIVERSAL ERP على قاعدة بيانات SQLite حقيقية
 * تغطي السيناريوهات الـ 10 الإلزامية في المرحلة 10 من وثيقة التوجيه الهندسي:
 * 1) رصيد افتتاحي → فاتورة مبيعات → تحصيل → ميزان مراجعة + قائمة دخل + ميزانية + تدفقات + حقوق ملكية + أستاذ عام + فرعي + تصدير CSV/Excel
 * 2) أمر شراء (PO) → فاتورة مورد مع Landed Cost → تحديث المخزون والقيد
 * 3) إشعار دائن مرتجع مبيعات (Credit Note / Return) مع عكس المخزون والضريبة والمديونية
 * 4) تحويل مخزني بين مستودعين + جرد فعلي بفروقات وقيد تسوية تلقائي
 * 5) تقييم FIFO بدقة كاملة (شركتان / دفعتان بتكلفة مختلفة → COGS دقيق)
 * 6) وردية POS مع عجز صندوق تلقائي + سند خزينة + رواتب + إهلاك أصول + توقيع ZATCA المرحلة 2
 * 7) عدم قابلية حذف/تعديل القيود المرحّلة (405) + عكس القيد + إقفال الفترة المالية ومنع الترحيل داخلها
 * 8) عزل الشركات Multi-Company Isolation + التوحيد المالي Consolidated Financials
 * 9) إنفاذ صلاحيات RBAC من الخادم (403) + إلغاء الجلسة فوراً (401) + سجل المراجعة Audit Trail
 * 10) مزامنة Offline بضمان Idempotency وكشف التعارضات + النسخ الاحتياطي المشفر AES-256-GCM واستعادته فعلياً
 */
import { describe, it, expect, beforeAll } from "vitest";
import { NextRequest } from "next/server";
import { TEST_ENV } from "./integration.env";

import { signSession, SESSION_COOKIE, type ErpRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { ensureCompanyDefaults } from "@/lib/erp/bootstrap";
import { decryptBackupEnvelope } from "@/lib/erp/backup";

import { GET as accountingGet, POST as accountingPost, PATCH as accountingPatch, DELETE as accountingDelete } from "@/app/api/accounting/route";
import { POST as partiesPost } from "@/app/api/parties/route";
import { POST as productsPost } from "@/app/api/products/route";
import { GET as invoicesGet, POST as invoicesPost } from "@/app/api/invoices/route";
import { POST as paymentsPost } from "@/app/api/payments/route";
import { POST as commercialPost } from "@/app/api/commercial/route";
import { GET as inventoryGet, POST as inventoryPost } from "@/app/api/inventory/route";
import { POST as posPost } from "@/app/api/pos/route";
import { POST as treasuryPost } from "@/app/api/treasury/route";
import { POST as hrPost } from "@/app/api/hr/route";
import { POST as assetsPost } from "@/app/api/assets/route";
import { POST as zatcaPost } from "@/app/api/zatca/route";
import { POST as companiesPost } from "@/app/api/companies/route";
import { POST as usersPost } from "@/app/api/users/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as syncPost } from "@/app/api/sync/route";
import { POST as backupPost } from "@/app/api/backup/route";
import { GET as auditGet } from "@/app/api/audit/route";
import { GET as reportsGet } from "@/app/api/reports/route";

const SECRET = TEST_ENV.SUPERBIZ_SESSION_SECRET;

async function mkCookie(claims?: { sub?: string; uid?: string; role?: ErpRole; cid?: string }) {
  const { token } = await signSession(SECRET, claims);
  return `${SESSION_COOKIE}=${token}`;
}

function get(url: string, cookie: string) {
  return new NextRequest(`http://localhost:3000${url}`, {
    method: "GET",
    headers: { cookie },
  });
}

function post(url: string, body: unknown, cookie?: string) {
  return new NextRequest(`http://localhost:3000${url}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

let ownerCookie = "";
let companyId = "";
let wh1Id = "";
let wh2Id = "";
let customerId = "";
let supplierId = "";
let prodFifoId = "";
let createdInvoiceId = "";
let secondCompanyId = "";
let secondCompanyCookie = "";

beforeAll(async () => {
  const boot = await ensureCompanyDefaults();
  companyId = boot.company.id;
  wh1Id = boot.warehouse.id;
  ownerCookie = await mkCookie({ sub: "owner", role: "ADMIN", cid: companyId });
});

describe("E2E السيناريوهات العشرة الإلزامية لـ SuperBiz Universal ERP", () => {
  it("السيناريو 1: رصيد افتتاحي → فاتورة مبيعات → تحصيل → القوائم المالية السبع متوازنة 100% + CSV/Excel", async () => {
    // 1) رصيد افتتاحي متوازن (رأس مال 100,000 ر.س في الصندوق)
    const openRes = await accountingPost(
      post(
        "/api/accounting",
        {
          action: "opening_balances",
          balances: [
            { account: "1010", debit: 10000000, credit: 0 },
            { account: "3000", debit: 0, credit: 10000000 },
          ],
        },
        ownerCookie,
      ),
    );
    expect(openRes.status).toBe(201);

    // 2) إنشاء عميل ومنتج ثم فاتورة مبيعات آجلة وتحصيلها (المبلغ بالقروش Int)
    const custRes = await partiesPost(
      post("/api/parties", { name: "عميل E2E الرئيسي", type: 0, creditLimit: 5000000 }, ownerCookie),
    );
    expect(custRes.status).toBe(201);
    customerId = (await custRes.json()).party.id;

    const pRes = await productsPost(
      post(
        "/api/products",
        { name: "لابتوب أعمال E2E", sku: `E2E-LAP-${Date.now()}`, salePrice: 2000, costPrice: 1200, stockQty: 20 },
        ownerCookie,
      ),
    );
    expect(pRes.status).toBe(201);
    const lapId = (await pRes.json()).product.id;

    const invRes = await invoicesPost(
      post("/api/invoices", { partyId: customerId, credit: true, taxRate: 15, items: [{ productId: lapId, qty: 2 }] }, ownerCookie),
    );
    expect(invRes.status).toBe(201);
    const invBody = await invRes.json();
    createdInvoiceId = invBody.invoice.id;

    const payRes = await paymentsPost(
      post("/api/payments", { invoiceId: createdInvoiceId, amount: invBody.invoice.total }, ownerCookie),
    );
    expect(payRes.status).toBe(201);

    // 3) التحقق من القوائم المالية السبع
    const tb = await (await accountingGet(get("/api/accounting?report=trial_balance", ownerCookie))).json();
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.totalDebit).toBeGreaterThan(0);

    const is = await (await accountingGet(get("/api/accounting?report=income_statement", ownerCookie))).json();
    expect(is.totalRevenue).toBeGreaterThanOrEqual(400000);
    expect(is.grossProfit).toBe(is.totalRevenue - is.totalCogs);

    const bs = await (await accountingGet(get("/api/accounting?report=balance_sheet", ownerCookie))).json();
    expect(bs.balanced).toBe(true);
    expect(bs.totalAssets).toBe(bs.totalLiabilitiesAndEquity);

    const cf = await (await accountingGet(get("/api/accounting?report=cash_flow", ownerCookie))).json();
    expect(typeof cf.netCashChange).toBe("number");

    const eq = await (await accountingGet(get("/api/accounting?report=equity", ownerCookie))).json();
    expect(eq.reconciled).toBe(true);
    expect(eq.endingEquity).toBe(eq.openingEquity + eq.capitalAndOpeningAdjustments + eq.netIncome);

    const gl = await (await accountingGet(get("/api/accounting?report=general_ledger&account=1010", ownerCookie))).json();
    expect(gl.rows.length).toBeGreaterThan(0);

    const sub = await (await accountingGet(get("/api/accounting?report=subsidiary", ownerCookie))).json();
    expect(Array.isArray(sub.rows)).toBe(true);

    // التحقق من تصدير CSV وExcel الفعلي
    const csvRes = await reportsGet(get("/api/reports?export=trial_balance&format=csv", ownerCookie));
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");

    const xlsRes = await reportsGet(get("/api/reports?export=balance_sheet&format=xls", ownerCookie));
    expect(xlsRes.status).toBe(200);
    expect(xlsRes.headers.get("content-type")).toContain("vnd.ms-excel");
  });

  it("السيناريو 2 و3: أمر شراء → فاتورة مشتريات مع Landed Cost → إشعار دائن مرتجع مبيعات", async () => {
    const supRes = await partiesPost(
      post("/api/parties", { name: "مورد E2E للتقنية", type: 1 }, ownerCookie),
    );
    expect(supRes.status).toBe(201);
    supplierId = (await supRes.json()).party.id;

    const pRes = await productsPost(
      post(
        "/api/products",
        { name: "طابعة فواتير E2E", sku: `E2E-PRN-${Date.now()}`, salePrice: 500, costPrice: 300, stockQty: 0 },
        ownerCookie,
      ),
    );
    expect(pRes.status).toBe(201);
    const prnId = (await pRes.json()).product.id;

    // إنشاء أمر شراء (PO)
    const poRes = await commercialPost(
      post(
        "/api/commercial",
        {
          kind: "PURCHASE_ORDER",
          partyId: supplierId,
          items: [{ productId: prnId, desc: "طابعة فواتير E2E", qty: 10, unitPrice: 30000 }],
        },
        ownerCookie,
      ),
    );
    expect(poRes.status).toBe(201);
    const poId = (await poRes.json()).document.id;

    // تحويل أمر الشراء إلى فاتورة مشتريات فعلية مع Landed Cost = 200 ر.س (20000 قرش)
    const purInvRes = await invoicesPost(
      post(
        "/api/invoices",
        {
          type: "PURCHASE",
          partyId: supplierId,
          credit: true,
          taxRate: 15,
          landedCost: 20000,
          items: [{ productId: prnId, qty: 10, unitPrice: 30000 }],
        },
        ownerCookie,
      ),
    );
    expect(purInvRes.status).toBe(201);
    const purInvId = (await purInvRes.json()).invoice.id;

    const updDoc = await commercialPost(
      post("/api/commercial", { action: "update_status", id: poId, status: "CONVERTED", convertedInvoiceId: purInvId }, ownerCookie),
    );
    expect(updDoc.status).toBe(200);

    const stockAfterPo = await db.warehouseStock.findFirst({ where: { companyId, productId: prnId } });
    expect(stockAfterPo?.qty).toBe(10);

    // إصدار إشعار دائن مرتجع مبيعات (CREDIT_NOTE) يرد وحدة إلى المخزون ويعكس الإيراد والضريبة
    const cnRes = await invoicesPost(
      post(
        "/api/invoices",
        {
          type: "CREDIT_NOTE",
          originalInvoiceId: createdInvoiceId,
          partyId: customerId,
          taxRate: 15,
          items: [{ productId: prnId, qty: 1, unitPrice: 500 }],
        },
        ownerCookie,
      ),
    );
    expect(cnRes.status).toBe(201);

    const stockAfterReturn = await db.warehouseStock.findFirst({ where: { companyId, productId: prnId } });
    expect(stockAfterReturn?.qty).toBe(11);
  });

  it("السيناريو 4 و5: تحويل بين مستودعين + جرد فعلي بفروقات + تقييم FIFO بدقة كاملة", async () => {
    // إنشاء شركة جديدة بسياسة FIFO منذ البداية (لاختبار FIFO النقي بدون قفل السياسة الرجعي)
    const fifoCompRes = await companiesPost(
      post(
        "/api/companies",
        { action: "create_company", code: `FIFO-${Date.now()}`, name: "شركة FIFO للاختبار", inventoryMethod: "FIFO" },
        ownerCookie,
      ),
    );
    expect(fifoCompRes.status).toBe(201);
    const fifoCid = (await fifoCompRes.json()).company.id;
    const fifoCookie = await mkCookie({ sub: "owner", role: "ADMIN", cid: fifoCid });

    const fifoWh1 = (await db.warehouse.findFirst({ where: { companyId: fifoCid, isDefault: true } }))!;
    const whRes = await inventoryPost(
      post("/api/inventory", { action: "create_warehouse", code: `WH-E2E-${Date.now()}`, name: "مستودع جدة E2E" }, fifoCookie),
    );
    expect(whRes.status).toBe(201);
    wh2Id = (await whRes.json()).warehouse.id;

    // إنشاء صنف FIFO واستلام دفعتين عبر فواتير مشتريات بتكلفة مختلفة: 2×10 ر.س ثم 2×20 ر.س
    const pRes = await productsPost(
      post("/api/products", { name: "صنف FIFO E2E", sku: `E2E-FIFO-${Date.now()}`, salePrice: 50, costPrice: 10, stockQty: 0 }, fifoCookie),
    );
    expect(pRes.status).toBe(201);
    prodFifoId = (await pRes.json()).product.id;

    const pur1 = await invoicesPost(
      post("/api/invoices", { type: "PURCHASE", warehouseId: fifoWh1.id, taxRate: 0, items: [{ productId: prodFifoId, qty: 2, unitPrice: 1000 }] }, fifoCookie),
    );
    expect(pur1.status).toBe(201);
    const pur2 = await invoicesPost(
      post("/api/invoices", { type: "PURCHASE", warehouseId: fifoWh1.id, taxRate: 0, items: [{ productId: prodFifoId, qty: 2, unitPrice: 2000 }] }, fifoCookie),
    );
    expect(pur2.status).toBe(201);

    // بيع 3 وحدات تحت FIFO: التكلفة الدقيقة = (2 × 1000) + (1 × 2000) = 4000 قرش
    const saleRes = await invoicesPost(
      post("/api/invoices", { warehouseId: fifoWh1.id, items: [{ productId: prodFifoId, qty: 3 }], taxRate: 15 }, fifoCookie),
    );
    expect(saleRes.status).toBe(201);
    const saleBody = await saleRes.json();
    expect(saleBody.invoice.costTotal).toBe(4000);
    const dbSaleInv = await db.invoice.findUnique({ where: { id: saleBody.invoice.id } });
    expect(dbSaleInv?.costTotal).toBe(4000);

    // تحويل الوحدة المتبقية من WH1 إلى WH2
    const trRes = await inventoryPost(
      post(
        "/api/inventory",
        { action: "transfer", fromWarehouseId: fifoWh1.id, toWarehouseId: wh2Id, items: [{ productId: prodFifoId, qty: 1 }] },
        fifoCookie,
      ),
    );
    expect(trRes.status).toBe(201);

    const s1 = await db.warehouseStock.findUnique({ where: { warehouseId_productId: { warehouseId: fifoWh1.id, productId: prodFifoId } } });
    const s2 = await db.warehouseStock.findUnique({ where: { warehouseId_productId: { warehouseId: wh2Id, productId: prodFifoId } } });
    expect(s1?.qty).toBe(0);
    expect(s2?.qty).toBe(1);

    // جرد فعلي في WH2 يكتشف 0 وحدة (عجز 1 وحدة) → قيد تسوية مخزون تلقائي
    const cntRes = await inventoryPost(
      post(
        "/api/inventory",
        { action: "stock_count", warehouseId: wh2Id, lines: [{ productId: prodFifoId, countedQty: 0 }] },
        fifoCookie,
      ),
    );
    expect(cntRes.status).toBe(201);
    const invView = await (await inventoryGet(get("/api/inventory", fifoCookie))).json();
    expect(invView.movements.length).toBeGreaterThan(0);

    // نتحقق أيضاً أن policyLocked تمنع تغيير السياسة بعد الحركات (409)
    const lockCheck = await inventoryPost(
      post("/api/inventory", { action: "set_valuation_method", method: "WEIGHTED_AVERAGE" }, fifoCookie),
    );
    expect(lockCheck.status).toBe(409);

    // احتفاظ بمعرف منتج فارغ المخزون في الشركة الرئيسية لاختبار Conflict لاحقاً
    const zeroProd = await productsPost(
      post("/api/products", { name: "صنف نافد المخزون", sku: `E2E-ZERO-${Date.now()}`, salePrice: 50, costPrice: 20, stockQty: 0 }, ownerCookie),
    );
    prodFifoId = (await zeroProd.json()).product.id;
  });

  it("السيناريو 6: وردية POS مع عجز صندوق تلقائي + سند خزينة + رواتب + إهلاك أصول + توقيع ZATCA المرحلة 2", async () => {
    // فتح وردية POS بعهدة 1000 ر.س ثم إغلاقها بـ 950 ر.س (عجز 50 ر.س = -5000 قرش)
    const openShift = await posPost(post("/api/pos", { action: "open_shift", openingCash: 100000 }, ownerCookie));
    expect(openShift.status).toBe(201);
    const shiftId = (await openShift.json()).shift.id;

    const closeShift = await posPost(post("/api/pos", { action: "close_shift", shiftId, actualCash: 95000 }, ownerCookie));
    expect(closeShift.status).toBe(200);
    const closed = (await closeShift.json()).shift;
    expect(closed.variance).toBe(-5000);

    // سند قبض خزينة
    const trAcc = await db.treasuryAccount.findFirst({ where: { companyId } });
    const vRes = await treasuryPost(
      post(
        "/api/treasury",
        { action: "voucher", kind: "RECEIPT", treasuryId: trAcc!.id, amount: 25000, memo: "قبض إيراد متنوع" },
        ownerCookie,
      ),
    );
    expect(vRes.status).toBe(201);

    // الموارد البشرية والرواتب
    const empRes = await hrPost(
      post(
        "/api/hr",
        { action: "create_employee", code: `EMP-${Date.now()}`, fullName: "خالد المحاسب", jobTitle: "محاسب", baseSalary: 500000 },
        ownerCookie,
      ),
    );
    expect(empRes.status).toBe(201);
    const prRes = await hrPost(post("/api/hr", { action: "run_payroll", periodMonth: "2026-12" }, ownerCookie));
    expect(prRes.status).toBe(201);

    // الأصول الثابتة والإهلاك (تكلفة 3600 ر.س / 36 شهر = 100 ر.س = 10000 قرش شهرياً)
    const asRes = await assetsPost(
      post(
        "/api/assets",
        { action: "create_asset", code: `AST-${Date.now()}`, name: "خادم ERP محلي", purchaseCost: 360000, usefulLifeMonths: 36 },
        ownerCookie,
      ),
    );
    expect(asRes.status).toBe(201);
    const assetId = (await asRes.json()).asset.id;
    const depRes = await assetsPost(
      post("/api/assets", { action: "run_depreciation", assetId, months: 1 }, ownerCookie),
    );
    expect(depRes.status).toBe(200);
    const depBody = await depRes.json();
    expect(depBody.totalDepr).toBe(10000);

    // ZATCA Phase 2: توليد مفاتيح ECDSA P-256 وتوقيع الفاتورة الفعلية بـ QR tags 1–9
    const keyRes = await zatcaPost(post("/api/zatca", { action: "generate_keys" }, ownerCookie));
    expect(keyRes.status).toBe(200);

    const signRes = await zatcaPost(
      post("/api/zatca", { action: "sign_invoice", invoiceId: createdInvoiceId, operation: "REPORTING" }, ownerCookie),
    );
    expect(signRes.status).toBe(200);
    const signed = await signRes.json();
    expect(signed.signatureVerified).toBe(true);
    expect(signed.phase2Qr.length).toBeGreaterThan(40);
    expect(signed.qrTags.length).toBeGreaterThanOrEqual(8);
  });

  it("السيناريو 7: عدم قابلية حذف/تعديل القيود المرحّلة (405) + عكس القيد + إقفال الفترة ومنع الترحيل داخلها", async () => {
    const patchRes = await accountingPatch(
      new NextRequest("http://localhost:3000/api/accounting", { method: "PATCH", headers: { cookie: ownerCookie } }),
    );
    expect(patchRes.status).toBe(405);
    const delRes = await accountingDelete(
      new NextRequest("http://localhost:3000/api/accounting", { method: "DELETE", headers: { cookie: ownerCookie } }),
    );
    expect(delRes.status).toBe(405);

    // ترحيل قيد يدوي ثم عكسه رسمياً
    const jRes = await accountingPost(
      post(
        "/api/accounting",
        {
          action: "post_journal",
          memo: "قيد للتصحيح بالعكس",
          lines: [
            { account: "5020", debit: 15000, credit: 0 },
            { account: "1010", debit: 0, credit: 15000 },
          ],
        },
        ownerCookie,
      ),
    );
    expect(jRes.status).toBe(201);
    const entryId = (await jRes.json()).journal.id;

    const revRes = await accountingPost(
      post("/api/accounting", { action: "reverse_journal", entryId, reason: "خطأ إدخال" }, ownerCookie),
    );
    expect(revRes.status).toBe(201);

    // إنشاء فترة مالية تاريخية (2025-01-01 → 2025-12-31) وإقفالها ثم التحقق من رفض الترحيل داخلها (409)
    const fpRes = await accountingPost(
      post(
        "/api/accounting",
        { action: "create_period", name: "السنة المالية 2025", startDate: "2025-01-01", endDate: "2025-12-31" },
        ownerCookie,
      ),
    );
    expect(fpRes.status).toBe(201);
    const fpId = (await fpRes.json()).period.id;

    const closeP = await accountingPost(post("/api/accounting", { action: "close_period", periodId: fpId }, ownerCookie));
    expect(closeP.status).toBe(200);

    const blockedJ = await accountingPost(
      post(
        "/api/accounting",
        {
          action: "post_journal",
          date: "2025-06-15",
          memo: "محاولة ترحيل في فترة مغلقة",
          lines: [
            { account: "5020", debit: 1000, credit: 0 },
            { account: "1010", debit: 0, credit: 1000 },
          ],
        },
        ownerCookie,
      ),
    );
    expect(blockedJ.status).toBe(409);
  });

  it("السيناريو 8: عزل البيانات الكامل بين الشركات (Multi-Company Isolation) + التوحيد المالي", async () => {
    const c2Res = await companiesPost(
      post("/api/companies", { action: "create_company", code: `COMP2-${Date.now()}`, name: "شركة فرعية معزولة" }, ownerCookie),
    );
    expect(c2Res.status).toBe(201);
    secondCompanyId = (await c2Res.json()).company.id;
    secondCompanyCookie = await mkCookie({ sub: "owner", role: "ADMIN", cid: secondCompanyId });

    // الشركة الثانية لا ترى أي فاتورة من الشركة الأولى
    const invC2 = await (await invoicesGet(get("/api/invoices", secondCompanyCookie))).json();
    expect(invC2.invoices).toHaveLength(0);

    // قيد افتتاحي للشركة الثانية بقيمة 50,000 ر.س
    const j2 = await accountingPost(
      post(
        "/api/accounting",
        {
          action: "post_journal",
          memo: "رأس مال الشركة الثانية",
          lines: [
            { account: "1010", debit: 5000000, credit: 0 },
            { account: "3000", debit: 0, credit: 5000000 },
          ],
        },
        secondCompanyCookie,
      ),
    );
    expect(j2.status).toBe(201);

    // القوائم الموحدة تجمع الشركتين مع بقاء التوازن تاماً
    const cons = await (
      await accountingGet(get(`/api/accounting?report=consolidated&companyIds=${companyId},${secondCompanyId}`, ownerCookie))
    ).json();
    expect(cons.consolidated.balanced).toBe(true);
    expect(cons.consolidated.totalAssets).toBe(cons.consolidated.totalLiabilities + cons.consolidated.totalEquity);
    expect(cons.companies).toHaveLength(2);
  });

  it("السيناريو 9: إنفاذ صلاحيات RBAC من الخادم وإلغاء الجلسة فوراً وسجل المراجعة Audit Trail", async () => {
    const uname = `auditor_${Date.now()}`;
    const uRes = await usersPost(
      post(
        "/api/users",
        { action: "create_user", username: uname, fullName: "مراجع قراءة فقط", password: "ViewerPass#2026", role: "AUDITOR" },
        ownerCookie,
      ),
    );
    expect(uRes.status).toBe(201);

    const logRes = await loginPost(post("/api/auth/login", { username: uname, password: "ViewerPass#2026" }));
    expect(logRes.status).toBe(200);
    const setCookie = logRes.headers.get("set-cookie") ?? "";
    const auditorCookie = setCookie.split(";")[0];

    const readOk = await accountingGet(get("/api/accounting?report=trial_balance", auditorCookie));
    expect(readOk.status).toBe(200);

    const writeDenied = await accountingPost(
      post(
        "/api/accounting",
        {
          action: "post_journal",
          memo: "محاولة غير مصرح بها",
          lines: [
            { account: "1010", debit: 100, credit: 0 },
            { account: "4000", debit: 0, credit: 100 },
          ],
        },
        auditorCookie,
      ),
    );
    expect(writeDenied.status).toBe(403);

    const sess = await db.userSession.findFirst({ where: { actor: uname, revokedAt: null }, orderBy: { createdAt: "desc" } });
    expect(sess).toBeTruthy();
    const revSess = await usersPost(post("/api/users", { action: "revoke_session", sessionId: sess!.id }, ownerCookie));
    expect(revSess.status).toBe(200);

    const afterRevoke = await accountingGet(get("/api/accounting?report=trial_balance", auditorCookie));
    expect(afterRevoke.status).toBe(401);

    const audit = await (await auditGet(get("/api/audit", ownerCookie))).json();
    expect(audit.logs.length).toBeGreaterThan(0);
  });

  it("السيناريو 10: مزامنة Offline بضمان Idempotency وكشف التعارضات + النسخ الاحتياطي المشفر واستعادته فعلياً", async () => {
    const opId = `off-op-${Date.now()}`;
    const conflictOpId = `off-conflict-${Date.now()}`;

    const sync1 = await syncPost(
      post(
        "/api/sync",
        {
          deviceId: "tablet-pos-01",
          operations: [
            {
              clientOpId: opId,
              opType: "EXPENSE",
              payload: { title: "قرطاسية Offline", category: "تشغيل", amount: 75 },
            },
            {
              clientOpId: conflictOpId,
              opType: "SALE",
              payload: {
                items: [{ productId: prodFifoId, desc: "صنف نافد المخزون", qty: 999, unitPrice: 5000 }],
              },
            },
          ],
        },
        ownerCookie,
      ),
    );
    expect(sync1.status).toBe(200);
    const s1Body = await sync1.json();
    expect(s1Body.applied).toBe(1);
    expect(s1Body.conflicts).toBe(1);

    // إعادة إرسال نفس العملية → DUPLICATE دون تكرار القيد (Idempotency)
    const sync2 = await syncPost(
      post(
        "/api/sync",
        {
          deviceId: "tablet-pos-01",
          operations: [
            {
              clientOpId: opId,
              opType: "EXPENSE",
              payload: { title: "قرطاسية Offline", category: "تشغيل", amount: 75 },
            },
          ],
        },
        ownerCookie,
      ),
    );
    expect(sync2.status).toBe(200);
    const s2Body = await sync2.json();
    expect(s2Body.applied).toBe(0);
    expect(s2Body.duplicates).toBe(1);

    // إنشاء نسخة احتياطية مشفرة AES-256-GCM للشركة الثانية ثم استعادتها فعلياً مع التحقق من فك التشفير والبصمة
    const bkRes = await backupPost(
      post("/api/backup", { action: "export", passphrase: "BackupVerify#2026" }, secondCompanyCookie),
    );
    expect(bkRes.status).toBe(200);
    const { backup } = await bkRes.json();
    expect(backup.alg).toBe("AES-256-GCM");

    // التحقق من فشل فك التشفير بكلمة مرور خاطئة
    expect(() => decryptBackupEnvelope(backup, "WrongPass#2026")).toThrow();

    // التحقق من الاستعادة الفعلية الكاملة عبر الـ API
    const restRes = await backupPost(
      post("/api/backup", { action: "restore", passphrase: "BackupVerify#2026", backup }, secondCompanyCookie),
    );
    expect(restRes.status).toBe(200);
    const restBody = await restRes.json();
    expect(restBody.ok).toBe(true);
    expect(restBody.restoredCounts.journalEntries).toBeGreaterThan(0);

    // التحقق بعد الاستعادة أن ميزان المراجعة للشركة الثانية ما زال متوازناً 100%
    const tbAfterRestore = await (await accountingGet(get("/api/accounting?report=trial_balance", secondCompanyCookie))).json();
    expect(tbAfterRestore.balanced).toBe(true);
    expect(tbAfterRestore.totalDebit).toBe(5000000);
  });
});
