import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { postJournal, ACCOUNTS } from "@/lib/journal";
import { parseJsonWith, paymentCreateSchema } from "@/lib/schemas";
import { qirshToNumber } from "@/lib/money";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { assertPeriodOpen } from "@/lib/erp/accounting";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "treasury:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const payments = await db.payment.findMany({
    where: { companyId },
    orderBy: { date: "desc" },
    take: 150,
    include: {
      party: { select: { name: true } },
      invoice: { select: { number: true, type: true } },
    },
  });
  return NextResponse.json({ payments });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "sales:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  return withIdempotency(req, ctx.companyId, "POST:/api/payments", async () => {
    await ensureSeed(ctx.companyId);
    const raw = await req.json().catch(() => null);
    const parsed = parseJsonWith(paymentCreateSchema, raw);
    if (!parsed.ok) return parsed.res;
    const b = parsed.data;
    const invoiceId = b.invoiceId ?? null;
    const partyId = b.partyId ?? null;
    const amount = b.amount;
    const direction = b.direction ?? "IN";

    if (invoiceId) {
      const invoice = await db.invoice.findFirst({ where: { id: invoiceId, companyId: ctx.companyId } });
      if (!invoice) return NextResponse.json({ error: "الفاتورة غير موجودة" }, { status: 404 });
      if (invoice.status === "VOID") return NextResponse.json({ error: "لا سداد على فاتورة ملغاة" }, { status: 409 });
      const remaining = invoice.total - invoice.paid;
      if (remaining <= 0) return NextResponse.json({ error: "الفاتورة مسددة بالكامل" }, { status: 409 });
      if (amount > remaining) {
        return NextResponse.json(
          { error: `المبلغ يتجاوز المتبقي (${qirshToNumber(remaining)} ر.س)` },
          { status: 400 },
        );
      }
    } else if (!partyId) {
      return NextResponse.json({ error: "يتطلب سدادًا مرتبطًا بفاتورة أو طرف" }, { status: 400 });
    }

    try {
      const result = await db.$transaction(async (tx) => {
        const now = new Date();
        const periodId = await assertPeriodOpen(tx, ctx.companyId, now);

        const live = invoiceId
          ? await tx.invoice.findFirst({ where: { id: invoiceId, companyId: ctx.companyId } })
          : null;
        if (invoiceId && !live) throw new Error("الفاتورة غير موجودة أثناء الحفظ");

        const effectiveDirection = live?.type === "PURCHASE" ? "OUT" : direction;
        let cashAccount: string = b.method === "TRANSFER" || b.method === "CARD" ? ACCOUNTS.BANK : ACCOUNTS.CASH;
        if (b.treasuryId) {
          const tAcc = await tx.treasuryAccount.findFirst({
            where: { id: b.treasuryId, companyId: ctx.companyId },
          });
          if (tAcc) cashAccount = tAcc.accountCode;
        }

        const payment = await tx.payment.create({
          data: {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            treasuryId: b.treasuryId ?? null,
            partyId: partyId ?? live?.partyId ?? null,
            invoiceId,
            amount,
            direction: effectiveDirection,
            method: (b.method ?? "CASH").trim().slice(0, 12) || "CASH",
            date: now,
            note: b.note ? String(b.note).slice(0, 200) : null,
            createdBy: ctx.actor,
          },
        });

        if (invoiceId && live) {
          await tx.invoice.update({
            where: { id: invoiceId },
            data: {
              paid: { increment: amount },
              status: live.paid + amount >= live.total ? "PAID" : "PARTIAL",
            },
          });
        }

        if (effectiveDirection === "OUT") {
          await postJournal(tx, {
            companyId: ctx.companyId,
            periodId,
            date: now,
            memo: `سداد مورد${live ? ` — ${live.number}` : ""}`,
            refType: "PAYMENT",
            refId: payment.id,
            createdBy: ctx.actor,
            lines: [
              { account: ACCOUNTS.AP, debit: amount, credit: 0, partyId: payment.partyId },
              { account: cashAccount, debit: 0, credit: amount },
            ],
          });
        } else {
          await postJournal(tx, {
            companyId: ctx.companyId,
            periodId,
            date: now,
            memo: `تحصيل${live ? ` — ${live.number}` : " عام"}`,
            refType: "PAYMENT",
            refId: payment.id,
            createdBy: ctx.actor,
            lines: [
              { account: cashAccount, debit: amount, credit: 0 },
              { account: ACCOUNTS.AR, debit: 0, credit: amount, partyId: payment.partyId },
            ],
          });
        }

        await recordAudit(tx, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: effectiveDirection === "OUT" ? "SUPPLIER_PAYMENT" : "CUSTOMER_COLLECTION",
          entityType: "Payment",
          entityId: payment.id,
          after: { amount, direction: effectiveDirection, invoiceId, partyId: payment.partyId },
          ip: ctx.ip,
        });

        return payment;
      });

      return NextResponse.json({ payment: result, message: `تم تسجيل السداد بمبلغ ${qirshToNumber(amount)} ر.س` }, { status: 201 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ غير معروف";
      const status = msg.startsWith("FISCAL_PERIOD_CLOSED") ? 409 : 500;
      return NextResponse.json({ error: `فشل التحصيل: ${msg}` }, { status });
    }
  });
}
