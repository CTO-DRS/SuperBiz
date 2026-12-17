/**
 * محرك الفوترة الإلكترونية ZATCA — المرحلة الأولى والثانية (UBL 2.1 + ECDSA + PIH + QR TLV 1..9).
 *
 * تنويه مهني صريح:
 * - التوليد والتوقيع المحلي وسلسلة PIH وبنية UBL 2.1 ووسوم QR (1-9) منفذة ومختبرة وفق
 *   المواصفات الفنية المنشورة من هيئة الزكاة والضريبة والجمارك (ZATCA XML & QR Implementation Standards).
 * - الاعتماد الفعلي والربط الحي (Clearance / Reporting) عبر منصة فاتورة يتطلب شهادات CSID حقيقية
 *   مُصدرة للمكلف من بوابة فاتورة (Sandbox / Simulation / Production) ولا يُدّعى اجتيازها دون إرسال فعلي ناجح.
 */
import crypto from "node:crypto";
import { tlvSegment } from "@/lib/zatca";
import { ZATCA_GENESIS_PIH } from "@/lib/erp/bootstrap";

export type ZatcaDocKind = "INVOICE" | "CREDIT_NOTE" | "DEBIT_NOTE";

export type ZatcaParty = {
  name: string;
  vatNumber?: string | null;
  crNumber?: string | null;
  street?: string | null;
  buildingNo?: string | null;
  district?: string | null;
  city?: string | null;
  postalCode?: string | null;
  countryCode?: string | null;
};

export type ZatcaUblLine = {
  id: number;
  name: string;
  qty: number;
  unitCode?: string; // PCE default
  unitPriceQirsh: number;
  discountQirsh?: number;
  lineExtensionQirsh: number; // صافي السطر بعد الخصم قبل الضريبة
  taxCategory: "S" | "Z" | "E" | "O";
  taxRate: number; // 15 | 0
  taxAmountQirsh: number;
};

export type ZatcaUblRequest = {
  kind: ZatcaDocKind;
  number: string;
  uuid: string;
  issueDate: Date;
  subtype: "0100000" | "0200000"; // 0100000 قياسية B2B | 0200000 مبسطة B2C
  currency?: string;
  paymentMeansCode?: string; // 10 نقد | 30 تحويل | 48 بطاقة | 42 حساب
  seller: ZatcaParty;
  buyer?: ZatcaParty | null;
  originalInvoiceNumber?: string | null;
  reason?: string | null;
  icv: number;
  pih?: string | null;
  lines: ZatcaUblLine[];
  subtotalQirsh: number;
  discountQirsh: number;
  taxAmountQirsh: number;
  totalQirsh: number;
  prepaidQirsh?: number;
};

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function money2(qirsh: number): string {
  return (qirsh / 100).toFixed(2);
}

function isoDateUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isoTimeUtc(d: Date): string {
  return d.toISOString().slice(11, 19);
}

