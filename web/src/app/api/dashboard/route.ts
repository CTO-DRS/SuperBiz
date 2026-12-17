import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { bizPulse, qirshToNumber } from "@/lib/money";
import { authorize } from "@/lib/erp/rbac";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "dashboard:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - 6);
  weekStart.setHours(0, 0, 0, 0);

  const notVoid = { companyId, status: { not: "VOID" } };

  const [
    monthInvoices,
    prevMonthInvoices,
    weekInvoices,
    expensesMonth,
    journalSums,
    lowStock,
    productAgg,
    recentInvoices,
    topItems,
    stockRows,
    openShifts,
  ] = await Promise.all([
    db.invoice.findMany({
      where: { ...notVoid, type: "SALE", date: { gte: monthStart } },
      select: { total: true, costTotal: true, taxAmount: true, subtotal: true },
    }),
    db.invoice.findMany({
      where: { ...notVoid, type: "SALE", date: { gte: prevMonthStart, lt: monthStart } },
      select: { total: true },
    }),
    db.invoice.findMany({
      where: { ...notVoid, type: "SALE", date: { gte: weekStart } },
      select: { date: true, total: true, costTotal: true, taxAmount: true },
      orderBy: { date: "asc" },
    }),
    db.expense.aggregate({
      where: { companyId, date: { gte: monthStart } },
      _sum: { amount: true },
    }),
    db.journalLine.groupBy({
      by: ["account"],
      _sum: { debit: true, credit: true },
      where: {
        entry: { companyId },
        account: { in: ["1010", "1020", "1030", "1200", "2100", "2200"] },
      },
    }),
    db.product.findMany({
      where: { companyId, archived: false, stockQty: { lte: 10 } },
      select: { id: true, name: true, stockQty: true, reorderLevel: true, unit: true },
      orderBy: { stockQty: "asc" },
      take: 8,
    }),
    db.product.aggregate({
      where: { companyId, archived: false },
      _count: true,
    }),
    db.invoice.findMany({
      where: notVoid,
      orderBy: { date: "desc" },
      take: 6,
      select: {
        id: true,
        number: true,
        date: true,
        total: true,
        status: true,
        type: true,
        credit: true,
        party: { select: { name: true } },
      },
    }),
    db.invoiceItem.groupBy({
      by: ["desc"],
      where: { invoice: { ...notVoid, type: "SALE", date: { gte: weekStart } } },
      _sum: { lineTotal: true, qty: true },
      orderBy: { _sum: { lineTotal: "desc" } },
      take: 5,
    }),
    db.product.findMany({
      where: { companyId, archived: false },
      select: { stockQty: true, costPrice: true, salePrice: true },
    }),
    db.posShift.count({ where: { companyId, status: "OPEN" } }),
  ]);

  let monthSales = 0;
  let monthRevenueNet = 0;
  let monthProfit = 0;
  for (const inv of monthInvoices) {
    monthSales += inv.total;
    monthRevenueNet += inv.subtotal;
    monthProfit += inv.total - inv.taxAmount - inv.costTotal;
  }
  const prevMonthSales = prevMonthInvoices.reduce((s, i) => s + i.total, 0);
  const monthExpenses = expensesMonth._sum.amount ?? 0;
  const netOperatingProfit = monthProfit - monthExpenses;

  let cash = 0;
  let bank = 0;
  let receivable = 0;
  let payable = 0;
  let vatPayable = 0;
  for (const row of journalSums) {
    const net = (row._sum.debit ?? 0) - (row._sum.credit ?? 0);
    if (row.account === "1010" || row.account === "1030") cash += net;
    if (row.account === "1020") bank += net;
    if (row.account === "1200") receivable = Math.max(0, net);
    if (row.account === "2100") payable = Math.max(0, -net);
    if (row.account === "2200") vatPayable = Math.max(0, -net);
  }

  // سلسلة 7 أيام — مُصلحة بطرح taxAmount لحساب الربح الحقيقي
  const series: { date: string; sales: number; profit: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    d.setHours(0, 0, 0, 0);
    const next = new Date(d);
    next.setDate(next.getDate() + 1);
    let sales = 0;
    let profit = 0;
    for (const inv of weekInvoices) {
      const dt = new Date(inv.date);
      if (dt >= d && dt < next) {
        sales += inv.total;
        profit += inv.total - inv.taxAmount - inv.costTotal;
      }
    }
    series.push({
      date: `${d.getDate()}/${d.getMonth() + 1}`,
      sales: qirshToNumber(sales),
      profit: qirshToNumber(profit),
    });
  }

  const stockValue = stockRows.reduce((s, p) => s + Math.round(p.stockQty * p.costPrice), 0);
  const stockRetail = stockRows.reduce((s, p) => s + Math.round(p.stockQty * p.salePrice), 0);

  const pulse = bizPulse({
    receivable,
    monthSales,
    lowStockCount: lowStock.length,
    productCount: productAgg._count,
    monthExpenses,
  });

  // مؤشرات الربحية والسيولة الحقيقية
  const totalLiquidity = cash + bank;
  const currentLiabilities = payable + vatPayable;
  const quickRatio = currentLiabilities > 0 ? Math.round(((totalLiquidity + receivable) / currentLiabilities) * 100) / 100 : null;
  const grossMarginPct = monthRevenueNet > 0 ? Math.round((monthProfit * 10000) / monthRevenueNet) / 100 : 0;
  const salesGrowthPct = prevMonthSales > 0 ? Math.round(((monthSales - prevMonthSales) * 10000) / prevMonthSales) / 100 : null;

  return NextResponse.json({
    companyId,
    monthSales,
    prevMonthSales,
    salesGrowthPct,
    monthProfit,
    netOperatingProfit,
    grossMarginPct,
    monthExpenses,
    cash,
    bank,
    totalLiquidity,
    receivable,
    payable,
    vatPayable,
    quickRatio,
    openShifts,
    stockValue,
    stockRetail,
    lowStockCount: lowStock.length,
    productCount: productAgg._count,
    pulse,
    series,
    lowStock,
    recentInvoices,
    topProducts: topItems.map((t) => ({
      name: t.desc,
      sales: qirshToNumber(t._sum.lineTotal ?? 0),
      qty: t._sum.qty ?? 0,
    })),
    monthSalesNum: qirshToNumber(monthSales),
    monthProfitNum: qirshToNumber(monthProfit),
    monthExpensesNum: qirshToNumber(monthExpenses),
    cashNum: qirshToNumber(cash),
    bankNum: qirshToNumber(bank),
    receivableNum: qirshToNumber(receivable),
    payableNum: qirshToNumber(payable),
    stockValueNum: qirshToNumber(stockValue),
  });
}
