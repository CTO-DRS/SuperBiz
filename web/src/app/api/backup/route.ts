import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit } from "@/lib/erp/audit";
import { db } from "@/lib/db";
import {
  createEncryptedBackup,
  restoreEncryptedBackup,
  type EncryptedBackupEnvelope,
} from "@/lib/erp/backup";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "admin:backup");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const raw = await req.json().catch(() => null);
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ error: "جسم الطلب غير صالح" }, { status: 400 });
  }
  const action = String((raw as { action?: unknown }).action ?? "export");
  const passphrase = String((raw as { passphrase?: unknown }).passphrase ?? "");

  if (passphrase.length < 8) {
    return NextResponse.json({ error: "عبارة مرور التشفير يجب ألا تقل عن 8 أحرف" }, { status: 400 });
  }

  try {
    if (action === "export") {
      const envelope = await createEncryptedBackup(ctx.companyId, passphrase);
      await recordAudit(db, {
        companyId: ctx.companyId,
        userId: ctx.userId,
        actor: ctx.actor,
        actorRole: ctx.role,
        action: "BACKUP_EXPORT",
        entityType: "Company",
        entityId: ctx.companyId,
        after: { checksumSha256: envelope.checksumSha256 },
        ip: ctx.ip,
      });
      return NextResponse.json({ backup: envelope });
    }

    if (action === "restore") {
      const envelope = (raw as { backup?: EncryptedBackupEnvelope }).backup;
      if (!envelope || typeof envelope !== "object") {
        return NextResponse.json({ error: "ملف النسخة الاحتياطية مفقود" }, { status: 400 });
      }
      if (envelope.companyId !== ctx.companyId && ctx.role !== "ADMIN") {
        return NextResponse.json({ error: "لا يمكن استعادة نسخة لشركة مختلفة" }, { status: 403 });
      }
      const res = await restoreEncryptedBackup(envelope, passphrase);
      await recordAudit(db, {
        companyId: res.companyId,
        userId: ctx.userId,
        actor: ctx.actor,
        actorRole: ctx.role,
        action: "BACKUP_RESTORE",
        entityType: "Company",
        entityId: res.companyId,
        after: res.restoredCounts,
        ip: ctx.ip,
      });
      return NextResponse.json({ ok: true, ...res, message: "تمت استعادة النسخة الاحتياطية بنجاح بعد التحقق من التشفير والبصمة" });
    }

    return NextResponse.json({ error: `إجراء غير معروف: ${action}` }, { status: 400 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "فشل عملية النسخ/الاستعادة";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
