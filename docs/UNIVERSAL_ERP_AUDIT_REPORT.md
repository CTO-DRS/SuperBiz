# SuperBiz Universal ERP — Phase 1: Architecture & Repository Audit Report

**Repository:** `https://github.com/CTO-DRS/SuperBiz`  
**Audit Baseline Commit:** `15d507a` (`main`)  
**Development Branch:** `feat/universal-erp-transformation`

---

## 1. Repository Overview & Existing Technology Stack

SuperBiz currently consists of two co-located artifacts in a single repository:

1. **Android Native Application (`app/`)**:
   - **Stack:** Kotlin 2.0.21, Jetpack Compose (Material 3), Room DB v16 (25+ tables), WorkManager, AndroidKeyStore (PBKDF2 + AES-256-GCM), ZXing, ML Kit OCR, ESC/POS Bluetooth thermal printing, Play Billing v7.
   - **Scale:** 493 `.kt` files, 1,938+ unit tests, 6 languages with CI string checkers (`tools/check_strings*.py`), ZATCA Phase 1 & Phase 2 UBL 2.1/CSR/Queue engines.
   - **Decision:** **Preserve 100% intact.** No destructive edits or rewrites to `app/` or its CI workflow (`ci.yml`).

2. **Web Portal (`web/` — `superbiz-web` v0.1.0, Track W1.7)**:
   - **Stack:** Next.js 16.4.3 (App Router, standalone output), React 19, TypeScript 5.9, Prisma 6.19.3 + SQLite, Tailwind CSS 4, shadcn/ui (Radix), Recharts, Zod 4.6.7, QRCode, Vitest 3.2.7, Bun 1.3.14.
   - **Baseline Verification (Executed):**
     - `bun run check:auth`: PASS (12 files audited)
     - `bun run check:deps`: PASS (47 production dependencies verified)
     - `bun run typecheck`: PASS (0 errors)
     - `bun run lint`: PASS (0 warnings/errors)
     - `bun run test`: PASS (6 test files, 66/66 tests passed)

---

## 2. Audit Findings: Completed vs. Missing vs. Defective

### A. Sound Foundations to Preserve
- Integer-qirsh monetary contract (`Int` / `Long` minor units, zero `Float`/`Double` in accounting ledger paths).
- Balanced double-entry enforcement (`postJournal` rejects `totalDebit !== totalCredit`).
- Byte-accurate ZATCA Phase 1 TLV QR encoder (`buildZatcaQrBase64`) verified against ZATCA golden vectors.
- Atomic Prisma transactions (`db.$transaction`) on invoice creation/voiding, payments, and expenses.
- Dual-layer auth guard (`src/proxy.ts` + `requireSession(req)` enforced by `tools/check_auth_gate.mjs`) and dependency hygiene gate (`tools/check_deps.mjs`).

### B. Bugs & Defects Discovered in `web/`
1. **Accounting Precision Defect (`web/src/app/api/invoices/route.ts`):** `it.unitPrice * it.qty - it.discount` is not integer-rounded (`Math.round`), allowing fractional quantities to introduce floating-point drift into qirsh totals and `JournalLine` amounts.
2. **Dashboard Profit Calculation Bug (`web/src/app/api/dashboard/route.ts` line 95):** The 7-day series computes `profit += inv.total - inv.costTotal` without subtracting `inv.taxAmount`, contradicting monthly net profit (`inv.total - inv.taxAmount - inv.costTotal`) and overstating daily profit by 15% VAT.
3. **Silent Demo Data Seeding (`web/src/lib/seed.ts`):** `ensureSeed()` automatically injects synthetic demo invoices/products/expenses on first read of an empty database without an explicit demo toggle — violating the requirement that demo data must never masquerade as real accounting data.
4. **No Idempotency Protection:** Re-submitting any financial `POST` request creates duplicate invoices, stock deductions, payments, or expenses.
5. **Non-Revocable Stateless Sessions:** `SessionPayload.jti` is generated but never tracked/revoked server-side.

### C. Major Functional & Architectural Gaps vs. Universal ERP Directive
| Domain | Current `web/` State | Gap to Universal ERP |
|---|---|---|
| **Accounting Core** | 8 hardcoded account codes; auto-post only | Missing Chart of Accounts table, manual journals, reversals, General Ledger, Trial Balance, Subsidiary Ledger, Cost Centers, Fiscal Periods & Closing, Opening Balances, Income Statement, Balance Sheet, Cash Flow, Equity Statement |
| **Multi-Company & Branches** | Single implicit store | Missing `Company`, `Branch`, `Warehouse`, `Currency`, `ExchangeRate`, `IntercompanyTx`, and strict tenant isolation |
| **Users & RBAC** | Single env password (`owner`) | Missing multi-user accounts, 9 RBAC roles with server-side module/action/branch/warehouse enforcement, session management, Audit Trail |
| **Sales & Purchasing** | Sale/Return invoices only | Missing Quotations, Sales Orders, Credit/Debit Notes, Credit Limits, Purchase Requests/Orders, Supplier Invoices, Purchase Returns, Landed Costs, Supplier Payments, Statements |
| **Inventory Engine** | Flat `Product.stockQty` | Missing multi-warehouse stock, Transfers, Stocktakes/Adjustments, Immutable `StockMovement` ledger, Lots/Serials/Expiry, UOM/Variants/BOM metadata, FIFO & Weighted Average valuation |
| **Treasury & POS** | Cash only; basic cart | Missing Cashboxes & Bank Accounts, Receipt/Payment/Transfer Vouchers, Bank Reconciliation, POS Shifts (Over/Short), Hold/Resume carts, Multi-payment split, Thermal receipt printing |
| **HR/Payroll & Fixed Assets** | Absent | Missing Employees, Monthly Payroll Runs (auto-posted), Fixed Assets & Straight-Line Depreciation posting |
| **ZATCA Phase 2** | Phase 1 TLV (tags 1–5) only | Missing UBL 2.1 XML (388/381/383), SHA-256 XML hash, PIH chain, ECDSA P-256 signing, Phase 2 TLV tags 1–9, Fatoora Clearance/Reporting client & submission log |
| **Cross-Platform & Offline** | Desktop-first RTL dark-only web | Missing PWA manifest & Service Worker, IndexedDB offline queue + server `/api/sync` conflict engine, AR(RTL)/EN(LTR) switcher, Light/Dark themes, Smart Desktop Sidebar + Mobile Bottom Navigation |
| **Reporting & Backup** | 30-day charts only | Missing period comparisons, CSV/Excel/PDF exports, AES-256-GCM encrypted backup & verified restore |
| **Deployment & Docs** | `web/README.md` only | Missing Dockerfile/Compose, Linux systemd & Windows scripts, Install/User/Developer/Deploy guides, Prisma SQL migrations |

---

## 3. Architectural Strategy (Adaptive Engineering Architecture)

- **Architecture Style:** **Modular Monolith** inside `web/` with clean domain boundaries (`src/lib/erp/*` pure business engines + Prisma repositories, `src/app/api/*` thin validated & RBAC-guarded REST endpoints, `src/components/superbiz/*` responsive feature UI).
- **Zero New Runtime Dependencies:** Built strictly on existing pinned dependencies + Node/Web standard cryptography (`node:crypto`, WebCrypto) to keep `bun.lock` frozen and `check:deps` green.
- **Backward Compatibility:** All 8 existing Prisma models, 11 API routes, and 66 existing tests remain backward-compatible via additive schema columns with safe defaults and owner-session compatibility alongside full multi-user RBAC.
