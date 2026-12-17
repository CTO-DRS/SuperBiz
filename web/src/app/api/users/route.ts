import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { requireSession } from "@/lib/authGate";
import { authorize, ROLE_LABELS, ROLE_PERMISSIONS } from "@/lib/erp/rbac";
import { recordAudit } from "@/lib/erp/audit";
import { parseJsonWith, userCreateSchema, userPatchSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "admin:users");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;

  const [users, sessions] = await Promise.all([
    db.user.findMany({
      where: { companyId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        companyId: true,
        branchId: true,
        warehouseId: true,
        username: true,
        fullName: true,
        email: true,
        role: true,
        active: true,
        lastLoginAt: true,
        createdAt: true,
      },
    }),
    db.userSession.findMany({
      where: { companyId },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: {
        id: true,
        userId: true,
        actor: true,
        role: true,
        revokedAt: true,
        ip: true,
        userAgent: true,
        expiresAt: true,
        createdAt: true,
        user: { select: { username: true, fullName: true, role: true } },
      },
    }),
  ]);

  return NextResponse.json({
    users,
    sessions,
    roles: Object.keys(ROLE_PERMISSIONS).map((r) => ({
      code: r,
      label: ROLE_LABELS[r as keyof typeof ROLE_LABELS].ar,
      labelEn: ROLE_LABELS[r as keyof typeof ROLE_LABELS].en,
      permissions: ROLE_PERMISSIONS[r as keyof typeof ROLE_PERMISSIONS],
    })),
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "admin:users");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "create_user";

  if (action === "revoke_session") {
    const sessionId = raw && typeof raw === "object" && "sessionId" in raw ? String(raw.sessionId) : "";
    if (!sessionId) return NextResponse.json({ error: "معرف الجلسة مطلوب" }, { status: 400 });
    await db.userSession.updateMany({
      where: { id: sessionId, companyId: ctx.companyId },
      data: { revokedAt: new Date() },
    });
    await recordAudit(db, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      actor: ctx.actor,
      actorRole: ctx.role,
      action: "REVOKE_SESSION",
      entityType: "UserSession",
      entityId: sessionId,
      ip: ctx.ip,
    });
    return NextResponse.json({ ok: true, message: "تم إنهاء الجلسة بنجاح" });
  }

  const parsed = parseJsonWith(userCreateSchema, raw);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;

  const exists = await db.user.findUnique({ where: { username: b.username } });
  if (exists) return NextResponse.json({ error: `اسم المستخدم محجوز مسبقًا: ${b.username}` }, { status: 409 });

  const passwordHash = await hashPassword(b.password);
  const user = await db.user.create({
    data: {
      companyId: ctx.companyId,
      branchId: b.branchId ?? null,
      warehouseId: b.warehouseId ?? null,
      username: b.username,
      fullName: b.fullName,
      email: b.email || null,
      passwordHash,
      role: b.role,
    },
    select: {
      id: true,
      username: true,
      fullName: true,
      email: true,
      role: true,
      active: true,
      branchId: true,
      warehouseId: true,
    },
  });

  await recordAudit(db, {
    companyId: ctx.companyId,
    userId: ctx.userId,
    actor: ctx.actor,
    actorRole: ctx.role,
    action: "CREATE_USER",
    entityType: "User",
    entityId: user.id,
    after: { username: user.username, role: user.role },
    ip: ctx.ip,
  });

  return NextResponse.json({ user, message: `تم إنشاء المستخدم ${user.username}` }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "admin:users");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  const parsed = parseJsonWith(userPatchSchema, raw);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;

  const existing = await db.user.findFirst({ where: { id: b.id, companyId: ctx.companyId } });
  if (!existing) return NextResponse.json({ error: "المستخدم غير موجود" }, { status: 404 });

  const data: Record<string, unknown> = {};
  if (b.fullName !== undefined) data.fullName = b.fullName;
  if (b.role !== undefined) data.role = b.role;
  if (b.active !== undefined) data.active = b.active;
  if (b.branchId !== undefined) data.branchId = b.branchId;
  if (b.warehouseId !== undefined) data.warehouseId = b.warehouseId;
  if (b.password) data.passwordHash = await hashPassword(b.password);

  const updated = await db.user.update({
    where: { id: existing.id },
    data,
    select: { id: true, username: true, fullName: true, role: true, active: true },
  });

  if (b.active === false) {
    await db.userSession.updateMany({ where: { userId: existing.id }, data: { revokedAt: new Date() } });
  }

  await recordAudit(db, {
    companyId: ctx.companyId,
    userId: ctx.userId,
    actor: ctx.actor,
    actorRole: ctx.role,
    action: "UPDATE_USER",
    entityType: "User",
    entityId: existing.id,
    before: { role: existing.role, active: existing.active },
    after: { role: updated.role, active: updated.active },
    ip: ctx.ip,
  });

  return NextResponse.json({ user: updated });
}
