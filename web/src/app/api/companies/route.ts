import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureCompanyDefaults } from "@/lib/erp/bootstrap";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit } from "@/lib/erp/audit";
import { postStrictJournal } from "@/lib/erp/accounting";
import { ACCOUNTS } from "@/lib/journal";
import {
  parseJsonWith,
  companyCreateSchema,
  branchCreateSchema,
  exchangeRateSchema,
  intercompanyTransferSchema,
} from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "dashboard:read");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;
  await ensureCompanyDefaults(ctx.companyId);

  const [companies, branches, currencies, exchangeRates, intercompany] = await Promise.all([
    ctx.role === "ADMIN" || ctx.role === "CFO"
      ? db.company.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } })
      : db.company.findMany({ where: { id: ctx.companyId, active: true } }),
    db.branch.findMany({ where: { companyId: ctx.companyId, active: true }, orderBy: { code: "asc" } }),
    db.currency.findMany({ orderBy: { code: "asc" } }),
    db.exchangeRate.findMany({ where: { companyId: ctx.companyId }, orderBy: { effectiveDate: "desc" }, take: 50 }),
    db.intercompanyTx.findMany({
      where: { OR: [{ fromCompanyId: ctx.companyId }, { toCompanyId: ctx.companyId }] },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ]);

  return NextResponse.json({
    activeCompanyId: ctx.companyId,
    companies,
    branches,
    currencies,
    exchangeRates,
    intercompany,
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "admin:companies");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "create_company";

  try {
    if (action === "create_company") {
      const parsed = parseJsonWith(companyCreateSchema, raw);
      if (!parsed.ok) return parsed.res;
      const b = parsed.data;
      const exists = await db.company.findUnique({ where: { code: b.code } });
      if (exists) return NextResponse.json({ error: `رمز الشركة مستخدم مسبقًا: ${b.code}` }, { status: 409 });

      const company = await db.company.create({
        data: {
          code: b.code,
          name: b.name,
          nameEn: b.nameEn ?? null,
          taxNumber: b.taxNumber ?? null,
          crNumber: b.crNumber ?? null,
          city: b.city ?? "الرياض",
          street: b.street ?? null,
          baseCurrency: b.baseCurrency ?? "SAR",
          inventoryMethod: b.inventoryMethod ?? "WEIGHTED_AVERAGE",
        },
      });
      await ensureCompanyDefaults(company.id);

      await recordAudit(db, {
        companyId: company.id,
        userId: ctx.userId,
        actor: ctx.actor,
        actorRole: ctx.role,
        action: "CREATE_COMPANY",
        entityType: "Company",
        entityId: company.id,
        after: { code: company.code, name: company.name, inventoryMethod: company.inventoryMethod },
        ip: ctx.ip,
      });

      return NextResponse.json({ company, message: `تم إنشاء وتأسيس الشركة ${company.name}` }, { status: 201 });
    }

    if (action === "create_branch") {
      const parsed = parseJsonWith(branchCreateSchema, raw);
      if (!parsed.ok) return parsed.res;
      const branch = await db.branch.create({
        data: {
          companyId: ctx.companyId,
          code: parsed.data.code,
          name: parsed.data.name,
          address: parsed.data.address ?? null,
          phone: parsed.data.phone ?? null,
        },
      });
      return NextResponse.json({ branch }, { status: 201 });
    }

    if (action === "set_exchange_rate") {
      const parsed = parseJsonWith(exchangeRateSchema, raw);
      if (!parsed.ok) return parsed.res;
      const b = parsed.data;
      const rate = await db.exchangeRate.create({
        data: {
          companyId: ctx.companyId,
          fromCode: b.fromCode.toUpperCase(),
          toCode: b.toCode.toUpperCase(),
          rateMicros: b.rateMicros,
        },
      });
      return NextResponse.json({ exchangeRate: rate }, { status: 201 });
    }

    if (action === "intercompany_transfer") {
      const parsed = parseJsonWith(intercompanyTransferSchema, raw);
      if (!parsed.ok) return parsed.res;
      const b = parsed.data;
      if (b.fromCompanyId === b.toCompanyId) {
        return NextResponse.json({ error: "يجب اختيار شركتين مختلفتين للتحويل بين الشركات" }, { status: 400 });
      }
      await Promise.all([ensureCompanyDefaults(b.fromCompanyId), ensureCompanyDefaults(b.toCompanyId)]);

      const transfer = await db.$transaction(async (tx) => {
        const now = new Date();
        const fromJe = await postStrictJournal(tx, {
          companyId: b.fromCompanyId,
          date: now,
          memo: `تحويل بين الشركات إلى ${b.toCompanyId} — ${b.memo}`,
          refType: "INTERCOMPANY",
          actor: ctx.actor,
          actorRole: ctx.role,
          userId: ctx.userId,
          lines: [
            { account: ACCOUNTS.IC_AR, debit: b.amount, credit: 0 },
            { account: ACCOUNTS.BANK, debit: 0, credit: b.amount },
          ],
        });
        const toJe = await postStrictJournal(tx, {
          companyId: b.toCompanyId,
          date: now,
          memo: `تحويل بين الشركات من ${b.fromCompanyId} — ${b.memo}`,
          refType: "INTERCOMPANY",
          actor: ctx.actor,
          actorRole: ctx.role,
          userId: ctx.userId,
          lines: [
            { account: ACCOUNTS.BANK, debit: b.amount, credit: 0 },
            { account: ACCOUNTS.IC_AP, debit: 0, credit: b.amount },
          ],
        });

        return tx.intercompanyTx.create({
          data: {
            fromCompanyId: b.fromCompanyId,
            toCompanyId: b.toCompanyId,
            amount: b.amount,
            currency: b.currency ?? "SAR",
            memo: b.memo,
            fromJournalId: fromJe.id,
            toJournalId: toJe.id,
            createdBy: ctx.actor,
          },
        });
      });

      return NextResponse.json({ transfer, message: "تم ترحيل قيد التحويل بين الشركتين بنجاح" }, { status: 201 });
    }

    return NextResponse.json({ error: `إجراء غير معروف: ${action}` }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "خطأ غير معروف" }, { status: 400 });
  }
}
