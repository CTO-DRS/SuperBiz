import { NextRequest, NextResponse } from "next/server";
import { resolveSessionContext } from "@/lib/erp/rbac";
import { db } from "@/lib/db";
import { ensureCompanyDefaults } from "@/lib/erp/bootstrap";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const ctx = await resolveSessionContext(req);
  if (!ctx || ctx.companyId === "__DENIED__") {
    return NextResponse.json({ authenticated: false });
  }

  await ensureCompanyDefaults(ctx.companyId);
  const companies =
    ctx.role === "ADMIN" || ctx.role === "CFO"
      ? await db.company.findMany({ where: { active: true }, select: { id: true, code: true, name: true, nameEn: true, baseCurrency: true, inventoryMethod: true }, orderBy: { createdAt: "asc" } })
      : await db.company.findMany({ where: { id: ctx.companyId, active: true }, select: { id: true, code: true, name: true, nameEn: true, baseCurrency: true, inventoryMethod: true } });

  return NextResponse.json({
    authenticated: true,
    user: {
      id: ctx.userId,
      actor: ctx.actor,
      role: ctx.role,
      companyId: ctx.companyId,
      branchId: ctx.branchId,
      warehouseId: ctx.warehouseId,
      permissions: [...ctx.permissions],
    },
    companies,
  });
}