function isoUtcNoMs(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function typeCodeForKind(kind: ZatcaDocKind): "388" | "381" | "383" {
  if (kind === "CREDIT_NOTE") return "381";
  if (kind === "DEBIT_NOTE") return "383";
  return "388";
}

function renderPartyXml(tag: "AccountingSupplierParty" | "AccountingCustomerParty", p: ZatcaParty): string {
  const cc = p.countryCode || "SA";
  const parts: string[] = [`<cac:${tag}><cac:Party>`];
  if (p.crNumber) {
    parts.push(`<cac:PartyIdentification><cbc:ID schemeID="CRN">${xmlEsc(p.crNumber)}</cbc:ID></cac:PartyIdentification>`);
  }
  parts.push(`<cac:PostalAddress>`);
  if (p.street) parts.push(`<cbc:StreetName>${xmlEsc(p.street)}</cbc:StreetName>`);
  if (p.buildingNo) parts.push(`<cbc:BuildingNumber>${xmlEsc(p.buildingNo)}</cbc:BuildingNumber>`);
  if (p.district) parts.push(`<cbc:CitySubdivisionName>${xmlEsc(p.district)}</cbc:CitySubdivisionName>`);
  if (p.city) parts.push(`<cbc:CityName>${xmlEsc(p.city)}</cbc:CityName>`);
  if (p.postalCode) parts.push(`<cbc:PostalZone>${xmlEsc(p.postalCode)}</cbc:PostalZone>`);
  parts.push(`<cac:Country><cbc:IdentificationCode>${xmlEsc(cc)}</cbc:IdentificationCode></cac:Country>`);
  parts.push(`</cac:PostalAddress>`);
  if (p.vatNumber) {
    parts.push(
      `<cac:PartyTaxScheme><cbc:CompanyID>${xmlEsc(p.vatNumber)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`,
    );
  }
  parts.push(`<cac:PartyLegalEntity><cbc:RegistrationName>${xmlEsc(p.name)}</cbc:RegistrationName></cac:PartyLegalEntity>`);
  parts.push(`</cac:Party></cac:${tag}>`);
  return parts.join("");
}

/**
 * مولّد مستندات UBL 2.1 XML حتمي بايتًا ببايت وفق مواصفات ZATCA Phase 2.
 */
export function buildZatcaUblXml(req: ZatcaUblRequest): string {
  const currency = req.currency ?? "SAR";
  const typeCode = typeCodeForKind(req.kind);
  const pih = req.pih || ZATCA_GENESIS_PIH;
  const prepaid = req.prepaidQirsh ?? 0;
  const payable = Math.max(0, req.totalQirsh - prepaid);

  // تجميع الضرائب حسب فئة الضريبة (S / Z / E / O)
  const taxGroups = new Map<string, { category: string; rate: number; taxable: number; tax: number }>();
  for (const l of req.lines) {
    const key = `${l.taxCategory}:${l.taxRate}`;
    const g = taxGroups.get(key) ?? { category: l.taxCategory, rate: l.taxRate, taxable: 0, tax: 0 };
    g.taxable += l.lineExtensionQirsh;
    g.tax += l.taxAmountQirsh;
    taxGroups.set(key, g);
  }
  if (taxGroups.size === 0) {
    taxGroups.set("S:15", { category: "S", rate: 15, taxable: req.subtotalQirsh, tax: req.taxAmountQirsh });
  }

  const out: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>\n`,
    `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" `,
    `xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" `,
    `xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" `,
    `xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">`,
    `<cbc:ProfileID>reporting:1.0</cbc:ProfileID>`,
    `<cbc:ID>${xmlEsc(req.number)}</cbc:ID>`,
    `<cbc:UUID>${xmlEsc(req.uuid)}</cbc:UUID>`,
    `<cbc:IssueDate>${isoDateUtc(req.issueDate)}</cbc:IssueDate>`,
    `<cbc:IssueTime>${isoTimeUtc(req.issueDate)}</cbc:IssueTime>`,
    `<cbc:InvoiceTypeCode name="${req.subtype}">${typeCode}</cbc:InvoiceTypeCode>`,
    `<cbc:DocumentCurrencyCode>${xmlEsc(currency)}</cbc:DocumentCurrencyCode>`,
    `<cbc:TaxCurrencyCode>${xmlEsc(currency)}</cbc:TaxCurrencyCode>`,
  ];

  if (req.originalInvoiceNumber && (req.kind === "CREDIT_NOTE" || req.kind === "DEBIT_NOTE")) {
    out.push(
      `<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${xmlEsc(req.originalInvoiceNumber)}</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>`,
    );
  }

  // ICV & PIH (إلزامي في المرحلة الثانية)
  out.push(
    `<cac:AdditionalDocumentReference><cbc:ID>ICV</cbc:ID><cbc:UUID>${req.icv}</cbc:UUID></cac:AdditionalDocumentReference>`,
    `<cac:AdditionalDocumentReference><cbc:ID>PIH</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${xmlEsc(pih)}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`,
  );

  out.push(renderPartyXml("AccountingSupplierParty", req.seller));
  if (req.buyer) {
    out.push(renderPartyXml("AccountingCustomerParty", req.buyer));
  }

  out.push(`<cac:PaymentMeans><cbc:PaymentMeansCode>${xmlEsc(req.paymentMeansCode ?? "10")}</cbc:PaymentMeansCode>`);
  if (req.reason && (req.kind === "CREDIT_NOTE" || req.kind === "DEBIT_NOTE")) {
    out.push(`<cbc:InstructionNote>${xmlEsc(req.reason)}</cbc:InstructionNote>`);
  }
  out.push(`</cac:PaymentMeans>`);

  // TaxTotal
  out.push(
    `<cac:TaxTotal><cbc:TaxAmount currencyID="${xmlEsc(currency)}">${money2(req.taxAmountQirsh)}</cbc:TaxAmount></cac:TaxTotal>`,
  );
  out.push(`<cac:TaxTotal><cbc:TaxAmount currencyID="${xmlEsc(currency)}">${money2(req.taxAmountQirsh)}</cbc:TaxAmount>`);
  for (const g of taxGroups.values()) {
    out.push(
      `<cac:TaxSubtotal>` +
        `<cbc:TaxableAmount currencyID="${xmlEsc(currency)}">${money2(g.taxable)}</cbc:TaxableAmount>` +
        `<cbc:TaxAmount currencyID="${xmlEsc(currency)}">${money2(g.tax)}</cbc:TaxAmount>` +
        `<cac:TaxCategory><cbc:ID>${g.category}</cbc:ID><cbc:Percent>${g.rate.toFixed(2)}</cbc:Percent>` +
        `<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>` +
        `</cac:TaxSubtotal>`,
    );
  }
  out.push(`</cac:TaxTotal>`);

  // LegalMonetaryTotal
  const lineExtSum = req.lines.reduce((s, l) => s + l.lineExtensionQirsh, 0) || req.subtotalQirsh;
  out.push(
    `<cac:LegalMonetaryTotal>` +
      `<cbc:LineExtensionAmount currencyID="${xmlEsc(currency)}">${money2(lineExtSum)}</cbc:LineExtensionAmount>` +
      `<cbc:TaxExclusiveAmount currencyID="${xmlEsc(currency)}">${money2(req.subtotalQirsh)}</cbc:TaxExclusiveAmount>` +
      `<cbc:TaxInclusiveAmount currencyID="${xmlEsc(currency)}">${money2(req.totalQirsh)}</cbc:TaxInclusiveAmount>` +
      `<cbc:AllowanceTotalAmount currencyID="${xmlEsc(currency)}">${money2(req.discountQirsh)}</cbc:AllowanceTotalAmount>` +
      `<cbc:PrepaidAmount currencyID="${xmlEsc(currency)}">${money2(prepaid)}</cbc:PrepaidAmount>` +
      `<cbc:PayableAmount currencyID="${xmlEsc(currency)}">${money2(payable)}</cbc:PayableAmount>` +
      `</cac:LegalMonetaryTotal>`,
  );

  // InvoiceLines
  for (const l of req.lines) {
    const rounding = l.lineExtensionQirsh + l.taxAmountQirsh;
    out.push(
      `<cac:InvoiceLine>` +
        `<cbc:ID>${l.id}</cbc:ID>` +
        `<cbc:InvoicedQuantity unitCode="${xmlEsc(l.unitCode ?? "PCE")}">${l.qty.toFixed(3)}</cbc:InvoicedQuantity>` +
        `<cbc:LineExtensionAmount currencyID="${xmlEsc(currency)}">${money2(l.lineExtensionQirsh)}</cbc:LineExtensionAmount>` +
        `<cac:TaxTotal>` +
        `<cbc:TaxAmount currencyID="${xmlEsc(currency)}">${money2(l.taxAmountQirsh)}</cbc:TaxAmount>` +
        `<cbc:RoundingAmount currencyID="${xmlEsc(currency)}">${money2(rounding)}</cbc:RoundingAmount>` +
        `</cac:TaxTotal>` +
        `<cac:Item><cbc:Name>${xmlEsc(l.name)}</cbc:Name>` +
        `<cac:ClassifiedTaxCategory><cbc:ID>${l.taxCategory}</cbc:ID><cbc:Percent>${l.taxRate.toFixed(2)}</cbc:Percent>` +
        `<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item>` +
        `<cac:Price><cbc:PriceAmount currencyID="${xmlEsc(currency)}">${money2(l.unitPriceQirsh)}</cbc:PriceAmount>` +
        (l.discountQirsh && l.discountQirsh > 0
          ? `<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>discount</cbc:AllowanceChargeReason><cbc:Amount currencyID="${xmlEsc(currency)}">${money2(l.discountQirsh)}</cbc:Amount></cac:AllowanceCharge>`
          : "") +
        `</cac:Price>` +
        `</cac:InvoiceLine>`,
    );
  }

  out.push(`</Invoice>`);
  return out.join("");
}

