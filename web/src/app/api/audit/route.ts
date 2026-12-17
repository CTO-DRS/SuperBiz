import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/erp/rbac";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "audit:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;

  const limit = Math.min(300, Math.max(10, Number(req.nextUrl.searchParams.get("limit")) || 100));
  const entityType = req.nextUrl.searchParams.get("entityType") || undefined;

  const logs = await db.auditLog.findMany({
    where: { companyId, ...(entityType ? { entityType } : {}) },
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  return NextResponse.json({ logs });
}
