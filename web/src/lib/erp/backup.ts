/**
 * النسخ الاحتياطي المشفر (AES-256-GCM + PBKDF2-SHA256 + SHA-256 Checksum)
 * والاستعادة الذرية داخل معاملة قاعدة بيانات واحدة.
 */
import crypto from "node:crypto";
import { db } from "@/lib/db";

const BACKUP_FORMAT = "superbiz-erp-backup-v1";
const KDF_ITERATIONS = 100_000;

export type EncryptedBackupEnvelope = {
  format: typeof BACKUP_FORMAT;
  alg: "AES-256-GCM";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  createdAt: string;
  companyId: string;
  saltB64: string;
  ivB64: string;
  tagB64: string;
  checksumSha256: string;
  ciphertextB64: string;
};

type BackupSnapshot = {
  version: 1;
  exportedAt: string;
  companyId: string;
  company: unknown;
  branches: unknown[];
  warehouses: unknown[];
  accounts: unknown[];
  costCenters: unknown[];
  fiscalPeriods: unknown[];
  products: unknown[];
  warehouseStocks: unknown[];
  stockLots: unknown[];
  stockMovements: unknown[];
  parties: unknown[];
  invoices: unknown[];
  invoiceItems: unknown[];
  payments: unknown[];
  expenses: unknown[];
  journalEntries: unknown[];
  journalLines: unknown[];
  treasuryAccounts: unknown[];
  treasuryVouchers: unknown[];
  employees: unknown[];
  payrollRuns: unknown[];
  fixedAssets: unknown[];
};

function deriveKey(passphrase: string, salt: Buffer, iterations = KDF_ITERATIONS): Buffer {
  return crypto.pbkdf2Sync(passphrase, salt, iterations, 32, "sha256");
}

export async function createEncryptedBackup(
  companyId: string,
  passphrase: string,
): Promise<EncryptedBackupEnvelope> {
  if (!passphrase || passphrase.length < 8) {
    throw new Error("BACKUP_PASSPHRASE_TOO_SHORT");
  }

  const [
    company,
    branches,
    warehouses,
    accounts,
    costCenters,
    fiscalPeriods,
    products,
    warehouseStocks,
    stockLots,
    stockMovements,
    parties,
    invoices,
    payments,
    expenses,
    journalEntries,
    treasuryAccounts,
    treasuryVouchers,
    employees,
    payrollRuns,
    fixedAssets,
  ] = await Promise.all([
    db.company.findUnique({ where: { id: companyId } }),
    db.branch.findMany({ where: { companyId } }),
    db.warehouse.findMany({ where: { companyId } }),
    db.account.findMany({ where: { companyId } }),
    db.costCenter.findMany({ where: { companyId } }),
    db.fiscalPeriod.findMany({ where: { companyId } }),
    db.product.findMany({ where: { companyId } }),
    db.warehouseStock.findMany({ where: { companyId } }),
    db.stockLot.findMany({ where: { companyId } }),
    db.stockMovement.findMany({ where: { companyId } }),
    db.party.findMany({ where: { companyId } }),
    db.invoice.findMany({ where: { companyId } }),
    db.payment.findMany({ where: { companyId } }),
    db.expense.findMany({ where: { companyId } }),
    db.journalEntry.findMany({ where: { companyId } }),
    db.treasuryAccount.findMany({ where: { companyId } }),
    db.treasuryVoucher.findMany({ where: { companyId } }),
    db.employee.findMany({ where: { companyId } }),
    db.payrollRun.findMany({ where: { companyId } }),
    db.fixedAsset.findMany({ where: { companyId } }),
  ]);

  const invoiceIds = invoices.map((i) => i.id);
  const entryIds = journalEntries.map((j) => j.id);
  const [invoiceItems, journalLines] = await Promise.all([
    invoiceIds.length ? db.invoiceItem.findMany({ where: { invoiceId: { in: invoiceIds } } }) : [],
    entryIds.length ? db.journalLine.findMany({ where: { entryId: { in: entryIds } } }) : [],
  ]);

  const snapshot: BackupSnapshot = {
    version: 1,
    exportedAt: new Date().toISOString(),
    companyId,
    company,
    branches,
    warehouses,
    accounts,
    costCenters,
    fiscalPeriods,
    products,
    warehouseStocks,
    stockLots,
    stockMovements,
    parties,
    invoices,
    invoiceItems,
    payments,
    expenses,
    journalEntries,
    journalLines,
    treasuryAccounts,
    treasuryVouchers,
    employees,
    payrollRuns,
    fixedAssets,
  };

  const plaintext = Buffer.from(JSON.stringify(snapshot), "utf8");
  const checksumSha256 = crypto.createHash("sha256").update(plaintext).digest("hex");
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(passphrase, salt, KDF_ITERATIONS);

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    format: BACKUP_FORMAT,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iterations: KDF_ITERATIONS,
    createdAt: snapshot.exportedAt,
    companyId,
    saltB64: salt.toString("base64"),
    ivB64: iv.toString("base64"),
    tagB64: tag.toString("base64"),
    checksumSha256,
    ciphertextB64: encrypted.toString("base64"),
  };
}

