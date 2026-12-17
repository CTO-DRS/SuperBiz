import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { postJournal, ACCOUNTS } from "@/lib/journal";
import { expenseCreateSchema, parseJsonWith } from "@/lib/schemas";
import { qirshToNumber, sarToQirsh } from "@/lib/money";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { assertPeriodOpen } from "@/lib/erp/accounting";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "expenses:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const month = req.nextUrl.searchParams.get("month");
  const now = new Date();
  const start = month ? new Date(`${month}-01T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(start);
  end.setMonth(end.getMonth() + 1);

  const rows = await db.expense.findMany({
    where: { companyId, date: { gte: start, lt: end } },
    orderBy: { date: "desc" },
  });
  const total = rows.reduce((s, e) => s + e.amount, 0);
  const byCategory = new Map<string, number>();
  for (const e of rows) byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + e.amount);

  return NextResponse.json({
    expenses: rows,
    total,
    totalNum: qirshToNumber(total),
    byCategory: [...byCategory.entries()]
      .map(([category, amount]) => ({ category, amount, amountNum: qirshToNumber(amount) }))
      .sort((a, b) => b.amount - a.amount),
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "expenses:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  return withIdempotency(req, ctx.companyId, "POST:/api/expenses", async () => {
    await ensureSeed(ctx.companyId);
    const raw = await req.json().catch(() => null);
    const parsed = parseJsonWith(expenseCreateSchema, raw);
    if (!parsed.ok) return parsed.res;
    const b = parsed.data;
    const title = b.title.trim();
    const amount = sarToQirsh(b.amount);

    try {
      const expense = await db.$transaction(async (tx) => {
        const now = new Date();
        const periodId = await assertPeriodOpen(tx, ctx.companyId, now);

        let cashAccount: string = ACCOUNTS.CASH;
        if (b.treasuryId) {
          const tAcc = await tx.treasuryAccount.findFirst({
            where: { id: b.treasuryId, companyId: ctx.companyId },
          });
          if (tAcc) cashAccount = tAcc.accountCode;
        }
        const expAccount = b.accountCode?.trim() || ACCOUNTS.EXPENSES;

        const created = await tx.expense.create({
          data: {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            treasuryId: b.treasuryId ?? null,
            costCenterId: b.costCenterId ?? null,
            accountCode: expAccount,
            title: title.slice(0, 120),
            category: (b.category ?? "عام").trim().slice(0, 40) || "عام",
            amount,
            date: now,
            note: b.note ? String(b.note).slice(0, 200) : null,
            createdBy: ctx.actor,
          },
        });

        await postJournal(tx, {
          companyId: ctx.companyId,
          periodId,
          date: now,
          memo: `مصروف: ${created.title}`,
          refType: "EXPENSE",
          refId: created.id,
          createdBy: ctx.actor,
          lines: [
            { account: expAccount, debit: amount, credit: 0, costCenterId: b.costCenterId ?? null },
            { account: cashAccount, debit: 0, credit: amount },
          ],
        });

        await recordAudit(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: "CREATE_EXPENSE",
          entityType: "Expense",
          entityId: created.id,
          after: { title: created.title, amount, category: created.category },
          ip: ctx.ip,
        });
        return created;
      });
      return NextResponse.json({ expense, message: "أُضيف المصروف وقُيد" }, { status: 201 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ غير معروف";
      const status = msg.startsWith("FISCAL_PERIOD_CLOSED") ? 409 : 500;
      return NextResponse.json({ error: `فشل الحفظ: ${msg}` }, { status });
    }
  });
}
