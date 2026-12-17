# دليل المطور والبنية المعمارية — SuperBiz Universal ERP

## 1. المكدس التقني (بدون تبعيات خارجية مدفوعة)
- **الإطار:** Next.js 16.4.3 (App Router + Standalone output) + React 19 + TypeScript 5.9 (`strict`, `ignoreBuildErrors: false`).
- **التنسيق:** Tailwind CSS 4 + نظام تصميم مزدوج (Dark Glass + Crisp Light) مع قواعد طباعة A4 و80mm Thermal.
- **قاعدة البيانات:** Prisma 6.19.3 + SQLite (أكثر من 30 جدولًا مع ترحيلات SQL رسمية في `web/prisma/migrations/`).
- **التحقق والاختبار:** Zod 4.6.7 + Vitest 3.2.7 + ESLint (zero warnings) + فاحص بوابة المصادقة (`tools/check_auth_gate.mjs`) + فاحص الحزم (`tools/check_deps.mjs`).
- **التشفير والأمن:** Node `crypto` الأصلي (PBKDF2 / scrypt / HMAC-SHA256 / AES-256-GCM / ECDSA prime256v1).
- **تطبيق Android:** محفوظ في `app/` دون مساس ومتوافق مع الـ Backend.

---

## 2. هيكل المجلدات (`web/src/`)
```text
web/src/
├── app/
│   ├── api/                 # 25 مسار API محمي ببوابة requireSession + authorize(RBAC) + Idempotency
│   │   ├── accounting/      # شجرة الحسابات، القيود، العكس، الأرصدة الافتتاحية، الفترات، القوائم الـ 7 والموحدة
│   │   ├── assets/          # الأصول الثابتة والإهلاك
│   │   ├── audit/           # سجل المراجعة
│   │   ├── auth/            # login / logout / session (Owner + DB Users + Session Tracking)
│   │   ├── backup/          # تصدير واستعادة النسخ المشفرة AES-256-GCM
│   │   ├── commercial/      # عروض الأسعار وأوامر البيع والشراء
│   │   ├── companies/       # تعدد الشركات والفروع والعملات والعمليات البينية
│   │   ├── dashboard/       # مؤشرات الأداء الحقيقية من القاعدة
│   │   ├── expenses/        # المصروفات مع مراكز التكلفة والخزينة
│   │   ├── hr/              # الموظفون والرواتب
│   │   ├── inventory/       # المستودعات، التحويلات، الجرد، الدفعات، FIFO/Weighted Average
│   │   ├── invoices/        # فواتير البيع/الشراء/المرتجع/إشعارات الدائن والمدين + ZATCA + COGS
│   │   ├── parties/         # العملاء والموردون وحدود الائتمان
│   │   ├── payments/        # التحصيلات والسدادات وربط الخزينة
│   │   ├── pos/             # الورديات وعجز/زيادة الصندوق والسلل المعلقة
│   │   ├── products/        # الأصناف والوحدات والباركود والتركيبات
│   │   ├── reports/         # التقارير والتصدير CSV / Excel (.xls)
│   │   ├── sync/            # مزامنة Offline بـ Idempotency وكشف التعارضات
│   │   ├── treasury/        # الصناديق والبنوك والسندات والتسوية البنكية
│   │   ├── users/           # إدارة المستخدمين والأدوار وإبطال الجلسات
│   │   └── zatca/           # إعدادات ZATCA وتوليد المفاتيح والتوقيع وبوابة فاتورة
│   ├── login/page.tsx       # شاشة الدخول المزدوجة
│   ├── layout.tsx           # PWA metadata + خطوط عربية/إنجليزية
│   └── globals.css          # Dark/Light themes + Print A4 & Thermal 80mm
├── components/superbiz/     # واجهات ERP التفاعلية (10+ تبويبات + shell.tsx المتجاوب)
├── lib/
│   ├── erp/
│   │   ├── accounting.ts    # المحرك المحاسبي الصارم والقوائم السبع والموحدة
│   │   ├── audit.ts         # Audit Trail + Idempotency Key middleware
│   │   ├── backup.ts        # AES-256-GCM Encrypted Backup & Restore
│   │   ├── bootstrap.ts     # تهيئة الشركة الافتراضية ودليل الحسابات والفرع والمستودع
│   │   ├── exports.ts       # مولد CSV UTF-8 BOM وExcel XML RTL
│   │   ├── inventory.ts     # محرك المخزون (FIFO / Weighted Average / Transfers / Stocktakes)
│   │   └── rbac.ts          # مصفوفة الصلاحيات الـ 9 وعزل الشركات وإبطال الجلسات
│   ├── zatca-phase2.ts      # UBL 2.1 XML + SHA-256 + ECDSA P-256 + TLV 1–9 + Fatoora client
│   ├── i18n.ts              # قاموس العربية/الإنجليزية
│   ├── offline-queue.ts     # صف العمليات Offline على IndexedDB + محرك المزامنة
│   ├── auth.ts / authGate.ts / db.ts / journal.ts / money.ts / schemas.ts / seed.ts
└── proxy.ts                 # بوابة المصادقة على مستوى Next.js Proxy
```

---

## 3. الثوابت الهندسية الإلزامية (Invariants)
1. **المال أعداد صحيحة بالقروش (`Int`)**: `100` قرش = `1.00` ريال سعودي — يمنع تمامًا استخدام الفاصلة العائمة في الحسابات المالية.
2. **توازن القيد المزدوج**: كل قيد يُتحقق منه داخل `db.$transaction` بحيث `sum(debit) === sum(credit)`، ويُرفض `PATCH`/`DELETE` بـ `405`.
3. **عزل الشركات (Multi-Tenancy)**: كل استعلام وكتابة مقيّد بـ `companyId` من سياق الجلسة المعتمد في الخادم (`resolveSessionContext`).
4. **بوابة المصادقة الآلية**: يفشل `bun run check:auth` تلقائيًا إذا أُضيف أي Handler كتابة (`POST`/`PATCH`/`PUT`/`DELETE`) دون `requireSession(req)`.
5. **الترحيلات**: أي تعديل على `web/prisma/schema.prisma` يجب أن يُرفق بملف `migration.sql` في `web/prisma/migrations/` ويُختبر عبر `prisma migrate deploy`.

---

## 4. الأوامر اليومية للمطور
```bash
cd web
bun run check:auth   # فحص بوابة المصادقة على جميع المسارات
bun run check:deps   # منع الحزم الميتة في package.json
bun run typecheck    # tsc --noEmit
bun run lint         # eslint . (0 warnings)
bun run test         # Vitest: Unit + Integration + 10 E2E Scenarios على SQLite حقيقية
CI=true NEXT_TELEMETRY_DISABLED=1 bun run build
```
