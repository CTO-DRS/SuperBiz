import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { postJournal, ACCOUNTS } from "@/lib/journal";
import { assertPeriodOpen } from "@/lib/erp/accounting";
import { consumeStock } from "@/lib/erp/inventory";
import { sarToQirsh } from "@/lib/money";
import { buildZatcaQrBase64 } from "@/lib/zatca";
import { parseJsonWith, syncBatchSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "dashboard:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;

  const logs = await db.syncLog.findMany({
    where: { companyId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return NextResponse.json({ logs });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "sync:run");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;
  await ensureSeed(ctx.companyId);

  const raw = await req.json().catch(() => null);
  const parsed = parseJsonWith(syncBatchSchema, raw);
  if (!parsed.ok) return parsed.res;
  const { deviceId, operations } = parsed.data;

  const results: Array<{
    clientOpId: string;
    opType: string;
    status: "APPLIED" | "DUPLICATE" | "CONFLICT" | "ERROR";
    entityId?: string;
    conflict?: string;
  }> = [];

  for (const op of operations) {
    // 1) Idempotency — منع تكرار أي عملية تمت مزامنتها سابقًا
    const prev = await db.syncLog.findUnique({ where: { clientOpId: op.clientOpId } });
    if (prev) {
      results.push({
        clientOpId: op.clientOpId,
        opType: op.opType,
        status: prev.status === "APPLIED" ? "DUPLICATE" : (prev.status as "CONFLICT" | "ERROR"),
        entityId: prev.entityId ?? undefined,
        conflict: prev.conflictInfo ?? undefined,
      });
      continue;
    }

    try {
      if (op.opType === "SALE") {
        const p = op.payload as {
          partyId?: string | null;
          discount?: number;
          credit?: boolean;
          items?: Array<{ productId?: string | null; desc: string; qty: number; unitPrice: number }>;
        };
        if (!Array.isArray(p.items) || p.items.length === 0) {
          throw new Error("EMPTY_ITEMS");
        }

        const inv = await db.$transaction(async (tx) => {
          const now = op.clientTimestamp ? new Date(op.clientTimestamp) : new Date();
          const periodId = await assertPeriodOpen(tx, ctx.companyId, now);
          const company = await tx.company.findUnique({ where: { id: ctx.companyId } });

          const subtotal = p.items!.reduce((s, it) => s + Math.round(it.qty * it.unitPrice), 0);
          const discount = Math.min(p.discount ?? 0, subtotal);
          const afterDisc = subtotal - discount;
          const taxAmount = Math.round((afterDisc * 15) / 100);
          const total = afterDisc + taxAmount;
          const isCredit = Boolean(p.credit);
          const paid = isCredit ? 0 : total;

          let costTotal = 0;
          const resolved: Array<{
            productId: string | null;
            desc: string;
            qty: number;
            unitPrice: number;
            lineTotal: number;
          }> = [];
          for (const it of p.items!) {
            if (it.productId) {
              const c = await consumeStock(tx, {
                companyId: ctx.companyId,
                warehouseId: ctx.warehouseId,
                productId: it.productId,
                qty: it.qty,
                type: "OUT",
                refType: "OFFLINE_SYNC",
                refId: op.clientOpId,
                createdBy: ctx.actor,
              });
              costTotal += c.totalCost;
            }
            resolved.push({
              productId: it.productId && it.productId.trim() ? it.productId : null,
              desc: it.desc,
              qty: it.qty,
              unitPrice: it.unitPrice,
              lineTotal: Math.round(it.qty * it.unitPrice),
            });
          }

          const count = await tx.invoice.count({ where: { companyId: ctx.companyId } });
          const number = `OFF-${Date.now().toString(36).slice(-4).toUpperCase()}-${String(count + 1).padStart(4, "0")}`;
          const qr = buildZatcaQrBase64({
            seller: {
              name: company?.name ?? "SuperBiz",
              vat: company?.taxNumber ?? "310123456700003",
            },
            date: now,
            totalQirsh: total,
            vatQirsh: taxAmount,
          });

          const created = await tx.invoice.create({
            data: {
              companyId: ctx.companyId,
              branchId: ctx.branchId,
              warehouseId: ctx.warehouseId,
              number,
              type: "SALE",
              partyId: p.partyId ?? null,
              date: now,
              subtotal: afterDisc,
              discount,
              taxRate: 15,
              taxAmount,
              total,
              paid,
              costTotal,
              credit: isCredit,
              status: paid >= total ? "PAID" : "UNPAID",
              zatcaQr: qr,
              createdBy: ctx.actor,
              items: { create: resolved },
            },
          });

          const lines = [
            { account: isCredit ? ACCOUNTS.AR : ACCOUNTS.CASH, debit: total, credit: 0, partyId: created.partyId },
            { account: ACCOUNTS.SALES, debit: 0, credit: afterDisc },
            ...(taxAmount > 0 ? [{ account: ACCOUNTS.VAT, debit: 0, credit: taxAmount }] : []),
            ...(costTotal > 0
              ? [
                  { account: ACCOUNTS.COGS, debit: costTotal, credit: 0 },
                  { account: ACCOUNTS.INVENTORY, debit: 0, credit: costTotal },
                ]
              : []),
          ];
          await postJournal(tx, {
            companyId: ctx.companyId,
            periodId,
            date: now,
            memo: `مزامنة فاتورة Offline ${number}`,
            refType: "OFFLINE_SYNC",
            refId: created.id,
            createdBy: ctx.actor,
            lines,
          });
          return created;
        });

        await db.syncLog.create({
          data: {
            companyId: ctx.companyId,
            deviceId,
            clientOpId: op.clientOpId,
            opType: "SALE",
            status: "APPLIED",
            entityId: inv.id,
            createdBy: ctx.actor,
          },
        });
        results.push({ clientOpId: op.clientOpId, opType: "SALE", status: "APPLIED", entityId: inv.id });
      } else if (op.opType === "EXPENSE") {
        const p = op.payload as { title?: string; category?: string; amount?: number };
        if (!p.title || !p.amount || p.amount <= 0) throw new Error("INVALID_EXPENSE_PAYLOAD");
        const amountQirsh = sarToQirsh(p.amount);

        const exp = await db.$transaction(async (tx) => {
          const now = op.clientTimestamp ? new Date(op.clientTimestamp) : new Date();
          const periodId = await assertPeriodOpen(tx, ctx.companyId, now);
          const created = await tx.expense.create({
            data: {
              companyId: ctx.companyId,
              branchId: ctx.branchId,
              title: p.title!.slice(0, 120),
              category: (p.category ?? "عام").slice(0, 40),
              amount: amountQirsh,
              date: now,
              createdBy: ctx.actor,
            },
          });
          await postJournal(tx, {
            companyId: ctx.companyId,
            periodId,
            date: now,
            memo: `مزامنة مصروف Offline: ${created.title}`,
            refType: "EXPENSE",
            refId: created.id,
            createdBy: ctx.actor,
            lines: [
              { account: ACCOUNTS.EXPENSES, debit: amountQirsh, credit: 0 },
              { account: ACCOUNTS.CASH, debit: 0, credit: amountQirsh },
            ],
          });
          return created;
        });

        await db.syncLog.create({
          data: {
            companyId: ctx.companyId,
            deviceId,
            clientOpId: op.clientOpId,
            opType: "EXPENSE",
            status: "APPLIED",
            entityId: exp.id,
            createdBy: ctx.actor,
          },
        });
        results.push({ clientOpId: op.clientOpId, opType: "EXPENSE", status: "APPLIED", entityId: exp.id });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "SYNC_ERROR";
      const isConflict = msg.startsWith("INSUFFICIENT_STOCK") || msg.startsWith("FISCAL_PERIOD_CLOSED");
      const status = isConflict ? "CONFLICT" : "ERROR";
      await db.syncLog.create({
        data: {
          companyId: ctx.companyId,
          deviceId,
          clientOpId: op.clientOpId,
          opType: op.opType,
          status,
          conflictInfo: msg,
          createdBy: ctx.actor,
        },
      });
      results.push({
        clientOpId: op.clientOpId,
        opType: op.opType,
        status,
        conflict: msg,
      });
    }
  }

  return NextResponse.json({
    deviceId,
    applied: results.filter((r) => r.status === "APPLIED").length,
    duplicates: results.filter((r) => r.status === "DUPLICATE").length,
    conflicts: results.filter((r) => r.status === "CONFLICT").length,
    errors: results.filter((r) => r.status === "ERROR").length,
    results,
  });
}
