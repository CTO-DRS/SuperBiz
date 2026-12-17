/**
 * نظام الصلاحيات المتقدم RBAC — 9 أدوار مؤسسية + عزل الشركات والفروع والمستودعات.
 * التحقق يتم على الخادم دائمًا (Server-Side Least Privilege) وليس في الواجهة فقط.
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { COMPANY_COOKIE, SESSION_COOKIE, verifySession, type ErpRole, type SessionPayload } from "@/lib/auth";
import { clientIp, ownerSecret } from "@/lib/authGate";

export const DEFAULT_COMPANY_ID = "default-company";

export type Permission =
  | "dashboard:read"
  | "accounting:read"
  | "accounting:write"
  | "accounting:reverse"
  | "accounting:close"
  | "sales:read"
  | "sales:write"
  | "sales:discount"
  | "purchasing:read"
  | "purchasing:write"
  | "inventory:read"
  | "inventory:write"
  | "pos:operate"
  | "pos:shift"
  | "treasury:read"
  | "treasury:write"
  | "treasury:reconcile"
  | "parties:read"
  | "parties:write"
  | "expenses:read"
  | "expenses:write"
  | "hr:read"
  | "hr:write"
  | "assets:read"
  | "assets:write"
  | "zatca:read"
  | "zatca:write"
  | "reports:read"
  | "reports:export"
  | "sync:run"
  | "audit:read"
  | "admin:users"
  | "admin:companies"
  | "admin:backup";

const ALL_PERMISSIONS: Permission[] = [
  "dashboard:read",
  "accounting:read",
  "accounting:write",
  "accounting:reverse",
  "accounting:close",
  "sales:read",
  "sales:write",
  "sales:discount",
  "purchasing:read",
  "purchasing:write",
  "inventory:read",
  "inventory:write",
  "pos:operate",
  "pos:shift",
  "treasury:read",
  "treasury:write",
  "treasury:reconcile",
  "parties:read",
  "parties:write",
  "expenses:read",
  "expenses:write",
  "hr:read",
  "hr:write",
  "assets:read",
  "assets:write",
  "zatca:read",
  "zatca:write",
  "reports:read",
  "reports:export",
  "sync:run",
  "audit:read",
  "admin:users",
  "admin:companies",
  "admin:backup",
];

/** مصفوفة الصلاحيات للأدوار الـ 9 الإلزامية */
export const ROLE_PERMISSIONS: Record<ErpRole, readonly Permission[]> = {
  ADMIN: ALL_PERMISSIONS,
  CFO: [
    "dashboard:read",
    "accounting:read",
    "accounting:write",
    "accounting:reverse",
    "accounting:close",
    "sales:read",
    "sales:discount",
    "purchasing:read",
    "inventory:read",
    "treasury:read",
    "treasury:write",
    "treasury:reconcile",
    "parties:read",
    "expenses:read",
    "expenses:write",
    "hr:read",
    "hr:write",
    "assets:read",
    "assets:write",
    "zatca:read",
    "zatca:write",
    "reports:read",
    "reports:export",
    "audit:read",
    "admin:companies",
    "admin:backup",
  ],
  ACCOUNTANT: [
    "dashboard:read",
    "accounting:read",
    "accounting:write",
    "accounting:reverse",
    "sales:read",
    "purchasing:read",
    "inventory:read",
    "treasury:read",
    "treasury:write",
    "treasury:reconcile",
    "parties:read",
    "parties:write",
    "expenses:read",
    "expenses:write",
    "hr:read",
    "hr:write",
    "assets:read",
    "assets:write",
    "zatca:read",
    "zatca:write",
    "reports:read",
    "reports:export",
  ],
  CASHIER: [
    "dashboard:read",
    "pos:operate",
    "pos:shift",
    "sales:read",
    "sales:write",
    "inventory:read",
    "parties:read",
    "treasury:read",
    "sync:run",
  ],
  WAREHOUSE: [
    "dashboard:read",
    "inventory:read",
    "inventory:write",
    "purchasing:read",
    "sales:read",
  ],
  SALES: [
    "dashboard:read",
    "sales:read",
    "sales:write",
    "sales:discount",
    "pos:operate",
    "inventory:read",
    "parties:read",
    "parties:write",
    "reports:read",
    "sync:run",
  ],
  PURCHASING: [
    "dashboard:read",
    "purchasing:read",
    "purchasing:write",
    "inventory:read",
    "inventory:write",
    "parties:read",
    "parties:write",
    "expenses:read",
    "expenses:write",
    "reports:read",
  ],
  AUDITOR: [
    "dashboard:read",
    "accounting:read",
    "sales:read",
    "purchasing:read",
    "inventory:read",
    "treasury:read",
    "parties:read",
    "expenses:read",
    "hr:read",
    "assets:read",
    "zatca:read",
    "reports:read",
    "reports:export",
    "audit:read",
  ],
  LIMITED: ["dashboard:read"],
};

