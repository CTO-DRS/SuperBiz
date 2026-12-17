# SUPERBIZ UNIVERSAL ERP — Automated Windows Deployment Script (PowerShell)
# الاستخدام: .\scripts\deploy-windows.ps1 -DataDir "C:\SuperBizData" -Port 3000
[CmdletBinding()]
param(
    [string]$DataDir = "$env:ProgramData\SuperBiz",
    [int]$Port = 3000
)

$ErrorActionPreference = "Stop"

Write-Host "==> [1/5] التحقق من Bun" -ForegroundColor Cyan
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    Write-Host "تثبيت Bun عبر السكربت الرسمي..." -ForegroundColor Yellow
    powershell -c "irm bun.sh/install.ps1 | iex"
    $env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"
}

Write-Host "==> [2/5] تهيئة مجلد البيانات: $DataDir" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

$DbPath = Join-Path $DataDir "superbiz.db"
$EnvFile = Join-Path $DataDir ".env"

if (-not (Test-Path $EnvFile)) {
    $Bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($Bytes)
    $Secret = ($Bytes | ForEach-Object { $_.ToString("x2") }) -join ""

    @"
DATABASE_URL=file:$($DbPath -replace '\\','/')
SUPERBIZ_SESSION_SECRET=$Secret
SUPERBIZ_OWNER_PASSWORD=CHANGE_ME_STRONG_PASSWORD
PORT=$Port
HOSTNAME=0.0.0.0
NEXT_TELEMETRY_DISABLED=1
"@ | Out-File -FilePath $EnvFile -Encoding utf8
    Write-Host "⚠️  تم إنشاء $EnvFile — يرجى تعديل SUPERBIZ_OWNER_PASSWORD قبل التشغيل!" -ForegroundColor Yellow
}

# تحميل المتغيرات من ملف .env
Get-Content $EnvFile | ForEach-Object {
    if ($_ -match '^\s*([^#][^=]+)=(.*)$') {
        [System.Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), "Process")
    }
}

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Push-Location (Join-Path $RepoRoot "web")
try {
    Write-Host "==> [3/5] تثبيت التبعيات وتوليد Prisma Client" -ForegroundColor Cyan
    bun install --frozen-lockfile
    bunx prisma generate

    Write-Host "==> [4/5] تطبيق ترحيلات قاعدة البيانات (Prisma Migrate)" -ForegroundColor Cyan
    bunx prisma migrate deploy

    Write-Host "==> [5/5] بناء نسخة الإنتاج (Next.js Standalone)" -ForegroundColor Cyan
    $env:CI = "true"
    bun run build

    Write-Host "✅ اكتمل البناء! لتشغيل الخادم مباشرة نفّذ:" -ForegroundColor Green
    Write-Host "   bun .next\standalone\server.js" -ForegroundColor White
    Write-Host "أو ثبّته كخدمة Windows عبر NSSM باستخدام: nssm install SuperBizERP bun .next\standalone\server.js" -ForegroundColor White
}
finally {
    Pop-Location
}
