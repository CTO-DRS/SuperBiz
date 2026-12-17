import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { postStrictJournal } from "@/lib/erp/accounting";
import { ACCOUNTS } from "@/lib/journal";
import {
  parseJsonWith,
  treasuryAccountSchema,
  treasuryVoucherSchema,
  bankReconcileSchema,
} from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "treasury:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const [accounts, vouchers, reconciliations] = await Promise.all([
    db.treasuryAccount.findMany({ where: { companyId, active: true }, orderBy: { code: "asc" } }),
    db.treasuryVoucher.findMany({ where: { companyId }, orderBy: { date: "desc" }, take: 100 }),
    db.bankReconciliation.findMany({ where: { companyId }, orderBy: { statementDate: "desc" }, take: 30 }),
  ]);

  const codes = [...new Set(accounts.map((a) => a.accountCode))];
  const glLines = codes.length
    ? await db.journalLine.groupBy({
        by: ["account"],
        where: { account: { in: codes }, entry: { companyId } },
        _sum: { debit: true, credit: true },
      })
    : [];
  const balMap = new Map(glLines.map((g) => [g.account, (g._sum.debit ?? 0) - (g._sum.credit ?? 0)]));
  const accById = new Map(accounts.map((a) => [a.id, a]));

  const enriched = accounts.map((a) => ({
    ...a,
    ledgerBalance: balMap.get(a.accountCode) ?? 0,
  }));

  return NextResponse.json({
    accounts: enriched,
    vouchers: vouchers.map((v) => ({
      ...v,
      treasuryName: accById.get(v.treasuryId)?.name ?? v.treasuryId,
      targetTreasuryName: v.targetTreasuryId ? (accById.get(v.targetTreasuryId)?.name ?? null) : null,
    })),
    reconciliations,
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "voucher";

  const auth = await authorize(req, action === "reconcile" ? "treasury:reconcile" : "treasury:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  return withIdempotency(req, ctx.companyId, `POST:/api/treasury:${action}`, async () => {
    await ensureSeed(ctx.companyId);

    try {
      if (action === "create_account") {
        const parsed = parseJsonWith(treasuryAccountSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;
        const acc = await db.treasuryAccount.create({
          data: {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            code: b.code,
            name: b.name,
            kind: b.kind,
            accountCode: b.accountCode ?? (b.kind === "BANK" ? ACCOUNTS.BANK : ACCOUNTS.CASH),
            currency: b.currency ?? "SAR",
            bankName: b.bankName ?? null,
            iban: b.iban ?? null,
          },
        });
        await recordAudit(db, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: "CREATE_TREASURY_ACCOUNT",
          entityType: "TreasuryAccount",
          entityId: acc.id,
          after: { code: acc.code, name: acc.name, kind: acc.kind },
          ip: ctx.ip,
        });
        return NextResponse.json({ account: acc }, { status: 201 });
      }

      if (action === "reconcile") {
        const parsed = parseJsonWith(bankReconcileSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;

        const tAcc = await db.treasuryAccount.findFirst({ where: { id: b.treasuryId, companyId: ctx.companyId } });
        if (!tAcc) return NextResponse.json({ error: "الحساب البنكي/الخزينة غير موجود" }, { status: 404 });

        const glAgg = await db.journalLine.aggregate({
          where: { account: tAcc.accountCode, entry: { companyId: ctx.companyId } },
          _sum: { debit: true, credit: true },
        });
        const bookBalance = (glAgg._sum.debit ?? 0) - (glAgg._sum.credit ?? 0);
        const difference = b.statementBalance - bookBalance;

        const rec = await db.$transaction(async (tx) => {
          if (b.matchedIds && b.matchedIds.length > 0) {
            await tx.treasuryVoucher.updateMany({
              where: { id: { in: b.matchedIds }, companyId: ctx.companyId },
              data: { reconciled: true },
            });
          }
          const created = await tx.bankReconciliation.create({
            data: {
              companyId: ctx.companyId,
              treasuryId: tAcc.id,
              statementDate: b.statementDate ? new Date(b.statementDate) : new Date(),
              statementBalance: b.statementBalance,
              bookBalance,
              difference,
              matchedIdsJson: b.matchedIds ? JSON.stringify(b.matchedIds) : null,
              status: difference === 0 ? "RECONCILED" : "DRAFT",
              note: b.note ?? null,
              createdBy: ctx.actor,
            },
          });
          await recordAudit(tx, {
            companyId: ctx.companyId,
            userId: ctx.userId,
            actor: ctx.actor,
            actorRole: ctx.role,
            action: "BANK_RECONCILE",
            entityType: "BankReconciliation",
            entityId: created.id,
            after: { statementBalance: b.statementBalance, bookBalance, difference },
            ip: ctx.ip,
          });
          return created;
        });

        return NextResponse.json({ reconciliation: rec }, { status: 201 });
      }

      const parsed = parseJsonWith(treasuryVoucherSchema, raw);
      if (!parsed.ok) return parsed.res;
      const b = parsed.data;

      const src = await db.treasuryAccount.findFirst({ where: { id: b.treasuryId, companyId: ctx.companyId } });
      if (!src) return NextResponse.json({ error: "الخزينة/البنك غير موجود" }, { status: 404 });

      let target: { id: string; accountCode: string; name: string } | null = null;
      if (b.kind === "TRANSFER") {
        if (!b.targetTreasuryId || b.targetTreasuryId === b.treasuryId) {
          return NextResponse.json({ error: "اختر خزينة/بنك وجهة مختلفًا للتحويل" }, { status: 400 });
        }
        target = await db.treasuryAccount.findFirst({
          where: { id: b.targetTreasuryId, companyId: ctx.companyId },
          select: { id: true, accountCode: true, name: true },
        });
        if (!target) return NextResponse.json({ error: "خزينة الوجهة غير موجودة" }, { status: 404 });
      }

      const voucher = await db.$transaction(async (tx) => {
        const count = await tx.treasuryVoucher.count({ where: { companyId: ctx.companyId } });
        const prefix = b.kind === "RECEIPT" ? "RV" : b.kind === "PAYMENT" ? "PV" : "TV";
        const voucherNo = `${prefix}-${Date.now().toString(36).slice(-4).toUpperCase()}-${String(count + 1).padStart(4, "0")}`;
        const now = new Date();

        const counterAcc =
          b.counterAccount || (b.kind === "RECEIPT" ? ACCOUNTS.AR : b.kind === "PAYMENT" ? ACCOUNTS.AP : target!.accountCode);
        const lines =
          b.kind === "RECEIPT"
            ? [
                { account: src.accountCode, debit: b.amount, credit: 0 },
                { account: counterAcc, debit: 0, credit: b.amount, partyId: b.partyId ?? null },
              ]
            : b.kind === "PAYMENT"
              ? [
                  { account: counterAcc, debit: b.amount, credit: 0, partyId: b.partyId ?? null },
                  { account: src.accountCode, debit: 0, credit: b.amount },
                ]
              : [
                  { account: target!.accountCode, debit: b.amount, credit: 0 },
                  { account: src.accountCode, debit: 0, credit: b.amount },
                ];

        const je = await postStrictJournal(tx, {
          companyId: ctx.companyId,
          branchId: ctx.branchId,
          date: now,
          memo: `${b.kind === "RECEIPT" ? "سند قبض" : b.kind === "PAYMENT" ? "سند صرف" : "تحويل خزينة"} ${voucherNo}${b.memo ? ` — ${b.memo}` : ""}`,
          refType: "TREASURY",
          refId: voucherNo,
          lines,
          actor: ctx.actor,
          actorRole: ctx.role,
          userId: ctx.userId,
        });

        const created = await tx.treasuryVoucher.create({
          data: {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            voucherNo,
            kind: b.kind,
            treasuryId: src.id,
            targetTreasuryId: target?.id ?? null,
            partyId: b.partyId ?? null,
            counterAccount: counterAcc,
            amount: b.amount,
            date: now,
            memo: b.memo ?? null,
            journalEntryId: je.id,
            createdBy: ctx.actor,
          },
        });

        await recordAudit(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: `TREASURY_${b.kind}`,
          entityType: "TreasuryVoucher",
          entityId: created.id,
          after: { voucherNo, amount: b.amount, journalEntryId: je.id },
          ip: ctx.ip,
        });
        return created;
      });

      return NextResponse.json({ voucher, message: `تم ترحيل السند ${voucher.voucherNo}` }, { status: 201 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ خزينة";
      const status = msg.startsWith("FISCAL_PERIOD_CLOSED") ? 409 : 400;
      return NextResponse.json({ error: msg }, { status });
    }
  });
}
