/**
 * تهيئة النظام — لا تحقن بيانات تجريبية وهمية تلقائيًا أبدًا في قواعد البيانات الحقيقية.
 * - `ensureSeed()`: يضمن وجود الكيانات الهيكلية الأساسية (الشركة، الفرع، المستودع، دليل الحسابات،
 *   الخزائن، العملات، الفترة المالية المفتوحة، إعدادات ZATCA) فقط.
 * - `seedDemoData()`: اختيارية صراحةً فقط عند تفعيل SUPERBIZ_DEMO_SEED=1 أو طلب مستخدم صريح.
 */
import { db } from "@/lib/db";
import { postJournal, ACCOUNTS } from "@/lib/journal";
import { buildZatcaQrBase64, invoiceUuid } from "@/lib/zatca";
import { ensureCompanyDefaults } from "@/lib/erp/bootstrap";
import { DEFAULT_COMPANY_ID } from "@/lib/erp/rbac";

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEMO_PRODUCTS = [
  { name: "أرز بسمتي 5 كجم", sku: "GRN-001", category: "بقالة", unit: "كيس", costPrice: 4200, salePrice: 5500, stockQty: 90, reorderLevel: 10, barcode: "6281000000011" },
  { name: "زيت ذرة 1.5 لتر", sku: "GRN-002", category: "بقالة", unit: "عبوة", costPrice: 1800, salePrice: 2400, stockQty: 110, reorderLevel: 12, barcode: "6281000000028" },
  { name: "سكر ناعم 2 كجم", sku: "GRN-003", category: "بقالة", unit: "كيس", costPrice: 950, salePrice: 1300, stockQty: 140, reorderLevel: 20, barcode: "6281000000035" },
  { name: "حليب طويل الأجل 1 لتر", sku: "DRY-001", category: "ألبان", unit: "علبة", costPrice: 520, salePrice: 700, stockQty: 200, reorderLevel: 30, barcode: "6281000000042" },
  { name: "ماء قوارير 40×330 مل", sku: "BEV-001", category: "مشروبات", unit: "كرتون", costPrice: 2200, salePrice: 2900, stockQty: 120, reorderLevel: 15, barcode: "6281000000066" },
  { name: "شاي أحمر 100 كيس", sku: "BEV-003", category: "مشروبات", unit: "علبة", costPrice: 1450, salePrice: 1950, stockQty: 6, reorderLevel: 12, barcode: "6281000000127" },
];

const DEMO_PARTIES = [
  { name: "شركة النخبة للتجارة", phone: "0501234567", type: 0, taxNumber: "310234567800003", creditLimit: 500000 },
  { name: "مؤسسة الوفاء للمقاولات", phone: "0552345678", type: 0, taxNumber: "310345678900003", creditLimit: 300000 },
  { name: "مورد الخليج للمواد الغذائية", phone: "0525678902", type: 1, taxNumber: "310998877600003" },
];

export async function isSeeded(companyId = DEFAULT_COMPANY_ID): Promise<boolean> {
  return (await db.product.count({ where: { companyId } })) > 0;
}

/**
 * يهيئ البنية الأساسية للشركة بدون أي بيانات تجريبية وهمية.
 * يتم حقن بيانات تجريبية فقط إذا ضُبط متغير البيئة `SUPERBIZ_DEMO_SEED=1`.
 */
export async function ensureSeed(companyId = DEFAULT_COMPANY_ID): Promise<void> {
  await ensureCompanyDefaults(companyId);
  if (process.env.SUPERBIZ_DEMO_SEED === "1" && !(await isSeeded(companyId))) {
    await seedDemoData(companyId);
  }
}

/** بذر بيانات تجريبية صريحة للاختبار أو العرض التوضيحي عند الطلب فقط */
export async function seedDemoData(companyId = DEFAULT_COMPANY_ID): Promise<void> {
  const { warehouse } = await ensureCompanyDefaults(companyId);
  if (await isSeeded(companyId)) return;

  const rnd = mulberry32(20261030);
  const now = new Date();

  const products = await Promise.all(
    DEMO_PRODUCTS.map((p) => db.product.create({ data: { ...p, companyId } })),
  );
  for (const p of products) {
    await db.warehouseStock.upsert({
      where: { warehouseId_productId: { warehouseId: warehouse.id, productId: p.id } },
      create: { companyId, warehouseId: warehouse.id, productId: p.id, qty: p.stockQty },
      update: { qty: p.stockQty },
    });
  }
  const parties = await Promise.all(
    DEMO_PARTIES.map((p) => db.party.create({ data: { ...p, companyId } })),
  );
  const customers = parties.filter((p) => p.type !== 1);

  for (let i = 0; i < 6; i++) {
    const date = new Date(now);
    date.setDate(date.getDate() - (5 - i));
    const prod = products[i % products.length]!;
    const qty = 2 + Math.floor(rnd() * 3);
    const subtotal = prod.salePrice * qty;
    const costTotal = prod.costPrice * qty;
    const taxAmount = Math.round((subtotal * 15) / 100);
    const total = subtotal + taxAmount;
    const number = `DEMO-${1001 + i}`;
    const uuid = invoiceUuid();
    const zatcaQr = buildZatcaQrBase64({ date, totalQirsh: total, vatQirsh: taxAmount });

    await db.$transaction(async (tx) => {
      const inv = await tx.invoice.create({
        data: {
          companyId,
          warehouseId: warehouse.id,
          number,
          partyId: customers[i % customers.length]?.id ?? null,
          type: "SALE",
          date,
          subtotal,
          taxRate: 15,
          taxAmount,
          total,
          paid: total,
          costTotal,
          status: "PAID",
          uuid,
          icv: i + 1,
          zatcaQr,
          items: {
            create: [{ productId: prod.id, desc: prod.name, qty, unitPrice: prod.salePrice, lineTotal: subtotal }],
          },
        },
      });
      await tx.product.update({ where: { id: prod.id }, data: { stockQty: { decrement: qty } } });
      await tx.warehouseStock.update({
        where: { warehouseId_productId: { warehouseId: warehouse.id, productId: prod.id } },
        data: { qty: { decrement: qty } },
      });
      await postJournal(tx, {
        companyId,
        date,
        memo: `فاتورة عرض توضيحي ${number}`,
        refType: "INVOICE",
        refId: inv.id,
        lines: [
          { account: ACCOUNTS.CASH, debit: total, credit: 0 },
          { account: ACCOUNTS.SALES, debit: 0, credit: subtotal },
          { account: ACCOUNTS.VAT, debit: 0, credit: taxAmount },
          { account: ACCOUNTS.COGS, debit: costTotal, credit: 0 },
          { account: ACCOUNTS.INVENTORY, debit: 0, credit: costTotal },
        ],
      });
    });
  }
}
