import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { postStrictJournal } from "@/lib/erp/accounting";
import { ACCOUNTS } from "@/lib/journal";
import { parseJsonWith, posShiftOpenSchema, posShiftCloseSchema, heldCartSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "pos:operate");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const [shifts, heldCarts] = await Promise.all([
    db.posShift.findMany({ where: { companyId }, orderBy: { openedAt: "desc" }, take: 30 }),
    db.posHeldCart.findMany({ where: { companyId }, orderBy: { createdAt: "desc" }, take: 30 }),
  ]);

  const activeShift = shifts.find((s) => s.status === "OPEN") ?? null;
  return NextResponse.json({ activeShift, shifts, heldCarts });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "";

  const perm = action === "open_shift" || action === "close_shift" ? "pos:shift" : "pos:operate";
  const auth = await authorize(req, perm);
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  return withIdempotency(req, ctx.companyId, `POST:/api/pos:${action}`, async () => {
    await ensureSeed(ctx.companyId);

    try {
      if (action === "open_shift") {
        const parsed = parseJsonWith(posShiftOpenSchema, raw);
        if (!parsed.ok) return parsed.res;
        const alreadyOpen = await db.posShift.findFirst({
          where: { companyId: ctx.companyId, status: "OPEN", cashierName: ctx.actor },
        });
        if (alreadyOpen) {
          return NextResponse.json({ error: "توجد وردية مفتوحة بالفعل لهذا الكاشير", shift: alreadyOpen }, { status: 409 });
        }
        const shift = await db.posShift.create({
          data: {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            treasuryId: parsed.data.treasuryId ?? null,
            userId: ctx.userId,
            cashierName: ctx.actor,
            openingCash: parsed.data.openingCash,
            status: "OPEN",
          },
        });
        await recordAudit(db, {
          companyId: ctx.companyId,
          userId: ctx.userId,
          actor: ctx.actor,
          actorRole: ctx.role,
          action: "POS_OPEN_SHIFT",
          entityType: "PosShift",
          entityId: shift.id,
          after: { openingCash: shift.openingCash },
          ip: ctx.ip,
        });
        return NextResponse.json({ shift, message: "تم فتح وردية الكاشير" }, { status: 201 });
      }

      if (action === "close_shift") {
        const parsed = parseJsonWith(posShiftCloseSchema, raw);
        if (!parsed.ok) return parsed.res;
        const shift = await db.posShift.findFirst({
          where: { id: parsed.data.shiftId, companyId: ctx.companyId },
        });
        if (!shift) return NextResponse.json({ error: "الوردية غير موجودة" }, { status: 404 });
        if (shift.status === "CLOSED") return NextResponse.json({ error: "الوردية مغلقة مسبقًا" }, { status: 409 });

        const closed = await db.$transaction(async (tx) => {
          const shiftInvoices = await tx.invoice.findMany({
            where: { companyId: ctx.companyId, shiftId: shift.id, status: { not: "VOID" } },
            select: { type: true, total: true, paid: true, paymentSplitsJson: true },
          });

          let cashSales = 0;
          let returnsTotal = 0;
          let salesTotal = 0;
          let salesCount = 0;

          for (const inv of shiftInvoices) {
            if (inv.type === "RETURN" || inv.type === "CREDIT_NOTE") {
              returnsTotal += inv.paid;
              continue;
            }
            salesCount += 1;
            salesTotal += inv.total;
            if (inv.paymentSplitsJson) {
              try {
                const splits = JSON.parse(inv.paymentSplitsJson) as Array<{ method: string; amount: number }>;
                for (const sp of splits) {
                  if (sp.method === "CASH") cashSales += sp.amount;
                }
              } catch {
                cashSales += inv.paid;
              }
            } else {
              cashSales += inv.paid;
            }
          }

          const expectedCash = shift.openingCash + cashSales - returnsTotal;
          const variance = parsed.data.actualCash - expectedCash; // + زيادة | - عجز

          if (variance !== 0) {
            const absDiff = Math.abs(variance);
            await postStrictJournal(tx, {
              companyId: ctx.companyId,
              branchId: shift.branchId,
              date: new Date(),
              memo: `${variance > 0 ? "زيادة صندوق" : "عجز صندوق"} عند إغلاق وردية ${shift.cashierName}`,
              refType: "POS_SHIFT",
              refId: shift.id,
              actor: ctx.actor,
              actorRole: ctx.role,
              userId: ctx.userId,
              lines:
                variance > 0
                  ? [
                      { account: ACCOUNTS.CASH, debit: absDiff, credit: 0 },
                      { account: ACCOUNTS.OTHER_INCOME, debit: 0, credit: absDiff },
                    ]
                  : [
                      { account: ACCOUNTS.CASH_VARIANCE, debit: absDiff, credit: 0 },
                      { account: ACCOUNTS.CASH, debit: 0, credit: absDiff },
                    ],
            });
          }

          const updated = await tx.posShift.update({
            where: { id: shift.id },
            data: {
              closedAt: new Date(),
              expectedCash,
              actualCash: parsed.data.actualCash,
              variance,
              salesCount,
              salesTotal,
              status: "CLOSED",
              note: parsed.data.note ?? null,
            },
          });

          await recordAudit(tx, {
            companyId: ctx.companyId,
            userId: ctx.userId,
            actor: ctx.actor,
            actorRole: ctx.role,
            action: "POS_CLOSE_SHIFT",
            entityType: "PosShift",
            entityId: shift.id,
            after: { expectedCash, actualCash: parsed.data.actualCash, variance },
            ip: ctx.ip,
          });
          return updated;
        });

        return NextResponse.json({ shift: closed, message: "تم إغلاق الوردية وتسوية الصندوق" });
      }

      if (action === "hold_cart") {
        const parsed = parseJsonWith(heldCartSchema, raw);
        if (!parsed.ok) return parsed.res;
        const held = await db.posHeldCart.create({
          data: {
            companyId: ctx.companyId,
            branchId: ctx.branchId,
            userId: ctx.userId,
            label: parsed.data.label,
            partyId: parsed.data.partyId ?? null,
            itemsJson: JSON.stringify(parsed.data.items),
            discount: parsed.data.discount ?? 0,
            note: parsed.data.note ?? null,
          },
        });
        return NextResponse.json({ heldCart: held, message: "تم تعليق الفاتورة" }, { status: 201 });
      }

      if (action === "release_cart") {
        const id = raw && typeof raw === "object" && "id" in raw ? String(raw.id) : "";
        if (!id) return NextResponse.json({ error: "معرف الفاتورة المعلقة مطلوب" }, { status: 400 });
        await db.posHeldCart.deleteMany({ where: { id, companyId: ctx.companyId } });
        return NextResponse.json({ ok: true });
      }

      return NextResponse.json({ error: `إجراء POS غير معروف: ${action}` }, { status: 400 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ في نقطة البيع";
      const status = msg.startsWith("FISCAL_PERIOD_CLOSED") ? 409 : 400;
      return NextResponse.json({ error: msg }, { status });
    }
  });
}
