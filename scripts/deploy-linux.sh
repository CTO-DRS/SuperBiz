#!/usr/bin/env bash
# SUPERBIZ UNIVERSAL ERP — Automated Linux Deployment Script
# الاستخدام: sudo bash scripts/deploy-linux.sh [INSTALL_DIR]
set -euo pipefail

INSTALL_DIR="${1:-/opt/superbiz}"
DATA_DIR="/var/lib/superbiz"
ENV_DIR="/etc/superbiz"
ENV_FILE="$ENV_DIR/superbiz.env"

echo "==> [1/6] التحقق من المتطلبات (Bun)"
if ! command -v bun >/dev/null 2>&1; then
  echo "تثبيت Bun..."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi

echo "==> [2/6] تهيئة المجلدات ($INSTALL_DIR و $DATA_DIR)"
mkdir -p "$INSTALL_DIR" "$DATA_DIR" "$ENV_DIR"
cp -r web "$INSTALL_DIR/"

if [ ! -f "$ENV_FILE" ]; then
  SESSION_SECRET="$(openssl rand -hex 32)"
  cat > "$ENV_FILE" <<EOF
DATABASE_URL="file:$DATA_DIR/superbiz.db"
SUPERBIZ_SESSION_SECRET="$SESSION_SECRET"
SUPERBIZ_OWNER_PASSWORD="CHANGE_ME_STRONG_PASSWORD"
SUPERBIZ_SECURE_COOKIE="false"
EOF
  chmod 600 "$ENV_FILE"
  echo "⚠️  تم إنشاء $ENV_FILE — يرجى تعديل SUPERBIZ_OWNER_PASSWORD قبل التشغيل العام!"
fi

echo "==> [3/6] تثبيت التبعيات وتوليد Prisma Client"
cd "$INSTALL_DIR/web"
set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

bun install --frozen-lockfile
bunx prisma generate

echo "==> [4/6] تطبيق ترحيلات قاعدة البيانات (SQL Migrations)"
bunx prisma migrate deploy

echo "==> [5/6] بناء نسخة الإنتاج (Standalone)"
NEXT_TELEMETRY_DISABLED=1 CI=true bun run build

echo "==> [6/6] تفعيل خدمة systemd"
if command -v systemctl >/dev/null 2>&1 && [ -f "$INSTALL_DIR/../deploy/superbiz-web.service" ] || [ -f "deploy/superbiz-web.service" ]; then
  echo "انسخ deploy/superbiz-web.service إلى /etc/systemd/system/superbiz-web.service ثم نفّذ:"
  echo "  sudo systemctl daemon-reload && sudo systemctl enable --now superbiz-web"
fi

echo "✅ اكتمل إعداد SuperBiz Universal ERP بنجاح على المنفذ 3000."
