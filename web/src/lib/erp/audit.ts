/**
 * سجل المراجعة غير القابل للتعديل (Audit Trail) + حماية عدم التكرار (Idempotency).
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export type AuditInput = {
  companyId: string;
  userId?: string | null;
  actor: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
};

type AuditWriter = {
  auditLog: {
    create: (args: {
      data: {
        companyId: string;
        userId?: string | null;
        actor: string;
        actorRole: string;
        action: string;
        entityType: string;
        entityId?: string | null;
        beforeJson?: string | null;
        afterJson?: string | null;
        ip?: string | null;
      };
    }) => Promise<unknown>;
  };
};

export async function recordAudit(writer: AuditWriter, input: AuditInput): Promise<void> {
  await writer.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId ?? null,
      actor: input.actor,
      actorRole: input.actorRole,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      beforeJson: input.before !== undefined ? JSON.stringify(input.before) : null,
      afterJson: input.after !== undefined ? JSON.stringify(input.after) : null,
      ip: input.ip ?? null,
    },
  });
}

/**
 * حماية Idempotency: إذا أُرسلت ترويسة `Idempotency-Key` وتم تنفيذها سابقًا،
 * يُعاد نفس الرد المحفوظ فورًا دون إعادة تنفيذ القيد المالي أو خصم المخزون.
 */
export async function withIdempotency(
  req: NextRequest,
  companyId: string,
  endpoint: string,
  run: () => Promise<NextResponse>,
): Promise<NextResponse> {
  const rawKey = req.headers.get("idempotency-key")?.trim();
  if (!rawKey) return run();

  const scopedKey = `${companyId}:${endpoint}:${rawKey}`;
  const existing = await db.idempotencyRecord.findUnique({ where: { key: scopedKey } });
  if (existing) {
    const parsed = JSON.parse(existing.responseJson);
    return NextResponse.json(parsed, {
      status: existing.statusCode,
      headers: { "X-Idempotent-Replay": "true" },
    });
  }

  const res = await run();
  if (res.status >= 200 && res.status < 300) {
    const clone = res.clone();
    try {
      const bodyText = await clone.text();
      await db.idempotencyRecord.create({
        data: {
          key: scopedKey,
          companyId,
          endpoint,
          statusCode: res.status,
          responseJson: bodyText,
        },
      });
    } catch {
      // race condition on unique key — safe to ignore
    }
  }
  return res;
}
