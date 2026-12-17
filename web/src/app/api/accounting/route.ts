import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import {
  postStrictJournal,
  reverseJournalEntry,
  postOpeningBalances,
  closeFiscalPeriod,
  getTrialBalance,
  getGeneralLedger,
  getIncomeStatement,
  getBalanceSheet,
  getCashFlowStatement,
  getEquityStatement,
  getPartySubsidiaryLedger,
  getConsolidatedFinancials,
} from "@/lib/erp/accounting";
import {
  parseJsonWith,
  accountCreateSchema,
  manualJournalSchema,
  journalReverseSchema,
  openingBalanceSchema,
  costCenterSchema,
  fiscalPeriodCreateSchema,
  fiscalPeriodCloseSchema,
} from "@/lib/schemas";

export const dynamic = "force-dynamic";

function parseDateParam(val: string | null): Date | undefined {
  if (!val) return undefined;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "accounting:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const report = req.nextUrl.searchParams.get("report");
  const from = parseDateParam(req.nextUrl.searchParams.get("from"));
  const to = parseDateParam(req.nextUrl.searchParams.get("to"));
  const costCenterId = req.nextUrl.searchParams.get("costCenterId") || undefined;
  const account = req.nextUrl.searchParams.get("account") || undefined;
  const partyId = req.nextUrl.searchParams.get("partyId") || undefined;

  if (report === "trial_balance") {
    return NextResponse.json(await getTrialBalance(companyId, { from, to, costCenterId }));
  }
  if (report === "general_ledger") {
    return NextResponse.json(await getGeneralLedger(companyId, { account, from, to, partyId, costCenterId }));
  }
  if (report === "income_statement") {
    return NextResponse.json(await getIncomeStatement(companyId, { from, to, costCenterId }));
  }
  if (report === "balance_sheet") {
    return NextResponse.json(await getBalanceSheet(companyId, { asOf: to }));
  }
  if (report === "cash_flow") {
    return NextResponse.json(await getCashFlowStatement(companyId, { from, to }));
  }
  if (report === "equity") {
    return NextResponse.json(await getEquityStatement(companyId, { from, to }));
  }
  if (report === "subsidiary") {
    return NextResponse.json({ rows: await getPartySubsidiaryLedger(companyId) });
  }
  if (report === "consolidated") {
    const idsParam = req.nextUrl.searchParams.get("companyIds");
    let companyIds: string[];
    if (idsParam) {
      companyIds = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
    } else {
      const companies = await db.company.findMany({ where: { active: true }, select: { id: true } });
      companyIds = companies.map((c) => c.id);
    }
    return NextResponse.json(await getConsolidatedFinancials(companyIds, { from, to }));
  }

  // الحالة الافتراضية: إرجاع شجرة الحسابات + آخر القيود + مراكز التكلفة + الفترات المالية + ملخص التوازن
  const [accounts, journals, costCenters, fiscalPeriods, trialBalance] = await Promise.all([
    db.account.findMany({ where: { companyId }, orderBy: { code: "asc" } }),
    db.journalEntry.findMany({
      where: { companyId },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      take: 60,
      include: { lines: true },
    }),
    db.costCenter.findMany({ where: { companyId }, orderBy: { code: "asc" } }),
    db.fiscalPeriod.findMany({ where: { companyId }, orderBy: { startDate: "desc" } }),
    getTrialBalance(companyId),
  ]);

  return NextResponse.json({
    accounts,
    journals,
    costCenters,
    fiscalPeriods,
    trialBalance,
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "post_journal";

  const perm = action === "close_period" ? "accounting:close" : "accounting:write";
  const auth = await authorize(req, perm);
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  return withIdempotency(req, ctx.companyId, `POST:/api/accounting:${action}`, async () => {
    await ensureSeed(ctx.companyId);

    try {
      if (action === "create_account") {
        const parsed = parseJsonWith(accountCreateSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;
        const normalBalance =
          b.normalBalance ?? (b.type === "ASSET" || b.type === "EXPENSE" ? "DEBIT" : "CREDIT");

        const acc = await db.account.create({
          data: {
            companyId: ctx.companyId,
            code: b.code,
            name: b.name,
            nameEn: b.nameEn ?? null,
            type: b.type,
            normalBalance,
            parentCode: b.parentCode ?? null,
            isControl: b.isControl ?? false,
          },
        });
        await recordAudit(db, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: "CREATE_ACCOUNT",
          entityType: "Account",
          entityId: acc.id,
          after: { code: acc.code, name: acc.name, type: acc.type },
          ip: ctx.ip,
        });
        return NextResponse.json({ account: acc }, { status: 201 });
      }

      if (action === "post_journal") {
        const parsed = parseJsonWith(manualJournalSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;
        const date = b.date ? new Date(b.date) : new Date();

        const res = await db.$transaction(async (tx) =>
          postStrictJournal(tx, {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            date,
            memo: b.memo,
            refType: b.refType ?? "MANUAL",
            currency: b.currency ?? "SAR",
            fxRateMicros: b.fxRateMicros ?? 1_000_000,
            lines: b.lines,
            actor: ctx.actor,
            actorRole: ctx.role,
            userId: ctx.userId,
          }),
        );
        return NextResponse.json({ journal: res, message: `تم ترحيل القيد ${res.entryNo}` }, { status: 201 });
      }

      if (action === "reverse_journal") {
        const parsed = parseJsonWith(journalReverseSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;
        const res = await db.$transaction(async (tx) =>
          reverseJournalEntry(tx, {
            companyId: ctx.companyId,
            entryId: b.entryId,
            date: b.date ? new Date(b.date) : new Date(),
            reason: b.reason,
            actor: ctx.actor,
            actorRole: ctx.role,
            userId: ctx.userId,
          }),
        );
        return NextResponse.json({ reversal: res, message: `تم إنشاء القيد العكسي ${res.entryNo}` }, { status: 201 });
      }

      if (action === "opening_balances") {
        const parsed = parseJsonWith(openingBalanceSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;
        const res = await db.$transaction(async (tx) =>
          postOpeningBalances(tx, {
            companyId: ctx.companyId,
            date: b.date ? new Date(b.date) : new Date(),
            balances: b.balances,
            actor: ctx.actor,
            actorRole: ctx.role,
            userId: ctx.userId,
          }),
        );
        return NextResponse.json({ journal: res, message: "تم ترحيل الأرصدة الافتتاحية" }, { status: 201 });
      }

      if (action === "create_cost_center") {
        const parsed = parseJsonWith(costCenterSchema, raw);
        if (!parsed.ok) return parsed.res;
        const cc = await db.costCenter.create({
          data: { companyId: ctx.companyId, code: parsed.data.code, name: parsed.data.name },
        });
        return NextResponse.json({ costCenter: cc }, { status: 201 });
      }

      if (action === "create_period") {
        const parsed = parseJsonWith(fiscalPeriodCreateSchema, raw);
        if (!parsed.ok) return parsed.res;
        const period = await db.fiscalPeriod.create({
          data: {
            companyId: ctx.companyId,
            name: parsed.data.name,
            startDate: new Date(parsed.data.startDate),
            endDate: new Date(parsed.data.endDate),
            status: "OPEN",
          },
        });
        return NextResponse.json({ period }, { status: 201 });
      }

      if (action === "close_period") {
        const parsed = parseJsonWith(fiscalPeriodCloseSchema, raw);
        if (!parsed.ok) return parsed.res;
        const res = await db.$transaction(async (tx) =>
          closeFiscalPeriod(tx, {
            companyId: ctx.companyId,
            periodId: parsed.data.periodId,
            actor: ctx.actor,
            actorRole: ctx.role,
            userId: ctx.userId,
          }),
        );
        return NextResponse.json({ ...res, message: "تم إقفال الفترة المالية وترحيل صافي النتيجة" });
      }

      return NextResponse.json({ error: `عملية محاسبية غير معروفة: ${action}` }, { status: 400 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ محاسبي غير معروف";
      const status =
        msg.startsWith("FISCAL_PERIOD_CLOSED") ||
        msg.includes("ALREADY_REVERSED") ||
        msg.includes("ALREADY_CLOSED")
          ? 409
          : msg.includes("unbalanced") || msg.includes("negative") || msg.includes("JOURNAL_NEEDS")
            ? 400
            : msg.includes("NOT_FOUND")
              ? 404
              : 500;
      return NextResponse.json({ error: msg }, { status });
    }
  });
}

/** منع تعديل أو حذف القيود المرحَّلة — القاعدة المحاسبية الصارمة */
export async function PATCH(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;
  return NextResponse.json(
    { error: "يُمنع تعديل القيود المحاسبية المرحَّلة مباشرة — استخدم القيد العكسي (action: reverse_journal)" },
    { status: 405 },
  );
}

export async function DELETE(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;
  return NextResponse.json(
    { error: "يُمنع حذف القيود المحاسبية المرحَّلة — استخدم القيد العكسي للحفاظ على سجل المراجعة" },
    { status: 405 },
  );
}
