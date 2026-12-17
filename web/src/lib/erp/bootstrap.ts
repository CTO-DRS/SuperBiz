/**
 * تهيئة الكيانات الأساسية للشركة (الشركة، الفرع الافتراضي، المستودع الافتراضي،
 * دليل الحسابات القياسي، الصناديق والبنوك، العملات، الفترة المالية المفتوحة، إعدادات ZATCA)
 * — بدون أي بيانات تجريبية وهمية.
 */
import { db } from "@/lib/db";
import { DEFAULT_COMPANY_ID } from "@/lib/erp/rbac";

export const STANDARD_ACCOUNTS = [
  // الأصول (ASSETS)
  { code: "1010", name: "النقدية بالصندوق", nameEn: "Cash on Hand", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "1020", name: "البنك الرئيسي", nameEn: "Main Bank Account", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "1030", name: "صندوق نقطة البيع", nameEn: "POS Cash Register", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "1200", name: "الذمم المدينة (العملاء)", nameEn: "Accounts Receivable", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: true },
  { code: "1250", name: "ذمم بين الشركات (مدينة)", nameEn: "Intercompany Receivable", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "1300", name: "المخزون السلعي", nameEn: "Merchandise Inventory", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: true },
  { code: "1400", name: "ضريبة القيمة المضافة — مدخلات", nameEn: "Input VAT Receivable", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "1500", name: "الأصول الثابتة", nameEn: "Fixed Assets", type: "ASSET", normalBalance: "DEBIT", isSystem: true, isControl: true },
  { code: "1590", name: "مجمع إهلاك الأصول الثابتة", nameEn: "Accumulated Depreciation", type: "ASSET", normalBalance: "CREDIT", isSystem: true, isControl: false },

  // الالتزامات (LIABILITIES)
  { code: "2100", name: "الذمم الدائنة (الموردون)", nameEn: "Accounts Payable", type: "LIABILITY", normalBalance: "CREDIT", isSystem: true, isControl: true },
  { code: "2150", name: "ذمم بين الشركات (دائنة)", nameEn: "Intercompany Payable", type: "LIABILITY", normalBalance: "CREDIT", isSystem: true, isControl: false },
  { code: "2200", name: "ضريبة القيمة المضافة المستحقة", nameEn: "Output VAT Payable", type: "LIABILITY", normalBalance: "CREDIT", isSystem: true, isControl: false },
  { code: "2300", name: "رواتب وأجور مستحقة", nameEn: "Accrued Salaries Payable", type: "LIABILITY", normalBalance: "CREDIT", isSystem: true, isControl: false },

  // حقوق الملكية (EQUITY)
  { code: "3000", name: "رأس المال", nameEn: "Share Capital", type: "EQUITY", normalBalance: "CREDIT", isSystem: true, isControl: false },
  { code: "3200", name: "الأرباح المبقاة", nameEn: "Retained Earnings", type: "EQUITY", normalBalance: "CREDIT", isSystem: true, isControl: false },
  { code: "3900", name: "حساب الأرصدة الافتتاحية", nameEn: "Opening Balance Equity", type: "EQUITY", normalBalance: "CREDIT", isSystem: true, isControl: false },

  // الإيرادات (REVENUE)
  { code: "4000", name: "إيرادات المبيعات", nameEn: "Sales Revenue", type: "REVENUE", normalBalance: "CREDIT", isSystem: true, isControl: false },
  { code: "4010", name: "مرتجعات ومسموحات المبيعات", nameEn: "Sales Returns & Allowances", type: "REVENUE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "4100", name: "إيرادات أخرى", nameEn: "Other Income", type: "REVENUE", normalBalance: "CREDIT", isSystem: true, isControl: false },

  // المصروفات (EXPENSES)
  { code: "5000", name: "تكلفة البضاعة المباعة", nameEn: "Cost of Goods Sold", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "5010", name: "فروقات وتسويات المخزون", nameEn: "Inventory Adjustments", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "5020", name: "مصروفات تشغيلية عامة", nameEn: "Operating Expenses", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "5030", name: "مصروف الرواتب والأجور", nameEn: "Salaries & Wages Expense", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "5040", name: "مصروفات الشحن والتخليص", nameEn: "Freight & Landed Costs", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "5050", name: "مصروف إهلاك الأصول الثابتة", nameEn: "Depreciation Expense", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "5060", name: "عجز وزيادة الصندوق", nameEn: "Cash Over / Short", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
  { code: "5070", name: "فروقات أسعار الصرف", nameEn: "FX Gain / Loss", type: "EXPENSE", normalBalance: "DEBIT", isSystem: true, isControl: false },
] as const;

const STANDARD_CURRENCIES = [
  { code: "SAR", name: "ريال سعودي", nameEn: "Saudi Riyal", symbol: "ر.س", decimals: 2, isBase: true },
  { code: "USD", name: "دولار أمريكي", nameEn: "US Dollar", symbol: "$", decimals: 2, isBase: false },
  { code: "EUR", name: "يورو", nameEn: "Euro", symbol: "€", decimals: 2, isBase: false },
  { code: "AED", name: "درهم إماراتي", nameEn: "UAE Dirham", symbol: "د.إ", decimals: 2, isBase: false },
] as const;

/** الزاتكا PIH الابتدائي الرسمي: Base64(SHA-256("0")) */
export const ZATCA_GENESIS_PIH = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==";

export async function ensureCompanyDefaults(
  companyId = DEFAULT_COMPANY_ID,
  opts?: { name?: string; nameEn?: string; code?: string; taxNumber?: string },
) {
  // 1) العملات الأساسية
  for (const c of STANDARD_CURRENCIES) {
    await db.currency.upsert({
      where: { code: c.code },
      create: c,
      update: {},
    });
  }

  // 2) الشركة
  const company = await db.company.upsert({
    where: { id: companyId },
    create: {
      id: companyId,
      code: opts?.code ?? (companyId === DEFAULT_COMPANY_ID ? "MAIN" : companyId.slice(0, 12).toUpperCase()),
      name: opts?.name ?? "شركة سوبر بيز للتجارة",
      nameEn: opts?.nameEn ?? "SuperBiz Trading Co.",
      taxNumber: opts?.taxNumber ?? "310123456700003",
      city: "الرياض",
      countryCode: "SA",
      baseCurrency: "SAR",
      inventoryMethod: "WEIGHTED_AVERAGE",
    },
    update: {},
  });

  // 3) الفرع الافتراضي
  const branch = await db.branch.upsert({
    where: { companyId_code: { companyId: company.id, code: "HQ" } },
    create: {
      companyId: company.id,
      code: "HQ",
      name: "الفرع الرئيسي",
      isDefault: true,
    },
    update: {},
  });

  // 4) المستودع الافتراضي
  const warehouse = await db.warehouse.upsert({
    where: { companyId_code: { companyId: company.id, code: "WH-MAIN" } },
    create: {
      companyId: company.id,
      branchId: branch.id,
      code: "WH-MAIN",
      name: "المستودع الرئيسي",
      isDefault: true,
    },
    update: {},
  });

  // 5) دليل الحسابات القياسي (Chart of Accounts)
  const existingAccounts = await db.account.count({ where: { companyId: company.id } });
  if (existingAccounts === 0) {
    for (const acc of STANDARD_ACCOUNTS) {
      await db.account.upsert({
        where: { companyId_code: { companyId: company.id, code: acc.code } },
        create: { companyId: company.id, ...acc },
        update: {},
      });
    }
  }

  // 6) الخزائن والحسابات البنكية الافتراضية
  await db.treasuryAccount.upsert({
    where: { companyId_code: { companyId: company.id, code: "CASH-MAIN" } },
    create: {
      companyId: company.id,
      branchId: branch.id,
      code: "CASH-MAIN",
      name: "الصندوق الرئيسي",
      kind: "CASHBOX",
      accountCode: "1010",
    },
    update: {},
  });
  await db.treasuryAccount.upsert({
    where: { companyId_code: { companyId: company.id, code: "BANK-MAIN" } },
    create: {
      companyId: company.id,
      branchId: branch.id,
      code: "BANK-MAIN",
      name: "الحساب البنكي الرئيسي",
      kind: "BANK",
      accountCode: "1020",
      bankName: "مصرف الراجحي",
    },
    update: {},
  });

  // 7) الفترة المالية المفتوحة للسنة الحالية
  const year = new Date().getUTCFullYear();
  await db.fiscalPeriod.upsert({
    where: { companyId_name: { companyId: company.id, name: `FY-${year}` } },
    create: {
      companyId: company.id,
      name: `FY-${year}`,
      startDate: new Date(Date.UTC(year, 0, 1, 0, 0, 0)),
      endDate: new Date(Date.UTC(year, 11, 31, 23, 59, 59)),
      status: "OPEN",
    },
    update: {},
  });

  // 8) إعدادات ZATCA
  await db.zatcaConfig.upsert({
    where: { companyId: company.id },
    create: {
      companyId: company.id,
      sellerName: company.name,
      vatNumber: company.taxNumber ?? "310123456700003",
      city: company.city ?? "الرياض",
      countryCode: company.countryCode,
      env: "PHASE1",
      lastIcv: 0,
      lastPih: ZATCA_GENESIS_PIH,
    },
    update: {},
  });

  return { company, branch, warehouse };
}
