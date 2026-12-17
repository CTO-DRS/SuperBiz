# دليل النشر الإنتاجي — Windows و Linux و Docker

يشرح هذا الدليل خطوات نشر **SuperBiz Universal ERP** على خادم محلي أو مركزي يعمل بنظام **Linux** أو **Windows** أو عبر **Docker** دون أي اعتماد على خدمات مدفوعة.

---

## 1. النشر على Linux (Ubuntu / Debian / Rocky) مع systemd

### التثبيت الآلي
```bash
sudo bash scripts/deploy-linux.sh /opt/superbiz
```

### تفعيل خدمة systemd
```bash
# إنشاء مستخدم خدمة غير متميز
sudo useradd -r -s /usr/sbin/nologin superbiz || true
sudo chown -R superbiz:superbiz /opt/superbiz /var/lib/superbiz /etc/superbiz

# تعديل كلمة مرور المالك في ملف البيئة
sudo nano /etc/superbiz/superbiz.env

# نسخ وتفعيل الخدمة
sudo cp deploy/superbiz-web.service /etc/systemd/system/superbiz-web.service
sudo systemctl daemon-reload
sudo systemctl enable --now superbiz-web
sudo systemctl status superbiz-web
```

### عكس البروكسي HTTPS عبر Nginx (مستحسن للإنتاج)
```nginx
server {
    listen 443 ssl http2;
    server_name erp.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
عند التفعيل خلف HTTPS، اضبط `SUPERBIZ_SECURE_COOKIE="true"` في `/etc/superbiz/superbiz.env` وأعد تشغيل الخدمة.

---

## 2. النشر على Windows (Server 2019/2022 أو Windows 10/11)

### التثبيت الآلي عبر PowerShell
افتح **PowerShell كمسؤول (Administrator)** داخل مجلد المستودع ونفّذ:
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\scripts\deploy-windows.ps1 -DataDir "C:\SuperBizData" -Port 3000
```

### التشغيل الدائم كخدمة Windows (عبر NSSM)
1. عدّل `SUPERBIZ_OWNER_PASSWORD` داخل `C:\SuperBizData\.env`.
2. نزّل [NSSM](https://nssm.cc/) وثبّت الخدمة:
```powershell
nssm install SuperBizERP "$env:USERPROFILE\.bun\bin\bun.exe" ".next\standalone\server.js"
nssm set SuperBizERP AppDirectory "C:\path\to\SuperBiz\web"
nssm start SuperBizERP
```
3. افتح المنفذ `3000` في جدار حماية Windows للشبكة المحلية فقط إذا أردت ربط نقاط البيع والجوالات داخل الفرع:
```powershell
New-NetFirewallRule -DisplayName "SuperBiz ERP" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
```

---

## 3. النشر عبر Docker (Linux / Windows / macOS)

```bash
# توليد سر جلسة قوي
export SUPERBIZ_SESSION_SECRET=$(openssl rand -hex 32)
export SUPERBIZ_OWNER_PASSWORD="YourStrongPassword#2026"

docker compose up -d --build
docker compose logs -f superbiz-erp
```

---

## 4. خطة النسخ الاحتياطي والاستعادة
- **النسخ المشفر داخل النظام:** من تبويب **الإدارة والأمان ← النسخ الاحتياطي المشفر** أو عبر `POST /api/backup` (`action: "export"`) مع عبارة مرور قوية؛ يُنتج ملف JSON مشفر بـ **AES-256-GCM** وبصمة **SHA-256**.
- **النسخ على مستوى القرص:** يمكن جدولة نسخ يومي لملف SQLite (`/var/lib/superbiz/superbiz.db` أو `C:\SuperBizData\superbiz.db`) باستخدام `sqlite3 ... ".backup ..."` مع حفظ النسخ في قرص خارجي منفصل.
- **اختبار الاستعادة دوريًا:** استخدم `POST /api/backup` (`action: "restore"`) على بيئة تجريبية للتأكد من سلامة النسخ وتوازن ميزان المراجعة بعدها.
