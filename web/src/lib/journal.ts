/**
 * القيد المزدوج — الثابت المحاسبي: totalDebit === totalCredit مساواة تامة قبل أي حفظ
 * بأعداد صحيحة بالقروش فقط (لا Double أبدًا).
 */
export const ACCOUNTS = {
  CASH: "1010", // نقدية في الصندوق
  BANK: "1020", // البنك الرئيسي
  POS_CASH: "1030", // صندوق نقطة البيع
  AR: "1200", // ذمم مدينة (عملاء)
  IC_AR: "1250", // ذمم بين الشركات مدينة
  INVENTORY: "1300", // مخزون
  INPUT_VAT: "1400", // ضريبة مدخلات
  FIXED_ASSETS: "1500", // أصول ثابتة
  ACCUM_DEP: "1590", // مجمع الإهلاك
  AP: "2100", // ذمم دائنة (موردون)
  IC_AP: "2150", // ذمم بين الشركات دائنة
  VAT: "2200", // ضريبة القيمة المضافة المستحقة
  SALARIES_PAYABLE: "2300", // رواتب مستحقة
  CAPITAL: "3000", // رأس المال
  RETAINED_EARNINGS: "3200", // الأرباح المبقاة
  OPENING_EQUITY: "3900", // حساب الأرصدة الافتتاحية
  SALES: "4000", // إيرادات المبيعات
  SALES_RETURNS: "4010", // مرتجعات المبيعات
  OTHER_INCOME: "4100", // إيرادات أخرى
  COGS: "5000", // تكلفة البضاعة المباعة
  INV_ADJUST: "5010", // فروقات المخزون
  EXPENSES: "5020", // مصروفات تشغيلية
  SALARIES_EXP: "5030", // مصروف الرواتب
  FREIGHT_EXP: "5040", // مصروفات الشحن
  DEP_EXP: "5050", // مصروف الإهلاك
  CASH_VARIANCE: "5060", // عجز وزيادة الصندوق
  FX_DIFF: "5070", // فروقات الصرف
} as const;

export type JournalDraftLine = {
  account: string;
  debit: number; // قروش (عدد صحيح ≥ 0)
  credit: number; // قروش (عدد صحيح ≥ 0)
  costCenterId?: string | null;
  partyId?: string | null;
  memo?: string | null;
};

export type JournalDraft = {
  companyId?: string;
  branchId?: string | null;
  periodId?: string | null;
  entryNo?: string;
  date: Date;
  memo: string;
  refType: string;
  refId?: string;
  reversesId?: string | null;
  currency?: string;
  fxRateMicros?: number;
  createdBy?: string | null;
  lines: JournalDraftLine[];
};

/**
 * يتحقق من التوازن التام وسلامة القيم الصحيحة ثم يحفظ القيد داخل معاملة Prisma الممرَّرة.
 * القيد المرحَّل غير قابل للتعديل أو الحذف — التصحيح يتم عبر قيد عكسي فقط.
 */
export async function postJournal(tx: PrismaLike, draft: JournalDraft) {
  let totalDebit = 0;
  let totalCredit = 0;
  const nonZeroLines: JournalDraftLine[] = [];

  for (const l of draft.lines) {
    if (!Number.isSafeInteger(l.debit) || !Number.isSafeInteger(l.credit) || l.debit < 0 || l.credit < 0) {
      throw new Error(`INVALID_JOURNAL_AMOUNT account=${l.account} debit=${l.debit} credit=${l.credit}`);
    }
    if (l.debit > 0 && l.credit > 0) {
      throw new Error(`DUAL_SIDED_JOURNAL_LINE account=${l.account}`);
    }
    totalDebit += l.debit;
    totalCredit += l.credit;
    if (l.debit !== 0 || l.credit !== 0) {
      nonZeroLines.push(l);
    }
  }

  if (totalDebit !== totalCredit) {
    throw new Error(`UNBALANCED_JOURNAL debit=${totalDebit} credit=${totalCredit} memo=${draft.memo}`);
  }

  const entry = await tx.journalEntry.create({
    data: {
      ...(draft.companyId ? { companyId: draft.companyId } : {}),
      ...(draft.branchId !== undefined ? { branchId: draft.branchId } : {}),
      ...(draft.periodId !== undefined ? { periodId: draft.periodId } : {}),
      ...(draft.entryNo ? { entryNo: draft.entryNo } : {}),
      date: draft.date,
      memo: draft.memo,
      refType: draft.refType,
      refId: draft.refId,
      ...(draft.reversesId ? { reversesId: draft.reversesId } : {}),
      ...(draft.currency ? { currency: draft.currency } : {}),
      ...(draft.fxRateMicros ? { fxRateMicros: draft.fxRateMicros } : {}),
      ...(draft.createdBy ? { createdBy: draft.createdBy } : {}),
      lines: {
        create: nonZeroLines.map((l) => ({
          account: l.account,
          debit: l.debit,
          credit: l.credit,
          ...(l.costCenterId ? { costCenterId: l.costCenterId } : {}),
          ...(l.partyId ? { partyId: l.partyId } : {}),
          ...(l.memo ? { memo: l.memo } : {}),
        })),
      },
    },
  });
  return entry;
}

export type PrismaLike = {
  journalEntry: {
    create: (args: {
      data: {
        companyId?: string;
        branchId?: string | null;
        periodId?: string | null;
        entryNo?: string;
        date: Date;
        memo: string;
        refType: string;
        refId?: string;
        reversesId?: string | null;
        currency?: string;
        fxRateMicros?: number;
        createdBy?: string | null;
        lines: {
          create: Array<{
            account: string;
            debit: number;
            credit: number;
            costCenterId?: string | null;
            partyId?: string | null;
            memo?: string | null;
          }>;
        };
      };
    }) => Promise<unknown>;
  };
};
