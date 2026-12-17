import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { qirshToNumber } from "@/lib/money";
import { authorize } from "@/lib/erp/rbac";
import {
  getTrialBalance,
  getIncomeStatement,
  getBalanceSheet,
  getGeneralLedger,
} from "@/lib/erp/accounting";
import { buildCsv, buildExcelXml } from "@/lib/erp/exports";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "reports:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const exportKind = req.nextUrl.searchParams.get("export");
  const format = (req.nextUrl.searchParams.get("format") || "csv").toLowerCase();

  // تصدير حقيقي بصيغة CSV أو Excel (.xls)
  if (exportKind) {
    let sheet = "Report";
    let headers: string[] = [];
    let rows: Array<Array<string | number | null | undefined>> = [];

    if (exportKind === "trial_balance") {
      const tb = await getTrialBalance(companyId);
      sheet = "ميزان المراجعة";
      headers = ["رمز الحساب", "اسم الحساب", "النوع", "إجمالي مدين", "إجمالي دائن", "رصيد مدين", "رصيد دائن"];
      rows = tb.rows.map((r) => [
        r.code,
        r.name,
        r.type,
        qirshToNumber(r.totalDebit),
        qirshToNumber(r.totalCredit),
        qirshToNumber(r.endingDebit),
        qirshToNumber(r.endingCredit),
      ]);
      rows.push([
        "الإجمالي",
        tb.balanced ? "متوازن" : "غير متوازن",
        "",
        qirshToNumber(tb.totalDebit),
        qirshToNumber(tb.totalCredit),
        qirshToNumber(tb.endingDebit),
        qirshToNumber(tb.endingCredit),
      ]);
    } else if (exportKind === "income_statement") {
      const inc = await getIncomeStatement(companyId);
      sheet = "قائمة الدخل";
      headers = ["البند", "رمز الحساب", "الحساب", "المبلغ (ر.س)"];
      for (const r of inc.revenues) rows.push(["إيراد", r.code, r.name, qirshToNumber(r.amount)]);
      for (const r of inc.cogs) rows.push(["تكلفة مبيعات", r.code, r.name, qirshToNumber(r.amount)]);
      rows.push(["مجمل الربح", "", "", qirshToNumber(inc.grossProfit)]);
      for (const r of inc.operatingExpenses) rows.push(["مصروف تشغيلي", r.code, r.name, qirshToNumber(r.amount)]);
      rows.push(["صافي الربح", "", "", qirshToNumber(inc.netIncome)]);
    } else if (exportKind === "balance_sheet") {
      const bs = await getBalanceSheet(companyId);
      sheet = "الميزانية العمومية";
      headers = ["القسم", "رمز الحساب", "الحساب", "الرصيد (ر.س)"];
      for (const r of bs.assets) rows.push(["الأصول", r.code, r.name, qirshToNumber(r.balance)]);
      rows.push(["إجمالي الأصول", "", "", qirshToNumber(bs.totalAssets)]);
      for (const r of bs.liabilities) rows.push(["الالتزامات", r.code, r.name, qirshToNumber(r.balance)]);
      for (const r of bs.equity) rows.push(["حقوق الملكية", r.code, r.name, qirshToNumber(r.balance)]);
      rows.push(["صافي ربح الفترة المفتوحة", "", "", qirshToNumber(bs.currentPeriodNetIncome)]);
      rows.push(["إجمالي الالتزامات وحقوق الملكية", "", "", qirshToNumber(bs.totalLiabilitiesAndEquity)]);
    } else if (exportKind === "ledger") {
      const gl = await getGeneralLedger(companyId, {
        account: req.nextUrl.searchParams.get("account") || undefined,
      });
      sheet = "دفتر الأستاذ";
      headers = ["التاريخ", "رقم القيد", "الحساب", "اسم الحساب", "البيان", "مدين", "دائن", "الرصيد"];
      rows = gl.rows.map((r) => [
        new Date(r.date).toISOString().slice(0, 10),
        r.entryNo ?? r.entryId,
        r.account,
        r.accountName,
        r.memo,
        qirshToNumber(r.debit),
        qirshToNumber(r.credit),
        qirshToNumber(r.balance),
      ]);
    } else if (exportKind === "invoices") {
      const invs = await db.invoice.findMany({
        where: { companyId },
        orderBy: { date: "desc" },
        take: 500,
        include: { party: { select: { name: true } } },
      });
      sheet = "الفواتير";
      headers = ["الرقم", "النوع", "التاريخ", "الطرف", "الصافي", "الضريبة", "الإجمالي", "المدفوع", "الحالة"];
      rows = invs.map((i) => [
        i.number,
        i.type,
        new Date(i.date).toISOString().slice(0, 10),
        i.party?.name ?? "عميل نقدي",
        qirshToNumber(i.subtotal),
        qirshToNumber(i.taxAmount),
        qirshToNumber(i.total),
        qirshToNumber(i.paid),
        i.status,
      ]);
    } else {
      const prods = await db.product.findMany({ where: { companyId, archived: false } });
      sheet = "المخزون";
      headers = ["SKU", "الاسم", "الفئة", "الوحدة", "الكمية", "سعر التكلفة", "سعر البيع", "القيمة"];
      rows = prods.map((p) => [
        p.sku,
        p.name,
        p.category,
        p.unit,
        p.stockQty,
        qirshToNumber(p.costPrice),
        qirshToNumber(p.salePrice),
        qirshToNumber(Math.round(p.stockQty * p.costPrice)),
      ]);
    }

    if (format === "xls" || format === "excel") {
      const xml = buildExcelXml(sheet, headers, rows);
      return new NextResponse(xml, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.ms-excel; charset=utf-8",
          "Content-Disposition": `attachment; filename="superbiz-${exportKind}.xls"`,
        },
      });
    }
    const csv = buildCsv(headers, rows);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="superbiz-${exportKind}.csv"`,
      },
    });
  }

  const days = Math.min(365, Math.max(7, Number(req.nextUrl.searchParams.get("days")) || 30));
  const now = new Date();
  const start = new Date(now);
  start.setDate(start.getDate() - (days - 1));
  start.setHours(0, 0, 0, 0);

  const prevStart = new Date(start);
  prevStart.setDate(prevStart.getDate() - days);

  const notVoid = { companyId, status: { not: "VOID" } };

  const [invoices, prevInvoices, expenses, items, taxAgg, prevAgg] = await Promise.all([
    db.invoice.findMany({
      where: { ...notVoid, type: "SALE", date: { gte: start } },
      select: { date: true, total: true, costTotal: true, taxAmount: true, credit: true, paid: true },
    }),
    db.invoice.findMany({
      where: { ...notVoid, type: "SALE", date: { gte: prevStart, lt: start } },
      select: { total: true, costTotal: true, taxAmount: true },
    }),
    db.expense.findMany({ where: { companyId, date: { gte: start } }, select: { date: true, amount: true } }),
    db.invoiceItem.groupBy({
      by: ["desc"],
      where: { invoice: { ...notVoid, type: "SALE", date: { gte: start } } },
      _sum: { lineTotal: true, qty: true },
      orderBy: { _sum: { lineTotal: "desc" } },
      take: 8,
    }),
    db.invoice.aggregate({
      where: { ...notVoid, type: "SALE", date: { gte: start } },
      _sum: { taxAmount: true, subtotal: true, total: true, costTotal: true },
    }),
    db.invoice.aggregate({
      where: { ...notVoid, type: "SALE", date: { gte: prevStart, lt: start } },
      _sum: { taxAmount: true, subtotal: true, total: true, costTotal: true },
    }),
  ]);

  const catRows = await db.invoiceItem.findMany({
    where: { invoice: { ...notVoid, type: "SALE", date: { gte: start } } },
    select: { lineTotal: true, product: { select: { category: true } } },
  });
  const byCategory = new Map<string, number>();
  for (const row of catRows) {
    const cat = row.product?.category ?? "عام";
    byCategory.set(cat, (byCategory.get(cat) ?? 0) + row.lineTotal);
  }

  let cashSales = 0;
  let creditSales = 0;
  for (const inv of invoices) {
    if (inv.credit) {
      cashSales += inv.paid;
      creditSales += Math.max(0, inv.total - inv.paid);
    } else {
      cashSales += inv.total;
    }
  }

  const series: { date: string; sales: number; profit: number; expenses: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    d.setHours(0, 0, 0, 0);
    const next = new Date(d);
    next.setDate(next.getDate() + 1);
    let sales = 0;
    let profit = 0;
    for (const inv of invoices) {
      const dt = new Date(inv.date);
      if (dt >= d && dt < next) {
        sales += inv.total;
        profit += inv.total - inv.taxAmount - inv.costTotal;
      }
    }
    let exp = 0;
    for (const e of expenses) {
      const dt = new Date(e.date);
      if (dt >= d && dt < next) exp += e.amount;
    }
    series.push({
      date: `${d.getDate()}/${d.getMonth() + 1}`,
      sales: qirshToNumber(sales),
      profit: qirshToNumber(profit),
      expenses: qirshToNumber(exp),
    });
  }

  const totalSales = taxAgg._sum.total ?? 0;
  const totalTax = taxAgg._sum.taxAmount ?? 0;
  const totalProfit = totalSales - totalTax - (taxAgg._sum.costTotal ?? 0);

  const prevSales = prevAgg._sum.total ?? 0;
  const prevProfit = prevInvoices.reduce((s, i) => s + (i.total - i.taxAmount - i.costTotal), 0);
  const salesGrowthPct = prevSales > 0 ? Math.round(((totalSales - prevSales) * 10000) / prevSales) / 100 : null;
  const profitGrowthPct = prevProfit > 0 ? Math.round(((totalProfit - prevProfit) * 10000) / prevProfit) / 100 : null;

  return NextResponse.json({
    days,
    series,
    summary: {
      sales: qirshToNumber(totalSales),
      netSales: qirshToNumber(taxAgg._sum.subtotal ?? 0),
      tax: qirshToNumber(totalTax),
      profit: qirshToNumber(totalProfit),
      cost: qirshToNumber(taxAgg._sum.costTotal ?? 0),
    },
    comparison: {
      previousPeriodSales: qirshToNumber(prevSales),
      previousPeriodProfit: qirshToNumber(prevProfit),
      salesGrowthPct,
      profitGrowthPct,
    },
    topProducts: items.map((t) => ({
      name: t.desc,
      sales: qirshToNumber(t._sum.lineTotal ?? 0),
      qty: t._sum.qty ?? 0,
    })),
    categories: [...byCategory.entries()]
      .map(([name, amount]) => ({ name, value: qirshToNumber(amount) }))
      .sort((a, b) => b.value - a.value),
    paymentMix: {
      cash: qirshToNumber(cashSales),
      credit: qirshToNumber(Math.max(0, creditSales)),
    },
  });
}
