import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { postStrictJournal } from "@/lib/erp/accounting";
import { ACCOUNTS } from "@/lib/journal";
import { parseJsonWith, fixedAssetCreateSchema, depreciationRunSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "assets:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const assets = await db.fixedAsset.findMany({ where: { companyId }, orderBy: { code: "asc" } });
  const enriched = assets.map((a) => ({
    ...a,
    netBookValue: Math.max(a.salvageValue, a.purchaseCost - a.accumulatedDepreciation),
    monthlyDepr: Math.round((a.purchaseCost - a.salvageValue) / Math.max(1, a.usefulLifeMonths)),
  }));
  return NextResponse.json({ assets: enriched });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "assets:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "create_asset";

  return withIdempotency(req, ctx.companyId, `POST:/api/assets:${action}`, async () => {
    await ensureSeed(ctx.companyId);

    try {
      if (action === "create_asset") {
        const parsed = parseJsonWith(fixedAssetCreateSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;
        const salvage = b.salvageValue ?? 0;
        if (salvage > b.purchaseCost) {
          return NextResponse.json({ error: "القيمة التخريدية لا يمكن أن تتجاوز تكلفة الاقتناء" }, { status: 400 });
        }

        const asset = await db.$transaction(async (tx) => {
          const acqDate = b.purchaseDate ? new Date(b.purchaseDate) : new Date();
          const created = await tx.fixedAsset.create({
            data: {
              companyId: ctx.companyId,
              branchId: ctx.branchId,
              code: b.code,
              name: b.name,
              category: b.category ?? "معدات",
              purchaseDate: acqDate,
              purchaseCost: b.purchaseCost,
              salvageValue: salvage,
              usefulLifeMonths: b.usefulLifeMonths,
              assetAccount: ACCOUNTS.FIXED_ASSETS,
              accumDepAccount: ACCOUNTS.ACCUM_DEP,
              depExpAccount: ACCOUNTS.DEP_EXP,
            },
          });

          if (b.postAcquisitionJournal) {
            const payAcc = b.paymentAccount || ACCOUNTS.BANK;
            await postStrictJournal(tx, {
              companyId: ctx.companyId,
              branchId: ctx.branchId,
              date: acqDate,
              memo: `اقتناء أصل ثابت: ${created.name} (${created.code})`,
              refType: "FIXED_ASSET",
              refId: created.id,
              actor: ctx.actor,
              actorRole: ctx.role,
              userId: ctx.userId,
              lines: [
                { account: ACCOUNTS.FIXED_ASSETS, debit: b.purchaseCost, credit: 0 },
                { account: payAcc, debit: 0, credit: b.purchaseCost },
              ],
            });
          }

          await recordAudit(tx, {
            companyId: ctx.companyId,
            userId: ctx.userId,
            actor: ctx.actor,
            actorRole: ctx.role,
            action: "CREATE_FIXED_ASSET",
            entityType: "FixedAsset",
            entityId: created.id,
            after: { code: created.code, name: created.name, purchaseCost: created.purchaseCost },
            ip: ctx.ip,
          });
          return created;
        });

        return NextResponse.json({ asset, message: `تم تسجيل الأصل ${asset.code}` }, { status: 201 });
      }

      if (action === "run_depreciation") {
        const parsed = parseJsonWith(depreciationRunSchema, raw);
        if (!parsed.ok) return parsed.res;
        const b = parsed.data;

        const result = await db.$transaction(async (tx) => {
          const targets = await tx.fixedAsset.findMany({
            where: {
              companyId: ctx.companyId,
              status: "ACTIVE",
              ...(b.assetId ? { id: b.assetId } : {}),
            },
          });

          let totalDepr = 0;
          const processed: Array<{ code: string; name: string; amount: number }> = [];

          for (const a of targets) {
            const depreciable = a.purchaseCost - a.salvageValue;
            const remaining = depreciable - a.accumulatedDepreciation;
            if (remaining <= 0) continue;
            const monthly = Math.round(depreciable / Math.max(1, a.usefulLifeMonths));
            const amount = Math.min(remaining, monthly * b.months);
            if (amount <= 0) continue;

            const newAccum = a.accumulatedDepreciation + amount;
            await tx.fixedAsset.update({
              where: { id: a.id },
              data: {
                accumulatedDepreciation: newAccum,
                lastDepreciatedAt: new Date(),
                status: newAccum >= depreciable ? "FULLY_DEPRECIATED" : "ACTIVE",
              },
            });
            totalDepr += amount;
            processed.push({ code: a.code, name: a.name, amount });
          }

          let journalId: string | null = null;
          if (totalDepr > 0) {
            const je = await postStrictJournal(tx, {
              companyId: ctx.companyId,
              branchId: ctx.branchId,
              date: new Date(),
              memo: `قيد إهلاك الأصول الثابتة (${processed.length} أصل × ${b.months} شهر)`,
              refType: "DEPRECIATION",
              actor: ctx.actor,
              actorRole: ctx.role,
              userId: ctx.userId,
              lines: [
                { account: ACCOUNTS.DEP_EXP, debit: totalDepr, credit: 0 },
                { account: ACCOUNTS.ACCUM_DEP, debit: 0, credit: totalDepr },
              ],
            });
            journalId = je.id;
          }

          await recordAudit(tx, {
            companyId: ctx.companyId,
            userId: ctx.userId,
            actor: ctx.actor,
            actorRole: ctx.role,
            action: "RUN_DEPRECIATION",
            entityType: "FixedAsset",
            after: { totalDepr, count: processed.length, journalId },
            ip: ctx.ip,
          });

          return { totalDepr, processed, journalId };
        });

        return NextResponse.json({ ...result, message: `تم احتساب وترحيل الإهلاك (${result.processed.length} أصل)` });
      }

      return NextResponse.json({ error: `إجراء أصول غير معروف: ${action}` }, { status: 400 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "خطأ أصول ثابتة";
      const status = msg.startsWith("FISCAL_PERIOD_CLOSED") ? 409 : 400;
      return NextResponse.json({ error: msg }, { status });
    }
  });
}