export const ROLE_LABELS: Record<ErpRole, { ar: string; en: string }> = {
  ADMIN: { ar: "مدير النظام", en: "System Admin" },
  CFO: { ar: "المدير المالي", en: "CFO" },
  ACCOUNTANT: { ar: "محاسب", en: "Accountant" },
  CASHIER: { ar: "أمين صندوق / كاشير", en: "Cashier" },
  WAREHOUSE: { ar: "مسؤول مخازن", en: "Warehouse Manager" },
  SALES: { ar: "مبيعات", en: "Sales" },
  PURCHASING: { ar: "مشتريات", en: "Purchasing" },
  AUDITOR: { ar: "مراجع", en: "Auditor" },
  LIMITED: { ar: "مستخدم محدود", en: "Limited User" },
};

export type SessionContext = {
  payload: SessionPayload;
  userId: string | null;
  actor: string;
  role: ErpRole;
  companyId: string;
  branchId: string | null;
  warehouseId: string | null;
  permissions: Set<Permission>;
  ip: string;
};

export function roleHasPermission(role: ErpRole, perm: Permission, extra?: string[]): boolean {
  if (ROLE_PERMISSIONS[role]?.includes(perm)) return true;
  if (extra && extra.includes(perm)) return true;
  return false;
}

/**
 * يستخرج سياق الجلسة المعتمد مع فحص إبطال الجلسة في قاعدة البيانات وعزل الشركات.
 */
