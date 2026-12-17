import { describe, expect, it } from "vitest";
import {
  generateZatcaKeyPair,
  buildZatcaUblXml,
  hashInvoiceXml,
  signInvoiceHash,
  verifyInvoiceSignature,
  buildZatcaPhase2QrBase64,
  decodeZatcaQrTlv,
} from "@/lib/zatca-phase2";
import { ZATCA_GENESIS_PIH } from "@/lib/erp/bootstrap";
import { roleHasPermission, ROLE_PERMISSIONS } from "@/lib/erp/rbac";
import { buildCsv, buildExcelXml } from "@/lib/erp/exports";

describe("ZATCA Phase 2 — UBL 2.1 XML + PIH + ECDSA P-256 + QR TLV Tags 1–9", () => {
  it("يولّد زوج مفاتيح ECDSA P-256 ويوقّع تجزئة UBL 2.1 XML ويبني QR بتسعة وسوم TLV", () => {
    const keys = generateZatcaKeyPair();
    expect(keys.privateKeyPem).toContain("PRIVATE KEY");
    expect(keys.publicKeyDerB64.length).toBeGreaterThan(20);

    const issueDate = new Date("2026-12-17T14:30:00Z");
    const xml = buildZatcaUblXml({
      kind: "INVOICE",
      uuid: "11111111-2222-4333-8444-555555555555",
      number: "INV-2026-0001",
      icv: 1,
      pih: ZATCA_GENESIS_PIH,
      issueDate,
      subtype: "0200000",
      currency: "SAR",
      seller: {
        name: "شركة سوبر بيز للتجارة",
        vatNumber: "310123456700003",
        city: "الرياض",
        countryCode: "SA",
      },
      subtotalQirsh: 10000,
      discountQirsh: 0,
      taxAmountQirsh: 1500,
      totalQirsh: 11500,
      lines: [
        {
          id: 1,
          name: "جهاز نقاط بيع",
          qty: 1,
          unitPriceQirsh: 10000,
          lineExtensionQirsh: 10000,
          taxCategory: "S",
          taxRate: 15,
          taxAmountQirsh: 1500,
        },
      ],
    });

    expect(xml).toContain("<Invoice");
    expect(xml).toContain("<cbc:UUID>11111111-2222-4333-8444-555555555555</cbc:UUID>");
    expect(xml).toContain(ZATCA_GENESIS_PIH);

    const hashBase64 = hashInvoiceXml(xml);
    expect(Buffer.from(hashBase64, "base64").length).toBe(32);

    const sigBase64 = signInvoiceHash(hashBase64, keys.privateKeyPem);
    expect(verifyInvoiceSignature(hashBase64, sigBase64, keys.publicKeyPem)).toBe(true);
    expect(verifyInvoiceSignature("tampered", sigBase64, keys.publicKeyPem)).toBe(false);

    const qrBase64 = buildZatcaPhase2QrBase64({
      sellerName: "شركة سوبر بيز للتجارة",
      vatNumber: "310123456700003",
      date: issueDate,
      totalQirsh: 11500,
      vatQirsh: 1500,
      xmlHashB64: hashBase64,
      ecdsaSignatureB64: sigBase64,
      publicKeyDer: Buffer.from(keys.publicKeyDerB64, "base64"),
      caStampSignature: Buffer.from(sigBase64, "base64"),
    });

    const decoded = decodeZatcaQrTlv(qrBase64);
    expect(decoded.map((x) => x.tag)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(decoded[0].utf8).toBe("شركة سوبر بيز للتجارة");
    expect(decoded[1].utf8).toBe("310123456700003");
    expect(decoded[3].utf8).toBe("115.00");
    expect(decoded[4].utf8).toBe("15.00");
    expect(decoded[5].utf8).toBe(hashBase64);
  });
});

describe("مصفوفة صلاحيات RBAC ذات الـ 9 أدوار (Least Privilege)", () => {
  it("يفرض أقل صلاحية ممكنة لكل دور بدقة", () => {
    expect(Object.keys(ROLE_PERMISSIONS)).toHaveLength(9);
    expect(roleHasPermission("ADMIN", "admin:users")).toBe(true);
    expect(roleHasPermission("ADMIN", "admin:backup")).toBe(true);
    expect(roleHasPermission("CFO", "accounting:close")).toBe(true);

    expect(roleHasPermission("LIMITED", "dashboard:read")).toBe(true);
    expect(roleHasPermission("LIMITED", "accounting:write")).toBe(false);
    expect(roleHasPermission("LIMITED", "sales:write")).toBe(false);

    expect(roleHasPermission("AUDITOR", "audit:read")).toBe(true);
    expect(roleHasPermission("AUDITOR", "accounting:read")).toBe(true);
    expect(roleHasPermission("AUDITOR", "accounting:write")).toBe(false);

    expect(roleHasPermission("CASHIER", "pos:operate")).toBe(true);
    expect(roleHasPermission("CASHIER", "accounting:close")).toBe(false);
    expect(roleHasPermission("CASHIER", "admin:users")).toBe(false);

    expect(roleHasPermission("ACCOUNTANT", "accounting:write")).toBe(true);
    expect(roleHasPermission("ACCOUNTANT", "accounting:reverse")).toBe(true);
    expect(roleHasPermission("ACCOUNTANT", "admin:users")).toBe(false);
  });
});

describe("تصدير CSV وExcel RTL", () => {
  it("ينتج CSV بـ BOM UTF-8 وملف Excel XML بجدول RTL نظيف", () => {
    const csv = buildCsv(["الحساب", "المدين"], [["النقدية", "100.00"]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("النقدية");

    const xls = buildExcelXml("ميزان المراجعة", ["الحساب", "المدين"], [["النقدية", 100]]);
    expect(xls).toContain('ss:RightToLeft="1"');
    expect(xls).toContain("<Workbook");
    expect(xls).toContain("ميزان المراجعة");
  });
});