/** حساب بصمة SHA-256 لمستند XML بترميز Base64 (تُستخدم كـTag 6 وكـPIH للفاتورة التالية) */
export function hashInvoiceXml(xml: string): string {
  return crypto.createHash("sha256").update(xml, "utf8").digest("base64");
}

/** توليد زوج مفاتيح ECDSA (P-256 / secp256r1) لتوقيع الفواتير */
export function generateZatcaKeyPair(): { privateKeyPem: string; publicKeyPem: string; publicKeyDerB64: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const pubDer = crypto.createPublicKey(publicKey).export({ type: "spki", format: "der" });
  return {
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
    publicKeyDerB64: Buffer.from(pubDer).toString("base64"),
  };
}

/** توقيع بصمة الفاتورة باستخدام ECDSA-SHA256 */
export function signInvoiceHash(xmlHashB64: string, privateKeyPem: string): string {
  const sign = crypto.createSign("SHA256");
  sign.update(Buffer.from(xmlHashB64, "utf8"));
  sign.end();
  return sign.sign(privateKeyPem).toString("base64");
}

/** التحقق من صحة التوقيع الإلكتروني ECDSA */
export function verifyInvoiceSignature(xmlHashB64: string, signatureB64: string, publicKeyPem: string): boolean {
  try {
    const verify = crypto.createVerify("SHA256");
    verify.update(Buffer.from(xmlHashB64, "utf8"));
    verify.end();
    return verify.verify(publicKeyPem, Buffer.from(signatureB64, "base64"));
  } catch {
    return false;
  }
}

