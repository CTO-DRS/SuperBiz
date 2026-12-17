import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { qirshToNumber } from "@/lib/money";
import { parseJsonWith, partyCreateSchema } from "@/lib/schemas";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit } from "@/lib/erp/audit";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "parties:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";

  const parties = await db.party.findMany({
    where: {
      companyId,
      archived: false,
      ...(q ? { name: { contains: q } } : {}),
    },
    orderBy: { createdAt: "asc" },
    include: {
      invoices: {
        where: { companyId, status: { in: ["UNPAID", "PARTIAL"] } },
        select: { type: true, total: true, paid: true },
      },
    },
  });

  const rows = parties.map((p) => {
    const arBalance = p.invoices
      .filter((i) => i.type === "SALE")
      .reduce((s, inv) => s + Math.max(0, inv.total - inv.paid), 0);
    const apBalance = p.invoices
      .filter((i) => i.type === "PURCHASE")
      .reduce((s, inv) => s + Math.max(0, inv.total - inv.paid), 0);
    return {
      id: p.id,
      name: p.name,
      phone: p.phone,
      email: p.email,
      type: p.type,
      taxNumber: p.taxNumber,
      creditLimit: p.creditLimit,
      balance: arBalance,
      balanceNum: qirshToNumber(arBalance),
      apBalance,
      apBalanceNum: qirshToNumber(apBalance),
      openInvoices: p.invoices.length,
    };
  });

  const totalAR = rows.reduce((s, r) => s + r.balance, 0);
  const totalAP = rows.reduce((s, r) => s + r.apBalance, 0);
  return NextResponse.json({
    parties: rows,
    totalAR,
    totalARNum: qirshToNumber(totalAR),
    totalAP,
    totalAPNum: qirshToNumber(totalAP),
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "parties:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;
  await ensureSeed(ctx.companyId);

  const raw = await req.json().catch(() => null);
  const parsed = parseJsonWith(partyCreateSchema, raw);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;

  const party = await db.party.create({
    data: {
      companyId: ctx.companyId,
      name: b.name.trim().slice(0, 120),
      phone: b.phone ? String(b.phone).trim().slice(0, 30) : null,
      email: b.email ? String(b.email).trim().slice(0, 120) : null,
      type: b.type ?? 0,
      taxNumber: b.taxNumber ? String(b.taxNumber).trim().slice(0, 20) : null,
      crNumber: b.crNumber ? String(b.crNumber).trim().slice(0, 20) : null,
      city: b.city ? String(b.city).trim().slice(0, 60) : null,
      street: b.street ? String(b.street).trim().slice(0, 120) : null,
      creditLimit: b.creditLimit ?? 0,
    },
  });

  await recordAudit(db, {
    companyId: ctx.companyId,
    userId: ctx.userId,
    actor: ctx.actor,
    actorRole: ctx.role,
    action: "CREATE_PARTY",
    entityType: "Party",
    entityId: party.id,
    after: { name: party.name, type: party.type, creditLimit: party.creditLimit },
    ip: ctx.ip,
  });

  return NextResponse.json({ party }, { status: 201 });
}
