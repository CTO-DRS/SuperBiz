/**
 * النواة المحاسبية الكاملة — SuperBiz Universal ERP (Phase 2)
 *
 * تشمل:
 * - التحقق من الفترات المالية المفتوحة ومنع الترحيل في الفترات المقفلة
 * - ترحيل القيود اليدوية والآلية مع ترقيم تسلسلي ومنع تعديل أو حذف القيود المرحّلة
 * - القيود العكسية (Reversing Entries) والأرصدة الافتتاحية (Opening Balances)
 * - إقفال الفترة المالية وترحيل صافي الربح/الخسارة إلى الأرباح المبقاة (3200)
 * - القوائم المالية الإلزامية من البيانات الحقيقية:
 *   1. ميزان المراجعة (Trial Balance)
 *   2. دفتر الأستاذ العام وكشف الحساب (General Ledger & Account Statement)
 *   3. دفتر الأستاذ المساعد للعملاء والموردين (Subsidiary Ledger)
 *   4. قائمة الدخل (Income Statement)
 *   5. الميزانية العمومية (Balance Sheet — مع التحقق من A === L + E)
 *   6. قائمة التدفقات النقدية (Cash Flow Statement)
 *   7. قائمة التغيرات في حقوق الملكية (Statement of Changes in Equity)
 *   8. التقارير المجمعة لعدة شركات (Consolidated Financial Statements)
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { ACCOUNTS, postJournal, type JournalDraftLine } from "@/lib/journal";
import { recordAudit } from "@/lib/erp/audit";
import { ensureCompanyDefaults, STANDARD_ACCOUNTS } from "@/lib/erp/bootstrap";

type AccountMeta = {
  code: string;
  name: string;
  nameEn: string | null;
  type: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";
  normalBalance: "DEBIT" | "CREDIT";
};

function inferAccountMeta(code: string): AccountMeta {
  const std = STANDARD_ACCOUNTS.find((a) => a.code === code);
  if (std) {
    return {
      code: std.code,
      name: std.name,
      nameEn: std.nameEn,
      type: std.type,
      normalBalance: std.normalBalance,
    };
  }
  const first = code[0];
  if (first === "1") return { code, name: `حساب أصول ${code}`, nameEn: `Asset ${code}`, type: "ASSET", normalBalance: "DEBIT" };
  if (first === "2") return { code, name: `حساب التزامات ${code}`, nameEn: `Liability ${code}`, type: "LIABILITY", normalBalance: "CREDIT" };
  if (first === "3") return { code, name: `حساب حقوق ملكية ${code}`, nameEn: `Equity ${code}`, type: "EQUITY", normalBalance: "CREDIT" };
  if (first === "4") return { code, name: `حساب إيرادات ${code}`, nameEn: `Revenue ${code}`, type: "REVENUE", normalBalance: "CREDIT" };
  return { code, name: `حساب مصروفات ${code}`, nameEn: `Expense ${code}`, type: "EXPENSE", normalBalance: "DEBIT" };
}

/** يتحقق من أن تاريخ العملية لا يقع داخل فترة مالية مقفلة */
export async function assertPeriodOpen(
  tx: Prisma.TransactionClient,
  companyId: string,
  date: Date,
): Promise<string | null> {
  const closed = await tx.fiscalPeriod.findFirst({
    where: {
      companyId,
      status: "CLOSED",
      startDate: { lte: date },
      endDate: { gte: date },
    },
  });
  if (closed) {
    throw new Error(`FISCAL_PERIOD_CLOSED:${closed.name}`);
  }
  const open = await tx.fiscalPeriod.findFirst({
    where: {
      companyId,
      status: "OPEN",
      startDate: { lte: date },
      endDate: { gte: date },
    },
  });
  return open?.id ?? null;
}

/** ترقيم تسلسلي للقيود المحاسبية داخل كل شركة */
export async function nextJournalNumber(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const count = await tx.journalEntry.count({ where: { companyId } });
  return `JE-${String(count + 1).padStart(5, "0")}`;
}

/**
 * ترحيل قيد محاسبي صارم (يدوي أو آلي):
 * - يمنع الترحيل في فترة مقفلة
 * - يرفض القيد الصفري أو غير المتوازن
 * - يسجل AuditLog تلقائيًا
 */