/**
 * بناء رمز QR للمرحلة الثانية بوسوم TLV الرسمية (1 حتى 9):
 * 1: اسم البائع | 2: الرقم الضريبي | 3: الطابع الزمني UTC | 4: الإجمالي بالضريبة | 5: مبلغ الضريبة
 * 6: بصمة XML SHA-256 | 7: توقيع ECDSA | 8: المفتاح العام ECDSA | 9: توقيع شهادة الختم (اختياري للمبسطة)
 */
export function buildZatcaPhase2QrBase64(opts: {
  sellerName: string;
  vatNumber: string;
  date: Date;
  totalQirsh: number;
  vatQirsh: number;
  xmlHashB64: string;
  ecdsaSignatureB64: string;
  publicKeyDer: Buffer;
  caStampSignature?: Buffer;
}): string {
  const segments: Buffer[] = [
    tlvSegment(1, Buffer.from(opts.sellerName, "utf8")),
    tlvSegment(2, Buffer.from(opts.vatNumber, "utf8")),
    tlvSegment(3, Buffer.from(isoUtcNoMs(opts.date), "utf8")),
    tlvSegment(4, Buffer.from(money2(opts.totalQirsh), "utf8")),
    tlvSegment(5, Buffer.from(money2(opts.vatQirsh), "utf8")),
    tlvSegment(6, Buffer.from(opts.xmlHashB64, "utf8")),
    tlvSegment(7, Buffer.from(opts.ecdsaSignatureB64, "utf8")),
    tlvSegment(8, opts.publicKeyDer),
  ];
  if (opts.caStampSignature && opts.caStampSignature.length > 0 && opts.caStampSignature.length <= 255) {
    segments.push(tlvSegment(9, opts.caStampSignature));
  }
  return Buffer.concat(segments).toString("base64");
}

