import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { sessionCookieOptions } from "@/lib/authGate";
import { resolveSessionContext } from "@/lib/erp/rbac";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/erp/audit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveSessionContext(req);
    if (ctx && ctx.companyId !== "__DENIED__") {
      await db.userSession.updateMany({
        where: { id: ctx.payload.jti, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await recordAudit(db, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        actor: ctx.actor,
        actorRole: ctx.role,
        action: "LOGOUT",
        entityType: "UserSession",
        entityId: ctx.payload.jti,
        ip: ctx.ip,
      });
    }
  } catch {
    // الخروج ينجح دائمًا حتى لو الجلسة منتهية
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return res;
}