export async function postStrictJournal(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    branchId?: string | null;
    date: Date;
    memo: string;
    refType: string;
    refId?: string;
    lines: JournalDraftLine[];
    actor: string;
    actorRole: string;
    userId?: string | null;
    currency?: string;
    fxRateMicros?: number;
  },
) {
  const periodId = await assertPeriodOpen(tx, opts.companyId, opts.date);
  const nonZero = opts.lines.filter((l) => l.debit !== 0 || l.credit !== 0);
  if (nonZero.length < 2) {
    throw new Error("JOURNAL_NEEDS_AT_LEAST_TWO_LINES");
  }
  const entryNo = await nextJournalNumber(tx, opts.companyId);
  const entry = (await postJournal(tx, {
    companyId: opts.companyId,
    branchId: opts.branchId ?? null,
    periodId,
    entryNo,
    date: opts.date,
    memo: opts.memo,
    refType: opts.refType,
    refId: opts.refId,
    currency: opts.currency ?? "SAR",
    fxRateMicros: opts.fxRateMicros ?? 1_000_000,
    createdBy: opts.actor,
    lines: nonZero,
  })) as { id: string };

  await recordAudit(tx, {
    companyId: opts.companyId,
    userId: opts.userId ?? null,
    actor: opts.actor,
    actorRole: opts.actorRole,
    action: "POST_JOURNAL",
    entityType: "JournalEntry",
    entityId: entry.id,
    after: { entryNo, memo: opts.memo, refType: opts.refType, lineCount: nonZero.length },
  });

  return { id: entry.id, entryNo, periodId };
}

/**
 * إنشاء قيد عكسي لقيد مرحَّل — الطريقة المحاسبية الوحيدة المصرح بها للتصحيح
 * (القيد الأصلي يبقى محفوظًا بالكامل في السجل دون تعديل أو حذف).
 */
export async function reverseJournalEntry(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    entryId: string;
    date?: Date;
    reason?: string;
    actor: string;
    actorRole: string;
    userId?: string | null;
  },
) {
  const original = await tx.journalEntry.findFirst({
    where: { id: opts.entryId, companyId: opts.companyId },
    include: { lines: true },
  });
  if (!original) throw new Error("JOURNAL_NOT_FOUND");
  if (original.status === "REVERSED" || original.reversedById) {
    throw new Error("JOURNAL_ALREADY_REVERSED");
  }

  const revDate = opts.date ?? new Date();
  const periodId = await assertPeriodOpen(tx, opts.companyId, revDate);
  const entryNo = await nextJournalNumber(tx, opts.companyId);

  const reversedLines: JournalDraftLine[] = original.lines.map((l) => ({
    account: l.account,
    debit: l.credit,
    credit: l.debit,
    costCenterId: l.costCenterId,
    partyId: l.partyId,
    memo: l.memo ? `عكس: ${l.memo}` : undefined,
  }));

  const rev = (await postJournal(tx, {
    companyId: opts.companyId,
    branchId: original.branchId,
    periodId,
    entryNo,
    date: revDate,
    memo: `قيد عكسي للقيد ${original.entryNo ?? original.id}${opts.reason ? ` — ${opts.reason}` : ""}`,
    refType: "REVERSAL",
    refId: original.id,
    reversesId: original.id,
    currency: original.currency,
    fxRateMicros: original.fxRateMicros,
    createdBy: opts.actor,
    lines: reversedLines,
  })) as { id: string };

  await tx.journalEntry.update({
    where: { id: original.id },
    data: { status: "REVERSED", reversedById: rev.id },
  });

  await recordAudit(tx, {
    companyId: opts.companyId,
    userId: opts.userId ?? null,
    actor: opts.actor,
    actorRole: opts.actorRole,
    action: "REVERSE_JOURNAL",
    entityType: "JournalEntry",
    entityId: original.id,
    after: { reversedById: rev.id, entryNo, reason: opts.reason ?? null },
  });

  return { originalId: original.id, reversalId: rev.id, entryNo };
}

/**
 * ترحيل الأرصدة الافتتاحية كقيد مزدوج متوازن مقابل حساب الأرصدة الافتتاحية (3900).
 */