/** فك ترميز والتحقق من بنية أي رمز QR ZATCA (مرحلة 1 أو 2) */
export function decodeZatcaQrTlv(base64: string): Array<{ tag: number; length: number; utf8: string; hex: string }> {
  const buf = Buffer.from(base64, "base64");
  const out: Array<{ tag: number; length: number; utf8: string; hex: string }> = [];
  let i = 0;
  while (i < buf.length) {
    if (i + 2 > buf.length) throw new Error("TRUNCATED_TLV_HEADER");
    const tag = buf[i]!;
    const length = buf[i + 1]!;
    i += 2;
    if (i + length > buf.length) throw new Error("TRUNCATED_TLV_VALUE");
    const val = buf.subarray(i, i + length);
    i += length;
    out.push({ tag, length, utf8: val.toString("utf8"), hex: val.toString("hex") });
  }
  return out;
}

export const ZATCA_ENDPOINTS = {
  SANDBOX: "https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal",
  SIMULATION: "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation",
  PRODUCTION: "https://gw-fatoora.zatca.gov.sa/e-invoicing/core",
} as const;

/**
 * عميل الربط الفعلي مع واجهات ZATCA Fatoora (Clearance للفواتير القياسية، Reporting للمبسطة).
 * لا يُرجع حالة CLEARED/REPORTED إلا باستجابة HTTP 200/202 فعلية من بوابة ZATCA.
 */
export async function submitInvoiceToZatcaPortal(opts: {
  env: "SANDBOX" | "SIMULATION" | "PRODUCTION";
  operation: "REPORTING" | "CLEARANCE" | "COMPLIANCE";
  csidToken: string;
  csidSecret: string;
  invoiceHash: string;
  uuid: string;
  ublXml: string;
}): Promise<{ ok: boolean; httpStatus: number; status: "REPORTED" | "CLEARED" | "REJECTED" | "ERROR"; body: unknown }> {
  const base = ZATCA_ENDPOINTS[opts.env];
  const path =
    opts.operation === "CLEARANCE"
      ? "/invoices/clearance/single"
      : opts.operation === "COMPLIANCE"
        ? "/compliance/invoices"
        : "/invoices/reporting/single";

  const authHeader = "Basic " + Buffer.from(`${opts.csidToken}:${opts.csidSecret}`).toString("base64");
  const payload = {
    invoiceHash: opts.invoiceHash,
    uuid: opts.uuid,
    invoice: Buffer.from(opts.ublXml, "utf8").toString("base64"),
  };

  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Accept-Version": "V2",
        "Accept-Language": "ar",
        ...(opts.operation === "CLEARANCE" ? { "Clearance-Status": "1" } : {}),
        Authorization: authHeader,
      },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // keep raw text
    }
    if (res.ok) {
      return {
        ok: true,
        httpStatus: res.status,
        status: opts.operation === "CLEARANCE" ? "CLEARED" : "REPORTED",
        body,
      };
    }
    return { ok: false, httpStatus: res.status, status: "REJECTED", body };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      status: "ERROR",
      body: { error: err instanceof Error ? err.message : "NETWORK_ERROR" },
    };
  }
}
