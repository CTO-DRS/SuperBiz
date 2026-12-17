import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, signSession, verifyPassword, type ErpRole } from "@/lib/auth";
import {
  checkOwnerPassword,
  clientIp,
  loginRateLimiter,
  ownerConfigured,
  ownerSecret,
  sessionCookieOptions,
} from "@/lib/authGate";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/erp/audit";
import { DEFAULT_COMPANY_ID } from "@/lib/erp/rbac";
import { ensureCompanyDefaults } from "@/lib/erp/bootstrap";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const rl = loginRateLimiter.hit(ip);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "محاولات كثيرة — حاول بعد قليل", code: "RATE_LIMITED", retryAfterSec: rl.retryAfterSec },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => null);
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!password) {
    return NextResponse.json({ error: "أدخل كلمة المرور", code: "BAD_REQUEST" }, { status: 400 });
  }

  // 1) تسجيل دخول مستخدم RBAC من قاعدة البيانات عند تمرير اسم مستخدم
  if (username) {
    const user = await db.user.findUnique({ where: { username } });
    if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
      return NextResponse.json({ error: "اسم المستخدم أو كلمة المرور غير صحيحة", code: "INVALID_CREDENTIALS" }, { status: 401 });
    }

    await ensureCompanyDefaults(user.companyId || DEFAULT_COMPANY_ID);
    const secret = await ownerSecret();
    const role = (user.role as ErpRole) || "LIMITED";
    const { token, payload } = await signSession(secret, {
      sub: `user:${user.id}`,
      uid: user.id,
      role,
      cid: user.companyId || DEFAULT_COMPANY_ID,
      bid: user.branchId,
      wid: user.warehouseId,
      uname: user.username,
    });

    await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await db.userSession.create({
      data: {
        id: payload.jti,
        userId: user.id,
        actor: user.username,
        role,
        companyId: user.companyId || DEFAULT_COMPANY_ID,
        branchId: user.branchId,
        ip,
        userAgent: req.headers.get("user-agent")?.slice(0, 200) ?? null,
        expiresAt: new Date(payload.exp),
      },
    });
    await recordAudit(db, {
      companyId: user.companyId || DEFAULT_COMPANY_ID,
      userId: user.id,
      actor: user.username,
      actorRole: role,
      action: "LOGIN",
      entityType: "UserSession",
      entityId: payload.jti,
      ip,
    });

    const res = NextResponse.json({
      ok: true,
      user: { id: user.id, username: user.username, fullName: user.fullName, role, companyId: user.companyId },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  }

  // 2) دخول المالك التقليدي (متوافق خلفيًا مع SUPERBIZ_OWNER_PASSWORD)
  if (!ownerConfigured()) {
    return NextResponse.json(
      {
        error:
          "لم تُضبط كلمة مرور المالك — اضبط SUPERBIZ_OWNER_PASSWORD (أو SUPERBIZ_OWNER_PASSWORD_HASH) ثم أعد تشغيل البوابة",
        code: "AUTH_NOT_CONFIGURED",
      },
      { status: 503 },
    );
  }

  if (!(await checkOwnerPassword(password))) {
    return NextResponse.json({ error: "كلمة المرور غير صحيحة", code: "INVALID_CREDENTIALS" }, { status: 401 });
  }

  await ensureCompanyDefaults(DEFAULT_COMPANY_ID);
  const { token, payload } = await signSession(await ownerSecret());
  try {
    await db.userSession.create({
      data: {
        id: payload.jti,
        actor: "owner",
        role: "ADMIN",
        companyId: DEFAULT_COMPANY_ID,
        ip,
        userAgent: req.headers.get("user-agent")?.slice(0, 200) ?? null,
        expiresAt: new Date(payload.exp),
      },
    });
    await recordAudit(db, {
      companyId: DEFAULT_COMPANY_ID,
      actor: "owner",
      actorRole: "ADMIN",
      action: "LOGIN",
      entityType: "UserSession",
      entityId: payload.jti,
      ip,
    });
  } catch {
    // non-fatal if DB unavailable in isolated unit tests
  }

  const res = NextResponse.json({ ok: true, owner: "مالك البوابة", role: "ADMIN" });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return res;
}