export async function postOpeningBalances(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    date: Date;
    balances: Array<{ account: string; debit: number; credit: number }>;
    actor: string;
    actorRole: string;
    userId?: string | null;
  },
) {
  const lines: JournalDraftLine[] = opts.balances
    .filter((b) => b.debit > 0 || b.credit > 0)
    .map((b) => ({ account: b.account, debit: b.debit, credit: b.credit }));

  const sumD = lines.reduce((s, l) => s + l.debit, 0);
  const sumC = lines.reduce((s, l) => s + l.credit, 0);
  if (sumD > sumC) {
    lines.push({ account: ACCOUNTS.OPENING_EQUITY, debit: 0, credit: sumD - sumC });
  } else if (sumC > sumD) {
    lines.push({ account: ACCOUNTS.OPENING_EQUITY, debit: sumC - sumD, credit: 0 });
  }

  return postStrictJournal(tx, {
    companyId: opts.companyId,
    date: opts.date,
    memo: "قيد الأرصدة الافتتاحية",
    refType: "OPENING",
    lines,
    actor: opts.actor,
    actorRole: opts.actorRole,
    userId: opts.userId,
  });
}

/**
 * إقفال فترة مالية:
 * 1. يحسب أرصدة الإيرادات (4xxx) والمصروفات (5xxx) داخل الفترة
 * 2. يُرحّل قيد الإقفال إلى الأرباح المبقاة (3200)
 * 3. يغلق الفترة (CLOSED) فيمنع أي ترحيل لاحق داخل نطاق تواريخها.
 */
export async function closeFiscalPeriod(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    periodId: string;
    actor: string;
    actorRole: string;
    userId?: string | null;
  },
) {
  const period = await tx.fiscalPeriod.findFirst({
    where: { id: opts.periodId, companyId: opts.companyId },
  });
  if (!period) throw new Error("FISCAL_PERIOD_NOT_FOUND");
  if (period.status === "CLOSED") throw new Error("FISCAL_PERIOD_ALREADY_CLOSED");

  const accounts = await tx.account.findMany({ where: { companyId: opts.companyId } });
  const accMap = new Map(accounts.map((a) => [a.code, a]));

  const entries = await tx.journalEntry.findMany({
    where: {
      companyId: opts.companyId,
      date: { gte: period.startDate, lte: period.endDate },
    },
    include: { lines: true },
  });

  const totals = new Map<string, { debit: number; credit: number }>();
  for (const e of entries) {
    for (const l of e.lines) {
      const cur = totals.get(l.account) ?? { debit: 0, credit: 0 };
      cur.debit += l.debit;
      cur.credit += l.credit;
      totals.set(l.account, cur);
    }
  }

  const closingLines: JournalDraftLine[] = [];
  let netIncome = 0; // موجب = ربح صافي، سالب = خسارة صافية

  for (const [code, t] of totals.entries()) {
    const meta = accMap.get(code) ?? inferAccountMeta(code);
    if (meta.type !== "REVENUE" && meta.type !== "EXPENSE") continue;
    const netCredit = t.credit - t.debit; // موجب للإيراد، سالب للمصروف
    if (netCredit === 0) continue;

    if (netCredit > 0) {
      // إقفال حساب رصيده دائن بجعله مدينًا
      closingLines.push({ account: code, debit: netCredit, credit: 0, memo: `إقفال ${period.name}` });
      netIncome += netCredit;
    } else {
      // إقفال حساب رصيده مدين بجعله دائنًا
      const absAmt = Math.abs(netCredit);
      closingLines.push({ account: code, debit: 0, credit: absAmt, memo: `إقفال ${period.name}` });
      netIncome -= absAmt;
    }
  }

  let closingJournalId: string | null = null;
  if (closingLines.length > 0) {
    if (netIncome > 0) {
      closingLines.push({ account: ACCOUNTS.RETAINED_EARNINGS, debit: 0, credit: netIncome, memo: `صافي ربح ${period.name}` });
    } else if (netIncome < 0) {
      closingLines.push({ account: ACCOUNTS.RETAINED_EARNINGS, debit: Math.abs(netIncome), credit: 0, memo: `صافي خسارة ${period.name}` });
    }

    const entryNo = await nextJournalNumber(tx, opts.companyId);
    const je = (await postJournal(tx, {
      companyId: opts.companyId,
      periodId: period.id,
      entryNo,
      date: period.endDate,
      memo: `قيد إقفال الفترة المالية ${period.name}`,
      refType: "CLOSING",
      refId: period.id,
      createdBy: opts.actor,
      lines: closingLines,
    })) as { id: string };
    closingJournalId = je.id;
  }

  const updated = await tx.fiscalPeriod.update({
    where: { id: period.id },
    data: {
      status: "CLOSED",
      closedAt: new Date(),
      closedBy: opts.actor,
      closingJournalId,
    },
  });

  await recordAudit(tx, {
    companyId: opts.companyId,
    userId: opts.userId ?? null,
    actor: opts.actor,
    actorRole: opts.actorRole,
    action: "CLOSE_FISCAL_PERIOD",
    entityType: "FiscalPeriod",
    entityId: period.id,
    after: { name: period.name, netIncome, closingJournalId },
  });

  return { period: updated, netIncome, closingJournalId };
}

