import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit, withIdempotency } from "@/lib/erp/audit";
import { parseJsonWith, commercialDocCreateSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";

const PREFIX: Record<string, string> = {
  QUOTATION: "QT",
  SALES_ORDER: "SO",
  PURCHASE_REQUEST: "PR",
  PURCHASE_ORDER: "PO",
};

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "sales:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const kind = req.nextUrl.searchParams.get("kind") || undefined;
  const docs = await db.commercialDoc.findMany({
    where: { companyId, ...(kind ? { kind } : {}) },
    orderBy: { date: "desc" },
    take: 100,
  });

  const partyIds = [...new Set(docs.map((d) => d.partyId).filter((x): x is string => Boolean(x)))];
  const parties = partyIds.length
    ? await db.party.findMany({ where: { id: { in: partyIds } }, select: { id: true, name: true } })
    : [];
  const partyMap = new Map(parties.map((p) => [p.id, p.name]));

  return NextResponse.json({
    documents: docs.map((d) => ({
      ...d,
      partyName: d.partyId ? (partyMap.get(d.partyId) ?? null) : null,
    })),
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "create";

  const isPurchase =
    raw &&
    typeof raw === "object" &&
    "kind" in raw &&
    (raw.kind === "PURCHASE_REQUEST" || raw.kind === "PURCHASE_ORDER");
  const auth = await authorize(req, isPurchase ? "purchasing:write" : "sales:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  return withIdempotency(req, ctx.companyId, `POST:/api/commercial:${action}`, async () => {
    await ensureSeed(ctx.companyId);

    if (action === "update_status") {
      const id = raw && typeof raw === "object" && "id" in raw ? String(raw.id) : "";
      const status = raw && typeof raw === "object" && "status" in raw ? String(raw.status) : "";
      const convertedInvoiceId =
        raw && typeof raw === "object" && "convertedInvoiceId" in raw && raw.convertedInvoiceId
          ? String(raw.convertedInvoiceId)
          : undefined;
      if (!id || !["DRAFT", "OPEN", "APPROVED", "CONVERTED", "CANCELLED"].includes(status)) {
        return NextResponse.json({ error: "بيانات تحديث الحالة غير صالحة" }, { status: 400 });
      }
      const existing = await db.commercialDoc.findFirst({ where: { id, companyId: ctx.companyId } });
      if (!existing) return NextResponse.json({ error: "المستند التجاري غير موجود" }, { status: 404 });

      const updated = await db.commercialDoc.update({
        where: { id },
        data: { status, ...(convertedInvoiceId ? { convertedInvoiceId } : {}) },
      });
      await recordAudit(db, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        actor: ctx.actor,
        actorRole: ctx.role,
        action: "UPDATE_COMMERCIAL_DOC_STATUS",
        entityType: "CommercialDoc",
        entityId: id,
        before: { status: existing.status },
        after: { status },
        ip: ctx.ip,
      });
      return NextResponse.json({ document: updated });
    }

    const parsed = parseJsonWith(commercialDocCreateSchema, raw);
    if (!parsed.ok) return parsed.res;
    const b = parsed.data;

    const lineItems = b.items.map((it) => {
      const lineDisc = it.discount ?? 0;
      const lineTotal = Math.max(0, Math.round(it.qty * it.unitPrice) - lineDisc);
      return { ...it, discount: lineDisc, lineTotal };
    });
    const subtotal = lineItems.reduce((s, it) => s + it.lineTotal, 0);
    const discount = Math.min(b.discount ?? 0, subtotal);
    const afterDiscount = subtotal - discount;
    const taxRate = b.taxRate ?? 15;
    const taxAmount = Math.round((afterDiscount * taxRate) / 100);
    const total = afterDiscount + taxAmount;

    const count = await db.commercialDoc.count({ where: { companyId: ctx.companyId, kind: b.kind } });
    const docNo = `${PREFIX[b.kind] ?? "DOC"}-${Date.now().toString(36).slice(-4).toUpperCase()}-${String(count + 1).padStart(4, "0")}`;

    const doc = await db.commercialDoc.create({
      data: {
        companyId: ctx.companyId,
        branchId: ctx.branchId,
        warehouseId: b.warehouseId ?? ctx.warehouseId,
        kind: b.kind,
        docNo,
        partyId: b.partyId ?? null,
        validUntil: b.validUntil ? new Date(b.validUntil) : null,
        status: "APPROVED",
        subtotal: afterDiscount,
        discount,
        taxRate,
        taxAmount,
        total,
        itemsJson: JSON.stringify(lineItems),
        note: b.note ?? null,
        createdBy: ctx.actor,
      },
    });

    await recordAudit(db, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      actor: ctx.actor,
      actorRole: ctx.role,
      action: `CREATE_${b.kind}`,
      entityType: "CommercialDoc",
      entityId: doc.id,
      after: { docNo, kind: b.kind, total },
      ip: ctx.ip,
    });

    return NextResponse.json({ document: doc, message: `تم إنشاء المستند ${docNo}` }, { status: 201 });
  });
}