export function decryptBackupEnvelope(
  envelope: EncryptedBackupEnvelope,
  passphrase: string,
): BackupSnapshot {
  if (envelope.format !== BACKUP_FORMAT || envelope.alg !== "AES-256-GCM") {
    throw new Error("INVALID_BACKUP_FORMAT");
  }
  const salt = Buffer.from(envelope.saltB64, "base64");
  const iv = Buffer.from(envelope.ivB64, "base64");
  const tag = Buffer.from(envelope.tagB64, "base64");
  const ciphertext = Buffer.from(envelope.ciphertextB64, "base64");
  const key = deriveKey(passphrase, salt, envelope.iterations || KDF_ITERATIONS);

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  const actualHash = crypto.createHash("sha256").update(plaintext).digest("hex");
  if (actualHash !== envelope.checksumSha256) {
    throw new Error("BACKUP_CHECKSUM_MISMATCH");
  }
  return JSON.parse(plaintext.toString("utf8")) as BackupSnapshot;
}

/**
 * استعادة ذرية كاملة لبيانات الشركة من نسخة احتياطية مشفرة بعد فك التشفير والتحقق من البصمة.
 */
export async function restoreEncryptedBackup(
  envelope: EncryptedBackupEnvelope,
  passphrase: string,
): Promise<{ companyId: string; restoredCounts: Record<string, number> }> {
  const snap = decryptBackupEnvelope(envelope, passphrase);
  const cid = snap.companyId;

  await db.$transaction(async (tx) => {
    // 1) مسح بيانات الشركة الحالية بالترتيب العكسي للعلاقات الأجنبية
    const oldEntries = await tx.journalEntry.findMany({ where: { companyId: cid }, select: { id: true } });
    if (oldEntries.length) {
      await tx.journalLine.deleteMany({ where: { entryId: { in: oldEntries.map((e) => e.id) } } });
    }
    await tx.journalEntry.deleteMany({ where: { companyId: cid } });
    const oldInvoices = await tx.invoice.findMany({ where: { companyId: cid }, select: { id: true } });
    if (oldInvoices.length) {
      await tx.invoiceItem.deleteMany({ where: { invoiceId: { in: oldInvoices.map((i) => i.id) } } });
    }
    await tx.payment.deleteMany({ where: { companyId: cid } });
    await tx.invoice.deleteMany({ where: { companyId: cid } });
    await tx.expense.deleteMany({ where: { companyId: cid } });
    await tx.treasuryVoucher.deleteMany({ where: { companyId: cid } });
    await tx.stockMovement.deleteMany({ where: { companyId: cid } });
    await tx.stockLot.deleteMany({ where: { companyId: cid } });
    await tx.warehouseStock.deleteMany({ where: { companyId: cid } });
    await tx.product.deleteMany({ where: { companyId: cid } });
    await tx.party.deleteMany({ where: { companyId: cid } });
    await tx.payrollRun.deleteMany({ where: { companyId: cid } });
    await tx.employee.deleteMany({ where: { companyId: cid } });
    await tx.fixedAsset.deleteMany({ where: { companyId: cid } });
    await tx.fiscalPeriod.deleteMany({ where: { companyId: cid } });
    await tx.costCenter.deleteMany({ where: { companyId: cid } });
    await tx.account.deleteMany({ where: { companyId: cid } });
    await tx.treasuryAccount.deleteMany({ where: { companyId: cid } });
    await tx.warehouse.deleteMany({ where: { companyId: cid } });
    await tx.branch.deleteMany({ where: { companyId: cid } });

    // 2) إعادة بناء الشركة والجداول بالترتيب الصحيح
    if (snap.company) {
      const c = snap.company as Parameters<typeof tx.company.create>[0]["data"];
      await tx.company.upsert({ where: { id: cid }, create: c, update: c });
    }
    for (const row of snap.branches) await tx.branch.create({ data: row as Parameters<typeof tx.branch.create>[0]["data"] });
    for (const row of snap.warehouses) await tx.warehouse.create({ data: row as Parameters<typeof tx.warehouse.create>[0]["data"] });
    for (const row of snap.accounts) await tx.account.create({ data: row as Parameters<typeof tx.account.create>[0]["data"] });
    for (const row of snap.costCenters) await tx.costCenter.create({ data: row as Parameters<typeof tx.costCenter.create>[0]["data"] });
    for (const row of snap.fiscalPeriods) await tx.fiscalPeriod.create({ data: row as Parameters<typeof tx.fiscalPeriod.create>[0]["data"] });
    for (const row of snap.treasuryAccounts) await tx.treasuryAccount.create({ data: row as Parameters<typeof tx.treasuryAccount.create>[0]["data"] });
    for (const row of snap.products) await tx.product.create({ data: row as Parameters<typeof tx.product.create>[0]["data"] });
    for (const row of snap.warehouseStocks) await tx.warehouseStock.create({ data: row as Parameters<typeof tx.warehouseStock.create>[0]["data"] });
    for (const row of snap.stockLots) await tx.stockLot.create({ data: row as Parameters<typeof tx.stockLot.create>[0]["data"] });
    for (const row of snap.stockMovements) await tx.stockMovement.create({ data: row as Parameters<typeof tx.stockMovement.create>[0]["data"] });
    for (const row of snap.parties) await tx.party.create({ data: row as Parameters<typeof tx.party.create>[0]["data"] });
    for (const row of snap.invoices) await tx.invoice.create({ data: row as Parameters<typeof tx.invoice.create>[0]["data"] });
    for (const row of snap.invoiceItems) await tx.invoiceItem.create({ data: row as Parameters<typeof tx.invoiceItem.create>[0]["data"] });
    for (const row of snap.payments) await tx.payment.create({ data: row as Parameters<typeof tx.payment.create>[0]["data"] });
    for (const row of snap.expenses) await tx.expense.create({ data: row as Parameters<typeof tx.expense.create>[0]["data"] });
    for (const row of snap.treasuryVouchers) await tx.treasuryVoucher.create({ data: row as Parameters<typeof tx.treasuryVoucher.create>[0]["data"] });
    for (const row of snap.journalEntries) await tx.journalEntry.create({ data: row as Parameters<typeof tx.journalEntry.create>[0]["data"] });
    for (const row of snap.journalLines) await tx.journalLine.create({ data: row as Parameters<typeof tx.journalLine.create>[0]["data"] });
    for (const row of snap.employees) await tx.employee.create({ data: row as Parameters<typeof tx.employee.create>[0]["data"] });
    for (const row of snap.payrollRuns) await tx.payrollRun.create({ data: row as Parameters<typeof tx.payrollRun.create>[0]["data"] });
    for (const row of snap.fixedAssets) await tx.fixedAsset.create({ data: row as Parameters<typeof tx.fixedAsset.create>[0]["data"] });
  });

  return {
    companyId: cid,
    restoredCounts: {
      products: snap.products.length,
      parties: snap.parties.length,
      invoices: snap.invoices.length,
      payments: snap.payments.length,
      expenses: snap.expenses.length,
      journalEntries: snap.journalEntries.length,
      accounts: snap.accounts.length,
      employees: snap.employees.length,
      fixedAssets: snap.fixedAssets.length,
    },
  };
}