// ============================================================================
// القوائم المالية الإلزامية من البيانات الحقيقية
// ============================================================================

async function loadAccountMetaMap(companyId: string): Promise<Map<string, AccountMeta>> {
  await ensureCompanyDefaults(companyId);
  const rows = await db.account.findMany({ where: { companyId } });
  const map = new Map<string, AccountMeta>();
  for (const r of rows) {
    map.set(r.code, {
      code: r.code,
      name: r.name,
      nameEn: r.nameEn,
      type: r.type as AccountMeta["type"],
      normalBalance: r.normalBalance as AccountMeta["normalBalance"],
    });
  }
  return map;
}

export type DateRangeFilter = {
  from?: Date;
  to?: Date;
  costCenterId?: string;
  excludeClosing?: boolean;
};

/** 1) ميزان المراجعة (Trial Balance) */
export async function getTrialBalance(companyId: string, filter: DateRangeFilter = {}) {
  const metaMap = await loadAccountMetaMap(companyId);
  const dateCond: Prisma.DateTimeFilter = {};
  if (filter.from) dateCond.gte = filter.from;
  if (filter.to) dateCond.lte = filter.to;

  const entries = await db.journalEntry.findMany({
    where: {
      companyId,
      ...(filter.from || filter.to ? { date: dateCond } : {}),
      ...(filter.excludeClosing ? { refType: { not: "CLOSING" } } : {}),
    },
    include: {
      lines: filter.costCenterId ? { where: { costCenterId: filter.costCenterId } } : true,
    },
  });

  const accTotals = new Map<string, { debit: number; credit: number }>();
  for (const e of entries) {
    for (const l of e.lines) {
      const cur = accTotals.get(l.account) ?? { debit: 0, credit: 0 };
      cur.debit += l.debit;
      cur.credit += l.credit;
      accTotals.set(l.account, cur);
    }
  }

  const rows = [...accTotals.entries()]
    .map(([code, t]) => {
      const meta = metaMap.get(code) ?? inferAccountMeta(code);
      const net = t.debit - t.credit;
      return {
        code,
        name: meta.name,
        nameEn: meta.nameEn,
        type: meta.type,
        normalBalance: meta.normalBalance,
        totalDebit: t.debit,
        totalCredit: t.credit,
        endingDebit: net > 0 ? net : 0,
        endingCredit: net < 0 ? -net : 0,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const totalDebit = rows.reduce((s, r) => s + r.totalDebit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.totalCredit, 0);
  const endingDebit = rows.reduce((s, r) => s + r.endingDebit, 0);
  const endingCredit = rows.reduce((s, r) => s + r.endingCredit, 0);

  return {
    rows,
    totalDebit,
    totalCredit,
    endingDebit,
    endingCredit,
    balanced: totalDebit === totalCredit && endingDebit === endingCredit,
  };
}

/** 2) دفتر الأستاذ العام وكشف الحساب (General Ledger & Account Statement) */
export async function getGeneralLedger(
  companyId: string,
  opts: { account?: string; from?: Date; to?: Date; partyId?: string; costCenterId?: string } = {},
) {
  const metaMap = await loadAccountMetaMap(companyId);
  const dateCond: Prisma.DateTimeFilter = {};
  if (opts.from) dateCond.gte = opts.from;
  if (opts.to) dateCond.lte = opts.to;

  const lines = await db.journalLine.findMany({
    where: {
      ...(opts.account ? { account: opts.account } : {}),
      ...(opts.partyId ? { partyId: opts.partyId } : {}),
      ...(opts.costCenterId ? { costCenterId: opts.costCenterId } : {}),
      entry: {
        companyId,
        ...(opts.from || opts.to ? { date: dateCond } : {}),
      },
    },
    include: { entry: true },
    orderBy: [{ entry: { date: "asc" } }, { id: "asc" }],
  });

  const runningByAccount = new Map<string, number>();
  const rows = lines.map((l) => {
    const meta = metaMap.get(l.account) ?? inferAccountMeta(l.account);
    const delta = meta.normalBalance === "DEBIT" ? l.debit - l.credit : l.credit - l.debit;
    const balance = (runningByAccount.get(l.account) ?? 0) + delta;
    runningByAccount.set(l.account, balance);
    return {
      id: l.id,
      entryId: l.entryId,
      entryNo: l.entry.entryNo,
      date: l.entry.date,
      memo: l.memo || l.entry.memo,
      refType: l.entry.refType,
      refId: l.entry.refId,
      status: l.entry.status,
      account: l.account,
      accountName: meta.name,
      debit: l.debit,
      credit: l.credit,
      balance,
      costCenterId: l.costCenterId,
      partyId: l.partyId,
    };
  });

  return {
    account: opts.account ? (metaMap.get(opts.account) ?? inferAccountMeta(opts.account)) : null,
    rows,
    totalDebit: rows.reduce((s, r) => s + r.debit, 0),
    totalCredit: rows.reduce((s, r) => s + r.credit, 0),
    closingBalance: opts.account ? (runningByAccount.get(opts.account) ?? 0) : null,
  };
}

/** 3) قائمة الدخل (Income Statement) */
export async function getIncomeStatement(companyId: string, filter: DateRangeFilter = {}) {
  const tb = await getTrialBalance(companyId, { ...filter, excludeClosing: true });

  const revenueRows = tb.rows
    .filter((r) => r.type === "REVENUE")
    .map((r) => ({ code: r.code, name: r.name, nameEn: r.nameEn, amount: r.totalCredit - r.totalDebit }));

  const cogsRows = tb.rows
    .filter((r) => r.type === "EXPENSE" && r.code === ACCOUNTS.COGS)
    .map((r) => ({ code: r.code, name: r.name, nameEn: r.nameEn, amount: r.totalDebit - r.totalCredit }));

  const opexRows = tb.rows
    .filter((r) => r.type === "EXPENSE" && r.code !== ACCOUNTS.COGS)
    .map((r) => ({ code: r.code, name: r.name, nameEn: r.nameEn, amount: r.totalDebit - r.totalCredit }));

  const totalRevenue = revenueRows.reduce((s, r) => s + r.amount, 0);
  const totalCogs = cogsRows.reduce((s, r) => s + r.amount, 0);
  const grossProfit = totalRevenue - totalCogs;
  const totalOpex = opexRows.reduce((s, r) => s + r.amount, 0);
  const netIncome = grossProfit - totalOpex;

  return {
    revenues: revenueRows,
    cogs: cogsRows,
    operatingExpenses: opexRows,
    totalRevenue,
    totalCogs,
    grossProfit,
    totalOpex,
    netIncome,
    grossMarginPct: totalRevenue > 0 ? Math.round((grossProfit * 10000) / totalRevenue) / 100 : 0,
    netMarginPct: totalRevenue > 0 ? Math.round((netIncome * 10000) / totalRevenue) / 100 : 0,
  };
}

/** 4) الميزانية العمومية (Balance Sheet — التحقق الحتمي Assets === Liabilities + Equity) */
export async function getBalanceSheet(companyId: string, opts: { asOf?: Date } = {}) {
  const tb = await getTrialBalance(companyId, { to: opts.asOf });

  const assets = tb.rows
    .filter((r) => r.type === "ASSET")
    .map((r) => ({ code: r.code, name: r.name, nameEn: r.nameEn, balance: r.totalDebit - r.totalCredit }));

  const liabilities = tb.rows
    .filter((r) => r.type === "LIABILITY")
    .map((r) => ({ code: r.code, name: r.name, nameEn: r.nameEn, balance: r.totalCredit - r.totalDebit }));

  const equity = tb.rows
    .filter((r) => r.type === "EQUITY")
    .map((r) => ({ code: r.code, name: r.name, nameEn: r.nameEn, balance: r.totalCredit - r.totalDebit }));

  // صافي ربح/خسارة الفترة المفتوحة (الإيرادات - المصروفات التي لم تُقفل بعد)
  const unclosedNetIncome =
    tb.rows.filter((r) => r.type === "REVENUE").reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0) -
    tb.rows.filter((r) => r.type === "EXPENSE").reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0);

  const totalAssets = assets.reduce((s, r) => s + r.balance, 0);
  const totalLiabilities = liabilities.reduce((s, r) => s + r.balance, 0);
  const totalEquityBeforeCurrent = equity.reduce((s, r) => s + r.balance, 0);
  const totalEquity = totalEquityBeforeCurrent + unclosedNetIncome;
  const totalLiabilitiesAndEquity = totalLiabilities + totalEquity;

  return {
    asOf: opts.asOf ?? new Date(),
    assets,
    liabilities,
    equity,
    currentPeriodNetIncome: unclosedNetIncome,
    totalAssets,
    totalLiabilities,
    totalEquity,
    totalLiabilitiesAndEquity,
    balanced: totalAssets === totalLiabilitiesAndEquity,
  };
}

/** 5) قائمة التدفقات النقدية (Cash Flow Statement — تصنيف تشغيلي / استثماري / تمويلي) */
export async function getCashFlowStatement(companyId: string, filter: DateRangeFilter = {}) {
  const cashCodes = new Set<string>([ACCOUNTS.CASH, ACCOUNTS.BANK, ACCOUNTS.POS_CASH]);
  const dateCond: Prisma.DateTimeFilter = {};
  if (filter.from) dateCond.gte = filter.from;
  if (filter.to) dateCond.lte = filter.to;

  const entries = await db.journalEntry.findMany({
    where: {
      companyId,
      ...(filter.from || filter.to ? { date: dateCond } : {}),
    },
    include: { lines: true },
  });

  let operatingIn = 0;
  let operatingOut = 0;
  let investingIn = 0;
  let investingOut = 0;
  let financingIn = 0;
  let financingOut = 0;

  for (const e of entries) {
    let cashDelta = 0;
    const otherCodes = new Set<string>();
    for (const l of e.lines) {
      if (cashCodes.has(l.account)) {
        cashDelta += l.debit - l.credit;
      } else {
        otherCodes.add(l.account);
      }
    }
    if (cashDelta === 0) continue; // تحويل داخلي بين الصناديق/البنوك لا يغير صافي النقد

    const isInvesting = [...otherCodes].some((c) => c.startsWith("15")); // أصول ثابتة
    const isFinancing = [...otherCodes].some((c) => c.startsWith("30") || c.startsWith("39")); // رأس مال / تمويل

    if (isInvesting) {
      if (cashDelta > 0) investingIn += cashDelta;
      else investingOut += -cashDelta;
    } else if (isFinancing) {
      if (cashDelta > 0) financingIn += cashDelta;
      else financingOut += -cashDelta;
    } else {
      if (cashDelta > 0) operatingIn += cashDelta;
      else operatingOut += -cashDelta;
    }
  }

  const netOperating = operatingIn - operatingOut;
  const netInvesting = investingIn - investingOut;
  const netFinancing = financingIn - financingOut;

  return {
    operating: { inflows: operatingIn, outflows: operatingOut, net: netOperating },
    investing: { inflows: investingIn, outflows: investingOut, net: netInvesting },
    financing: { inflows: financingIn, outflows: financingOut, net: netFinancing },
    netCashChange: netOperating + netInvesting + netFinancing,
  };
}

/** 6) قائمة التغيرات في حقوق الملكية (Statement of Changes in Equity) */
export async function getEquityStatement(companyId: string, filter: DateRangeFilter = {}) {
  const beforeFrom = filter.from ? new Date(filter.from.getTime() - 1) : undefined;
  const openingBs = beforeFrom ? await getBalanceSheet(companyId, { asOf: beforeFrom }) : null;
  const endingBs = await getBalanceSheet(companyId, { asOf: filter.to });
  const income = await getIncomeStatement(companyId, filter);

  const openingEquity = openingBs ? openingBs.totalEquity : 0;
  const endingEquity = endingBs.totalEquity;
  const capitalChanges = endingEquity - openingEquity - income.netIncome;

  return {
    openingEquity,
    capitalAndOpeningAdjustments: capitalChanges,
    netIncome: income.netIncome,
    endingEquity,
    reconciled: openingEquity + capitalChanges + income.netIncome === endingEquity,
  };
}

/** 7) دفتر الأستاذ المساعد للأطراف (العملاء والموردون — Subsidiary Ledger) */
export async function getPartySubsidiaryLedger(companyId: string) {
  const [parties, invoices, payments] = await Promise.all([
    db.party.findMany({ where: { companyId, archived: false }, orderBy: { name: "asc" } }),
    db.invoice.findMany({ where: { companyId, status: { not: "VOID" }, partyId: { not: null } } }),
    db.payment.findMany({ where: { companyId, partyId: { not: null } } }),
  ]);

  return parties.map((p) => {
    const pInvs = invoices.filter((i) => i.partyId === p.id);
    const pPays = payments.filter((x) => x.partyId === p.id);

    const salesTotal = pInvs.filter((i) => i.type === "SALE").reduce((s, i) => s + i.total, 0);
    const salesReturns = pInvs
      .filter((i) => i.type === "RETURN" || i.type === "CREDIT_NOTE")
      .reduce((s, i) => s + i.total, 0);
    const purchasesTotal = pInvs.filter((i) => i.type === "PURCHASE").reduce((s, i) => s + i.total, 0);
    const purchaseReturns = pInvs.filter((i) => i.type === "PURCHASE_RETURN").reduce((s, i) => s + i.total, 0);

    const arBalance = pInvs
      .filter((i) => i.type === "SALE")
      .reduce((s, i) => s + Math.max(0, i.total - i.paid), 0);
    const apBalance = pInvs
      .filter((i) => i.type === "PURCHASE")
      .reduce((s, i) => s + Math.max(0, i.total - i.paid), 0);

    const collected = pPays.filter((x) => x.direction === "IN").reduce((s, x) => s + x.amount, 0);
    const paidOut = pPays.filter((x) => x.direction === "OUT").reduce((s, x) => s + x.amount, 0);

    return {
      partyId: p.id,
      name: p.name,
      type: p.type,
      creditLimit: p.creditLimit,
      salesTotal,
      salesReturns,
      purchasesTotal,
      purchaseReturns,
      collected,
      paidOut,
      arBalance,
      apBalance,
      netBalance: p.openingBalance + arBalance - apBalance,
      overCreditLimit: p.creditLimit > 0 && arBalance > p.creditLimit,
    };
  });
}

/** 8) التقارير المالية المجمعة لمجموعة شركات (Consolidated Financial Statements) */
export async function getConsolidatedFinancials(companyIds: string[], filter: DateRangeFilter = {}) {
  const companies = await db.company.findMany({ where: { id: { in: companyIds } } });
  const perCompany = await Promise.all(
    companies.map(async (c) => ({
      company: { id: c.id, code: c.code, name: c.name, baseCurrency: c.baseCurrency },
      income: await getIncomeStatement(c.id, filter),
      balanceSheet: await getBalanceSheet(c.id, { asOf: filter.to }),
    })),
  );

  const intercompany = await db.intercompanyTx.findMany({
    where: {
      fromCompanyId: { in: companyIds },
      toCompanyId: { in: companyIds },
      status: "POSTED",
    },
  });
  const icElimination = intercompany.reduce((s, t) => s + t.amount, 0);

  const totalRevenue = perCompany.reduce((s, x) => s + x.income.totalRevenue, 0);
  const totalNetIncome = perCompany.reduce((s, x) => s + x.income.netIncome, 0);
  const totalAssets = perCompany.reduce((s, x) => s + x.balanceSheet.totalAssets, 0) - icElimination;
  const totalLiabilities = perCompany.reduce((s, x) => s + x.balanceSheet.totalLiabilities, 0) - icElimination;
  const totalEquity = perCompany.reduce((s, x) => s + x.balanceSheet.totalEquity, 0);

  return {
    companies: perCompany,
    intercompanyElimination: icElimination,
    consolidated: {
      totalRevenue,
      totalNetIncome,
      totalAssets,
      totalLiabilities,
      totalEquity,
      balanced: totalAssets === totalLiabilities + totalEquity,
    },
  };
}
