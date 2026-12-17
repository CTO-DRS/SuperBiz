# دليل التثبيت والتشغيل — SuperBiz Universal ERP

يعمل **SuperBiz Universal ERP** ذاتيًا (Self-Hosted) على **Windows وLinux وmacOS** وعبر **Docker** دون الحاجة لأي خدمات سحابية مدفوعة أو مفاتيح API تجارية، ويمكن تثبيته كـ **PWA** على أجهزة الكمبيوتر والأجهزة اللوحية والجوالات (Android / iOS).

---

## 1. المتطلبات الأساسية
- **Bun 1.3.14** (أو Node.js 22+ مع `bun` لتثبيت الحزم المجمّدة).
- **SQLite** (مدمج عبر Prisma Client ولا يتطلب تثبيت خادم قاعدة بيانات خارجي).
- متصفح حديث يدعم Service Workers وIndexedDB للعمل دون اتصال (Offline-First).

---

## 2. التشغيل السريع محليًا (Development / Local Server)

```bash
git clone https://github.com/CTO-DRS/SuperBiz.git
cd SuperBiz/web

# 1) تثبيت التبعيات المجمّدة
bun install --frozen-lockfile

# 2) إعداد متغيرات البيئة (إنشاء ملف .env محلي — لا يُرفع إلى Git)
cat > .env << 'EOF'
DATABASE_URL="file:./dev.db"
SUPERBIZ_SESSION_SECRET="replace-with-at-least-32-random-characters-hex"
SUPERBIZ_OWNER_PASSWORD="YourStrongOwnerPassword#2026"
EOF

# 3) توليد Prisma Client وتطبيق ترحيلات SQL الرسمية
bunx prisma generate
bunx prisma migrate deploy

# 4) تشغيل خادم التطوير أو الإنتاج
bun run dev
# أو للإنتاج:
CI=true NEXT_TELEMETRY_DISABLED=1 bun run build
bun .next/standalone/server.js
```

افتح المتصفح على `http://localhost:3000/login` وسجّل الدخول بوضع **المالك (Owner)** أو أنشئ مستخدمين بأدوار RBAC من تبويب **الإدارة والأمان**.

---

## 3. التشغيل عبر Docker Compose

```bash
# إنشاء ملف .env في جذر المستودع
cat > .env << 'EOF'
SUPERBIZ_PORT=3000
SUPERBIZ_SESSION_SECRET=<64-hex-chars>
SUPERBIZ_OWNER_PASSWORD=<StrongPassword>
SUPERBIZ_SECURE_COOKIE=false
EOF

docker compose up -d --build
```

يُطبّق الـ Container ترحيلات `prisma migrate deploy` تلقائيًا عند بدء التشغيل، ويحفظ قاعدة البيانات داخل Volume دائم `superbiz_data` (`/data/superbiz.db`).

---

## 4. التثبيت كتطبيق PWA على الجوال والكمبيوتر
- **Windows / macOS / Linux (Chrome / Edge):** افتح رابط النظام ثم اضغط أيقونة **تثبيت التطبيق (Install App)** في شريط العنوان.
- **Android (Chrome):** افتح القائمة ← **إضافة إلى الشاشة الرئيسية / تثبيت التطبيق**.
- **iOS (Safari):** اضغط زر **مشاركة (Share)** ← **إضافة إلى الشاشة الرئيسية**.

---

## 5. التحقق من سلامة التثبيت
```bash
cd web
bun run check:auth
bun run check:deps
bun run typecheck
bun run lint
bun run test
```
يجب أن تجتاز جميع البوابات الستة بدون أخطاء أو تحذيرات.
