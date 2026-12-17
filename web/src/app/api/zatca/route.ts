import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureSeed } from "@/lib/seed";
import { requireSession } from "@/lib/authGate";
import { authorize } from "@/lib/erp/rbac";
import { recordAudit } from "@/lib/erp/audit";
import {
  generateZatcaKeyPair,
  hashInvoiceXml,
  signInvoiceHash,
  verifyInvoiceSignature,
  buildZatcaPhase2QrBase64,
  decodeZatcaQrTlv,
  submitInvoiceToZatcaPortal,
} from "@/lib/zatca-phase2";
import { parseJsonWith, zatcaConfigSchema, zatcaSubmitSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorize(req, "zatca:read");
  if (!auth.ok) return auth.response;
  const { companyId } = auth.ctx;
  await ensureSeed(companyId);

  const decodeQr = req.nextUrl.searchParams.get("decodeQr");
  if (decodeQr) {
    try {
      return NextResponse.json({ tags: decodeZatcaQrTlv(decodeQr) });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "INVALID_QR" }, { status: 400 });
    }
  }

  const [config, logs, recentInvoices] = await Promise.all([
    db.zatcaConfig.findUnique({ where: { companyId } }),
    db.zatcaSubmissionLog.findMany({
      where: { companyId },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    db.invoice.findMany({
      where: { companyId, type: { in: ["SALE", "RETURN", "CREDIT_NOTE", "DEBIT_NOTE"] } },
      orderBy: { date: "desc" },
      take: 30,
      select: {
        id: true,
        number: true,
        type: true,
        date: true,
        total: true,
        taxAmount: true,
        uuid: true,
        icv: true,
        invoiceHash: true,
        pih: true,
        invoiceTypeCode: true,
        invoiceSubtype: true,
        zatcaStatus: true,
        zatcaQr: true,
        ublXml: true,
      },
    }),
  ]);

  return NextResponse.json({
    config: config
      ? {
          id: config.id,
          env: config.env,
          sellerName: config.sellerName,
          vatNumber: config.vatNumber,
          crNumber: config.crNumber,
          city: config.city,
          street: config.street,
          lastIcv: config.lastIcv,
          lastPih: config.lastPih,
          hasKeys: Boolean(config.privateKeyEnc && config.publicKeyPem),
          hasCsid: Boolean(config.csidToken && config.csidSecretEnc),
          updatedAt: config.updatedAt,
        }
      : null,
    logs,
    recentInvoices,
    notice:
      "التوقيع المحلي وسلسلة PIH وبنية UBL 2.1 ووسوم QR (1–9) مطبّقة وفق مواصفات ZATCA المنشورة؛ الاعتماد الفعلي يتطلب شهادة CSID حقيقية من بوابة فاتورة.",
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession(req);
  if (gate) return gate;

  const auth = await authorize(req, "zatca:write");
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;
  await ensureSeed(ctx.companyId);

  const raw = await req.json().catch(() => null);
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action: unknown }).action) : "";

  if (action === "generate_keys") {
    const keys = generateZatcaKeyPair();
    await db.zatcaConfig.update({
      where: { companyId: ctx.companyId },
      data: { privateKeyEnc: keys.privateKeyPem, publicKeyPem: keys.publicKeyPem },
    });
    await recordAudit(db, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      actor: ctx.actor,
      actorRole: ctx.role,
      action: "ZATCA_GENERATE_KEYS",
      entityType: "ZatcaConfig",
      entityId: ctx.companyId,
      after: { curve: "prime256v1" },
      ip: ctx.ip,
    });
    return NextResponse.json({ ok: true, publicKeyPem: keys.publicKeyPem, message: "تم توليد زوج مفاتيح ECDSA P-256" });
  }

  if (action === "update_config") {
    const parsed = parseJsonWith(zatcaConfigSchema, raw);
    if (!parsed.ok) return parsed.res;
    const b = parsed.data;
    const updated = await db.zatcaConfig.update({
      where: { companyId: ctx.companyId },
      data: {
        env: b.env,
        ...(b.sellerName ? { sellerName: b.sellerName } : {}),
        ...(b.vatNumber ? { vatNumber: b.vatNumber } : {}),
        ...(b.crNumber !== undefined ? { crNumber: b.crNumber } : {}),
        ...(b.city !== undefined ? { city: b.city } : {}),
        ...(b.street !== undefined ? { street: b.street } : {}),
        ...(b.csidToken !== undefined ? { csidToken: b.csidToken } : {}),
        ...(b.csidSecret !== undefined ? { csidSecretEnc: b.csidSecret } : {}),
      },
    });
    await recordAudit(db, {
      companyId: ctx.companyId,
      userId: ctx.userId,
      actor: ctx.actor,
      actorRole: ctx.role,
      action: "ZATCA_UPDATE_CONFIG",
      entityType: "ZatcaConfig",
      entityId: updated.id,
      after: { env: updated.env, hasCsid: Boolean(updated.csidToken) },
      ip: ctx.ip,
    });
    return NextResponse.json({ ok: true, env: updated.env });
  }

  if (action === "sign_invoice" || action === "submit_invoice") {
    const parsed = parseJsonWith(zatcaSubmitSchema, raw);
    if (!parsed.ok) return parsed.res;
    const b = parsed.data;

    const [invoice, cfg] = await Promise.all([
      db.invoice.findFirst({ where: { id: b.invoiceId, companyId: ctx.companyId } }),
      db.zatcaConfig.findUnique({ where: { companyId: ctx.companyId } }),
    ]);
    if (!invoice) return NextResponse.json({ error: "الفاتورة غير موجودة" }, { status: 404 });
    if (!invoice.ublXml || !invoice.uuid) {
      return NextResponse.json({ error: "الفاتورة لا تحتوي على مستند UBL XML" }, { status: 400 });
    }
    if (!cfg) return NextResponse.json({ error: "إعدادات ZATCA غير مهيأة" }, { status: 400 });

    let privPem = cfg.privateKeyEnc;
    let pubPem = cfg.publicKeyPem;
    if (!privPem || !pubPem) {
      const k = generateZatcaKeyPair();
      privPem = k.privateKeyPem;
      pubPem = k.publicKeyPem;
      await db.zatcaConfig.update({
        where: { companyId: ctx.companyId },
        data: { privateKeyEnc: privPem, publicKeyPem: pubPem },
      });
    }

    const xmlHash = invoice.invoiceHash || hashInvoiceXml(invoice.ublXml);
    const sig = signInvoiceHash(xmlHash, privPem);
    const verified = verifyInvoiceSignature(xmlHash, sig, pubPem);
    if (!verified) {
      return NextResponse.json({ error: "فشل التحقق التشفيري من توقيع ECDSA" }, { status: 500 });
    }

    const pubDer = crypto.createPublicKey(pubPem).export({ type: "spki", format: "der" });

    const phase2Qr = buildZatcaPhase2QrBase64({
      sellerName: cfg.sellerName,
      vatNumber: cfg.vatNumber,
      date: invoice.date,
      totalQirsh: invoice.total,
      vatQirsh: invoice.taxAmount,
      xmlHashB64: xmlHash,
      ecdsaSignatureB64: sig,
      publicKeyDer: Buffer.from(pubDer),
    });

    await db.invoice.update({
      where: { id: invoice.id },
      data: {
        invoiceHash: xmlHash,
        zatcaQr: phase2Qr,
        zatcaStatus: action === "sign_invoice" ? "SIGNED" : invoice.zatcaStatus,
      },
    });

    if (action === "sign_invoice") {
      await db.zatcaSubmissionLog.create({
        data: {
          companyId: ctx.companyId,
          invoiceId: invoice.id,
          env: cfg.env,
          operation: "LOCAL_SIGN",
          status: "SIGNED",
          requestHash: xmlHash,
          responseJson: JSON.stringify({ verified, qrTags: decodeZatcaQrTlv(phase2Qr).map((t) => t.tag) }),
        },
      });
      return NextResponse.json({
        ok: true,
        status: "SIGNED",
        xmlHash,
        signatureVerified: verified,
        phase2Qr,
        qrTags: decodeZatcaQrTlv(phase2Qr),
      });
    }

    if (!cfg.csidToken || !cfg.csidSecretEnc) {
      const log = await db.zatcaSubmissionLog.create({
        data: {
          companyId: ctx.companyId,
          invoiceId: invoice.id,
          env: cfg.env,
          operation: b.operation,
          status: "REJECTED",
          requestHash: xmlHash,
          errorMessage: "CSID credentials not configured for live portal submission",
        },
      });
      return NextResponse.json(
        {
          error: "لا يمكن الإرسال الحي إلى بوابة فاتورة قبل تهيئة شهادة CSID (Token + Secret) في إعدادات ZATCA",
          log,
        },
        { status: 400 },
      );
    }

    const portalEnv: "SANDBOX" | "SIMULATION" | "PRODUCTION" =
      cfg.env === "PRODUCTION" || cfg.env === "SIMULATION" ? cfg.env : "SANDBOX";

    const portalRes = await submitInvoiceToZatcaPortal({
      env: portalEnv,
      operation: b.operation,
      csidToken: cfg.csidToken,
      csidSecret: cfg.csidSecretEnc,
      invoiceHash: xmlHash,
      uuid: invoice.uuid,
      ublXml: invoice.ublXml,
    });

    await db.invoice.update({
      where: { id: invoice.id },
      data: {
        zatcaStatus: portalRes.status,
        zatcaResponse: JSON.stringify(portalRes.body).slice(0, 4000),
      },
    });

    const log = await db.zatcaSubmissionLog.create({
      data: {
        companyId: ctx.companyId,
        invoiceId: invoice.id,
        env: portalEnv,
        operation: b.operation,
        httpStatus: portalRes.httpStatus,
        status: portalRes.status,
        requestHash: xmlHash,
        responseJson: JSON.stringify(portalRes.body).slice(0, 8000),
      },
    });

    return NextResponse.json(
      { ok: portalRes.ok, status: portalRes.status, httpStatus: portalRes.httpStatus, log },
      { status: portalRes.ok ? 200 : 502 },
    );
  }

  return NextResponse.json({ error: `إجراء ZATCA غير معروف: ${action}` }, { status: 400 });
}