export async function resolveSessionContext(req: NextRequest): Promise<SessionContext | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  let payload: SessionPayload | null = null;
  try {
    payload = await verifySession(token, await ownerSecret());
  } catch {
    return null;
  }
  if (!payload) return null;

  // فحص إبطال الجلسة إن وُجدت في جدول الجلسات
  try {
    const dbSess = await db.userSession.findUnique({ where: { id: payload.jti } });
    if (dbSess && (dbSess.revokedAt !== null || dbSess.expiresAt.getTime() <= Date.now())) {
      return null;
    }
  } catch {
    // في حالة قاعدة بيانات غير مهيأة بعد، نكتفي بتوقيع HMAC الصحيح
  }

  const requestedCompany =
    req.headers.get("x-company-id")?.trim() ||
    req.cookies.get(COMPANY_COOKIE)?.value?.trim() ||
    payload.cid ||
    DEFAULT_COMPANY_ID;

  // جلسة المالك التقليدية: صلاحية ADMIN كاملة على أي شركة
  if (payload.sub === "owner" && !payload.uid) {
    return {
      payload,
      userId: null,
      actor: payload.uname ?? "owner",
      role: payload.role ?? "ADMIN",
      companyId: requestedCompany || DEFAULT_COMPANY_ID,
      branchId: payload.bid ?? null,
      warehouseId: payload.wid ?? null,
      permissions: new Set(ROLE_PERMISSIONS[payload.role ?? "ADMIN"]),
      ip: clientIp(req),
    };
  }

  // جلسة مستخدم مسجل في قاعدة البيانات
  const userId = payload.uid ?? payload.sub.replace(/^user:/, "");
  const user = await db.user.findUnique({
    where: { id: userId },
    include: { companyAccess: true },
  });
  if (!user || !user.active) return null;

  let activeRole = (user.role as ErpRole) || "LIMITED";
  let activeCompany = user.companyId || DEFAULT_COMPANY_ID;
  let branchId = user.branchId;
  let warehouseId = user.warehouseId;

  if (requestedCompany && requestedCompany !== user.companyId) {
    if (activeRole === "ADMIN") {
      activeCompany = requestedCompany;
    } else {
      const access = user.companyAccess.find((a) => a.companyId === requestedCompany);
      if (!access) {
        // محاولة وصول لشركة غير مصرح بها — رفض العزل
        return {
          payload,
          userId: user.id,
          actor: user.username,
          role: "LIMITED",
          companyId: "__DENIED__",
          branchId: null,
          warehouseId: null,
          permissions: new Set<Permission>(),
          ip: clientIp(req),
        };
      }
      activeCompany = access.companyId;
      activeRole = (access.role as ErpRole) || activeRole;
      branchId = access.branchId ?? branchId;
      warehouseId = access.warehouseId ?? warehouseId;
    }
  }

  let extra: Permission[] = [];
  if (user.permissionsJson) {
    try {
      const parsed = JSON.parse(user.permissionsJson);
      if (Array.isArray(parsed)) extra = parsed as Permission[];
    } catch {
      // ignore invalid JSON
    }
  }

  const perms = new Set<Permission>([...(ROLE_PERMISSIONS[activeRole] ?? []), ...extra]);
  return {
    payload,
    userId: user.id,
    actor: user.username,
    role: activeRole,
    companyId: activeCompany,
    branchId,
    warehouseId,
    permissions: perms,
    ip: clientIp(req),
  };
}

export type AuthCheckResult =
  | { ok: true; ctx: SessionContext }
  | { ok: false; response: NextResponse };

/**
 * حرس RBAC وعزل الشركات الموحد لكل نقطة API.
 */
export async function authorize(
  req: NextRequest,
  permission: Permission,
  scope?: { branchId?: string | null; warehouseId?: string | null },
): Promise<AuthCheckResult> {
  const ctx = await resolveSessionContext(req);
  if (!ctx) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "يجب تسجيل الدخول أولاً", code: "AUTH_REQUIRED" },
        { status: 401 },
      ),
    };
  }
  if (ctx.companyId === "__DENIED__") {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "غير مصرح لك بالوصول إلى بيانات هذه الشركة", code: "TENANT_FORBIDDEN" },
        { status: 403 },
      ),
    };
  }
  if (!ctx.permissions.has(permission)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: `لا تملك صلاحية تنفيذ هذه العملية (${permission})`,
          code: "FORBIDDEN",
          requiredPermission: permission,
          role: ctx.role,
        },
        { status: 403 },
      ),
    };
  }
  if (scope?.branchId && ctx.branchId && ctx.role !== "ADMIN" && ctx.role !== "CFO" && scope.branchId !== ctx.branchId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "غير مصرح بالوصول خارج نطاق الفرع المحدد لك", code: "BRANCH_FORBIDDEN" },
        { status: 403 },
      ),
    };
  }
  if (
    scope?.warehouseId &&
    ctx.warehouseId &&
    ctx.role !== "ADMIN" &&
    ctx.role !== "CFO" &&
    scope.warehouseId !== ctx.warehouseId
  ) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "غير مصرح بالوصول خارج نطاق المستودع المحدد لك", code: "WAREHOUSE_FORBIDDEN" },
        { status: 403 },
      ),
    };
  }
  return { ok: true, ctx };
}
