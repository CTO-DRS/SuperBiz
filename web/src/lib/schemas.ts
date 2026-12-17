/**
 * تحقق zod موحد لكل مسارات الكتابة — العقد الوحيد للمدخلات.
 * G2: المال قروش Int في المسارات المالية؛ أي كسر عشري غير مشروع يُرفض بـ400 {code: INVALID_INPUT}.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

export const invoiceItemSchema = z.object({
  productId: z.string().min(1).nullish(),
  desc: z.string().max(200, "وصف البند أطول من الحد (200)").optional(),
  qty: z.number().positive("الكمية يجب أن تكون أكبر من صفر"),
  unitPrice: z.number().min(0, "السعر لا يكون سالبًا").optional(),
  discount: z.number().min(0, "الخصم لا يكون سالبًا").optional(),
  taxCategory: z.enum(["S", "Z", "E", "O"]).optional(),
  lotNumber: z.string().max(60).nullish(),
});

export const paymentSplitSchema = z.object({
  method: z.enum(["CASH", "CARD", "TRANSFER", "CHEQUE"]),
  treasuryId: z.string().min(1).nullish(),
  amount: z.number().int().positive(),
});

export const invoiceCreateSchema = z.object({
  items: z.array(invoiceItemSchema).min(1, "أضف بندًا واحدًا على الأقل بكمية أكبر من صفر"),
  type: z.enum(["SALE", "RETURN", "PURCHASE", "PURCHASE_RETURN", "CREDIT_NOTE", "DEBIT_NOTE"]).optional(),
  originalInvoiceId: z.string().min(1).nullish(),
  credit: z.boolean().optional(),
  taxRate: z.number().int("نسبة الضريبة عدد صحيح").min(0, "الضريبة بين 0 و100").max(100, "الضريبة بين 0 و100").optional(),
  partyId: z.string().min(1).nullish(),
  branchId: z.string().min(1).nullish(),
  warehouseId: z.string().min(1).nullish(),
  shiftId: z.string().min(1).nullish(),
  landedCost: z.number().int().min(0).optional(),
  paymentMeansCode: z.enum(["10", "30", "42", "48"]).optional(),
  paymentSplits: z.array(paymentSplitSchema).optional(),
  invoiceSubtype: z.enum(["0100000", "0200000"]).optional(),
  note: z.string().max(300).nullish(),
  date: z.string().datetime().optional(),
});

export const invoiceCancelSchema = z.object({
  id: z.string().min(1, "id مطلوب"),
});

export const productCreateSchema = z.object({
  name: z.string().trim().min(1, "اسم المنتج مطلوب").max(120, "الاسم أطول من الحد (120)"),
  sku: z.string().max(40, "رمز SKU أطول من الحد (40)").optional(),
  barcode: z.string().max(60, "الباركود أطول من الحد (60)").nullish(),
  unit: z.string().max(20).optional(),
  category: z.string().max(40).optional(),
  costPrice: z.number().min(0, "سعر التكلفة لا يكون سالبًا").optional(),
  salePrice: z.number().min(0, "سعر البيع لا يكون سالبًا").optional(),
  stockQty: z.number().min(0, "الجرد لا يكون سالبًا").optional(),
  reorderLevel: z.number().min(0, "حد الطلب لا يكون سالبًا").optional(),
  warehouseId: z.string().min(1).nullish(),
  hasVariants: z.boolean().optional(),
  isComposite: z.boolean().optional(),
  trackLot: z.boolean().optional(),
  trackSerial: z.boolean().optional(),
  uomConversionsJson: z.string().max(2000).nullish(),
  variantsJson: z.string().max(2000).nullish(),
  bomItemsJson: z.string().max(2000).nullish(),
});

export const productPatchSchema = z.object({
  id: z.string().min(1, "id مطلوب"),
  name: z.string().min(1, "الاسم لا يكون فارغًا").max(120).optional(),
  category: z.string().max(40).optional(),
  unit: z.string().max(20).optional(),
  costPrice: z.number().min(0, "سعر التكلفة لا يكون سالبًا").optional(),
  salePrice: z.number().min(0, "سعر البيع لا يكون سالبًا").optional(),
  stockQty: z.number().min(0, "الجرد لا يكون سالبًا").optional(),
  reorderLevel: z.number().min(0, "حد الطلب لا يكون سالبًا").optional(),
  archived: z.boolean().optional(),
});

export const partyCreateSchema = z.object({
  name: z.string().trim().min(1, "اسم الطرف مطلوب").max(120, "الاسم أطول من الحد (120)"),
  phone: z.string().max(30, "الهاتف أطول من الحد (30)").nullish(),
  email: z.string().max(120).nullish(),
  type: z.number().int().min(0, "النوع 0 عميل / 1 مورد / 2 كلاهما").max(2, "النوع 0 عميل / 1 مورد / 2 كلاهما").optional(),
  taxNumber: z.string().max(20, "الرقم الضريبي أطول من الحد (20)").nullish(),
  crNumber: z.string().max(20).nullish(),
  city: z.string().max(60).nullish(),
  street: z.string().max(120).nullish(),
  creditLimit: z.number().int().min(0).optional(),
});

export const paymentCreateSchema = z.object({
  invoiceId: z.string().min(1).nullish(),
  partyId: z.string().min(1).nullish(),
  treasuryId: z.string().min(1).nullish(),
  direction: z.enum(["IN", "OUT"]).optional(),
  amount: z.number().int("مبلغ السدَّاد بالقروش (عدد صحيح) — لا كسور عشرية في المال").positive("المبلغ يجب أن يكون أكبر من صفر"),
  method: z.string().max(12).optional(),
  note: z.string().max(200, "الملاحظة أطول من الحد (200)").nullish(),
});

export const expenseCreateSchema = z.object({
  title: z.string().min(1, "عنوان المصروف مطلوب").max(120, "العنوان أطول من الحد (120)"),
  category: z.string().max(40).optional(),
  amount: z.number().positive("المبلغ يجب أن يكون أكبر من صفر"),
  accountCode: z.string().max(16).optional(),
  costCenterId: z.string().min(1).nullish(),
  treasuryId: z.string().min(1).nullish(),
  note: z.string().max(200, "الملاحظة أطول من الحد (200)").nullish(),
});

// ============================================================================
// ERP Schemas — Accounting, Inventory, Commercial, Treasury, POS, HR, Assets, ZATCA, Companies, Users, Sync
// ============================================================================

export const accountCreateSchema = z.object({
  code: z.string().trim().min(2).max(16),
  name: z.string().trim().min(1).max(120),
  nameEn: z.string().max(120).nullish(),
  type: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]),
  normalBalance: z.enum(["DEBIT", "CREDIT"]).optional(),
  parentCode: z.string().max(16).nullish(),
  isControl: z.boolean().optional(),
});

export const manualJournalSchema = z.object({
  date: z.string().optional(),
  memo: z.string().trim().min(1, "البيان مطلوب").max(300),
  refType: z.string().max(30).optional(),
  currency: z.string().max(6).optional(),
  fxRateMicros: z.number().int().positive().optional(),
  lines: z
    .array(
      z.object({
        account: z.string().trim().min(1),
        debit: z.number().int().min(0),
        credit: z.number().int().min(0),
        costCenterId: z.string().min(1).nullish(),
        partyId: z.string().min(1).nullish(),
        memo: z.string().max(200).nullish(),
      }),
    )
    .min(2, "القيد المحاسبي يتطلب سطرين على الأقل"),
});

export const journalReverseSchema = z.object({
  entryId: z.string().min(1),
  date: z.string().optional(),
  reason: z.string().max(200).optional(),
});

export const openingBalanceSchema = z.object({
  date: z.string().optional(),
  balances: z
    .array(
      z.object({
        account: z.string().trim().min(1),
        debit: z.number().int().min(0),
        credit: z.number().int().min(0),
      }),
    )
    .min(1),
});

export const costCenterSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(100),
});

export const fiscalPeriodCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  startDate: z.string().min(8),
  endDate: z.string().min(8),
});

export const fiscalPeriodCloseSchema = z.object({
  periodId: z.string().min(1),
});

export const warehouseCreateSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(1).max(100),
  branchId: z.string().min(1).nullish(),
});

export const stockTransferSchema = z.object({
  fromWarehouseId: z.string().min(1),
  toWarehouseId: z.string().min(1),
  items: z.array(z.object({ productId: z.string().min(1), qty: z.number().positive() })).min(1),
  note: z.string().max(200).optional(),
});

export const stockCountSchema = z.object({
  warehouseId: z.string().min(1),
  lines: z.array(z.object({ productId: z.string().min(1), countedQty: z.number().min(0) })).min(1),
  note: z.string().max(200).optional(),
});

export const commercialDocCreateSchema = z.object({
  kind: z.enum(["QUOTATION", "SALES_ORDER", "PURCHASE_REQUEST", "PURCHASE_ORDER"]),
  partyId: z.string().min(1).nullish(),
  warehouseId: z.string().min(1).nullish(),
  validUntil: z.string().nullish(),
  discount: z.number().int().min(0).optional(),
  taxRate: z.number().int().min(0).max(100).optional(),
  note: z.string().max(300).nullish(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1).nullish(),
        desc: z.string().min(1).max(200),
        qty: z.number().positive(),
        unitPrice: z.number().int().min(0),
        discount: z.number().int().min(0).optional(),
      }),
    )
    .min(1),
});

export const treasuryAccountSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["CASHBOX", "BANK"]),
  accountCode: z.string().max(16).optional(),
  currency: z.string().max(6).optional(),
  bankName: z.string().max(100).nullish(),
  iban: z.string().max(40).nullish(),
});

export const treasuryVoucherSchema = z.object({
  kind: z.enum(["RECEIPT", "PAYMENT", "TRANSFER"]),
  treasuryId: z.string().min(1),
  targetTreasuryId: z.string().min(1).nullish(),
  partyId: z.string().min(1).nullish(),
  counterAccount: z.string().max(16).nullish(),
  amount: z.number().int().positive(),
  memo: z.string().max(240).nullish(),
});

export const bankReconcileSchema = z.object({
  treasuryId: z.string().min(1),
  statementDate: z.string().optional(),
  statementBalance: z.number().int(),
  matchedIds: z.array(z.string()).optional(),
  note: z.string().max(240).nullish(),
});

export const posShiftOpenSchema = z.object({
  openingCash: z.number().int().min(0),
  treasuryId: z.string().min(1).nullish(),
});

export const posShiftCloseSchema = z.object({
  shiftId: z.string().min(1),
  actualCash: z.number().int().min(0),
  note: z.string().max(240).nullish(),
});

export const heldCartSchema = z.object({
  label: z.string().trim().min(1).max(80),
  partyId: z.string().min(1).nullish(),
  items: z.array(z.record(z.string(), z.unknown())).min(1),
  discount: z.number().int().min(0).optional(),
  note: z.string().max(200).nullish(),
});

export const employeeCreateSchema = z.object({
  code: z.string().trim().min(1).max(24),
  fullName: z.string().trim().min(1).max(120),
  jobTitle: z.string().max(80).optional(),
  department: z.string().max(80).optional(),
  baseSalary: z.number().int().min(0),
  allowances: z.number().int().min(0).optional(),
  deductions: z.number().int().min(0).optional(),
  bankIban: z.string().max(40).nullish(),
});

export const payrollRunSchema = z.object({
  periodMonth: z.string().regex(/^\d{4}-\d{2}$/, "صيغة الشهر يجب أن تكون YYYY-MM"),
  treasuryId: z.string().min(1).nullish(),
});

export const fixedAssetCreateSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(1).max(120),
  category: z.string().max(60).optional(),
  purchaseDate: z.string().optional(),
  purchaseCost: z.number().int().positive(),
  salvageValue: z.number().int().min(0).optional(),
  usefulLifeMonths: z.number().int().min(1).max(600),
  postAcquisitionJournal: z.boolean().optional(),
  paymentAccount: z.string().max(16).optional(),
});

export const depreciationRunSchema = z.object({
  assetId: z.string().min(1).nullish(),
  months: z.number().int().min(1).max(12).default(1),
});

export const zatcaConfigSchema = z.object({
  env: z.enum(["PHASE1", "SANDBOX", "SIMULATION", "PRODUCTION"]),
  sellerName: z.string().max(120).optional(),
  vatNumber: z.string().max(20).optional(),
  crNumber: z.string().max(20).nullish(),
  city: z.string().max(60).nullish(),
  street: z.string().max(120).nullish(),
  csidToken: z.string().max(4000).nullish(),
  csidSecret: z.string().max(4000).nullish(),
});

export const zatcaSubmitSchema = z.object({
  invoiceId: z.string().min(1),
  operation: z.enum(["REPORTING", "CLEARANCE", "COMPLIANCE"]).default("REPORTING"),
});

export const companyCreateSchema = z.object({
  code: z.string().trim().min(2).max(24),
  name: z.string().trim().min(1).max(120),
  nameEn: z.string().max(120).nullish(),
  taxNumber: z.string().max(20).nullish(),
  crNumber: z.string().max(20).nullish(),
  city: z.string().max(60).nullish(),
  street: z.string().max(120).nullish(),
  baseCurrency: z.string().max(6).optional(),
  inventoryMethod: z.enum(["WEIGHTED_AVERAGE", "FIFO"]).optional(),
});

export const branchCreateSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(1).max(100),
  address: z.string().max(200).nullish(),
  phone: z.string().max(30).nullish(),
});

export const exchangeRateSchema = z.object({
  fromCode: z.string().trim().min(3).max(6),
  toCode: z.string().trim().min(3).max(6),
  rateMicros: z.number().int().positive(),
});

export const intercompanyTransferSchema = z.object({
  fromCompanyId: z.string().min(1),
  toCompanyId: z.string().min(1),
  amount: z.number().int().positive(),
  currency: z.string().max(6).optional(),
  memo: z.string().trim().min(1).max(240),
});

export const userCreateSchema = z.object({
  username: z.string().trim().min(3).max(40),
  fullName: z.string().trim().min(1).max(120),
  email: z.string().email().nullish().or(z.literal("")),
  password: z.string().min(8, "كلمة المرور يجب ألا تقل عن 8 أحرف"),
  role: z.enum(["ADMIN", "CFO", "ACCOUNTANT", "CASHIER", "WAREHOUSE", "SALES", "PURCHASING", "AUDITOR", "LIMITED"]),
  branchId: z.string().min(1).nullish(),
  warehouseId: z.string().min(1).nullish(),
});

export const userPatchSchema = z.object({
  id: z.string().min(1),
  fullName: z.string().trim().min(1).max(120).optional(),
  role: z.enum(["ADMIN", "CFO", "ACCOUNTANT", "CASHIER", "WAREHOUSE", "SALES", "PURCHASING", "AUDITOR", "LIMITED"]).optional(),
  active: z.boolean().optional(),
  branchId: z.string().min(1).nullish(),
  warehouseId: z.string().min(1).nullish(),
  password: z.string().min(8).optional(),
});

export const syncBatchSchema = z.object({
  deviceId: z.string().trim().min(1).max(80),
  operations: z
    .array(
      z.object({
        clientOpId: z.string().trim().min(1).max(100),
        opType: z.enum(["SALE", "EXPENSE"]),
        clientTimestamp: z.string().optional(),
        payload: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(100),
});

export type ParseResult<T> = { ok: true; data: T } | { ok: false; res: NextResponse };

export function parseJsonWith<T>(schema: z.ZodType<T>, body: unknown): ParseResult<T> {
  const r = schema.safeParse(body);
  if (r.success) return { ok: true, data: r.data };
  const first = r.error.issues[0];
  const path = first && first.path.length ? `${first.path.join(".")}: ` : "";
  return {
    ok: false,
    res: NextResponse.json(
      { error: `${path}${first?.message ?? "مدخلات غير صالحة"}`, code: "INVALID_INPUT" },
      { status: 400 },
    ),
  };
}
