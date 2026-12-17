"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Building2, Shield, Download, Upload, History, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";

interface CompanyRow {
  id: string;
  code: string;
  name: string;
  taxNumber: string | null;
  valuationMethod: string;
}
interface UserRow {
  id: string;
  username: string;
  fullName: string;
  role: string;
  active: boolean;
}
interface SessionRow {
  id: string;
  actor: string;
  role: string;
  createdAt: string;
  revokedAt: string | null;
}
interface AuditRow {
  id: string;
  actor: string;
  action: string;
  entity: string;
  createdAt: string;
}

export default function AdminTab({
  refreshKey,
  onChanged,
}: {
  refreshKey: number;
  onChanged: () => void;
}) {
  const [companies, setCompanies] = useState<CompanyRow[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditRow[]>([]);

  const [compCode, setCompCode] = useState("");
  const [compName, setCompName] = useState("");
  const [uName, setUName] = useState("");
  const [uFull, setUFull] = useState("");
  const [uPass, setUPass] = useState("");
  const [uRole, setURole] = useState("ACCOUNTANT");
  const [passphrase, setPassphrase] = useState("");
  const [restoreJson, setRestoreJson] = useState("");

  async function loadAll() {
    const [cRes, uRes, aRes] = await Promise.all([
      fetch("/api/companies").then((r) => r.json()).catch(() => ({})),
      fetch("/api/users").then((r) => r.json()).catch(() => ({})),
      fetch("/api/audit").then((r) => r.json()).catch(() => ({})),
    ]);
    setCompanies(cRes.companies ?? []);
    setUsers(uRes.users ?? []);
    setSessions(uRes.sessions ?? []);
    setAuditLogs(aRes.logs ?? []);
  }

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [refreshKey]);

  async function createCompany(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/companies", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "create_company", code: compCode.trim(), name: compName.trim() }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(d.error ?? "تعذر إنشاء الشركة");
    toast.success("تم إنشاء الشركة الجديدة بدليل حسابات وفترة مالية مستقلة");
    setCompCode("");
    setCompName("");
    await loadAll();
    onChanged();
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "create_user",
        username: uName.trim(),
        fullName: uFull.trim(),
        password: uPass,
        role: uRole,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(d.error ?? "تعذر إنشاء المستخدم");
    toast.success("تم إنشاء حساب المستخدم بصلاحيات RBAC");
    setUName("");
    setUFull("");
    setUPass("");
    await loadAll();
  }

  async function revokeSession(sessionId: string) {
    const res = await fetch("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "revoke_session", sessionId }),
    });
    if (!res.ok) return toast.error("تعذر إنهاء الجلسة");
    toast.success("تم إلغاء الجلسة فوراً");
    await loadAll();
  }

  async function downloadBackup() {
    if (passphrase.length < 8) return toast.error("أدخل عبارة مرور لا تقل عن 8 أحرف لتشفير النسخة");
    const res = await fetch("/api/backup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "create", passphrase }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(d.error ?? "فشل إنشاء النسخة الاحتياطية");
    const blob = new Blob([JSON.stringify(d.envelope, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `superbiz-backup-${new Date().toISOString().slice(0, 10)}.enc.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("تم تنزيل النسخة الاحتياطية المشفّرة AES-256-GCM");
  }

  async function testRestore() {
    if (!restoreJson.trim() || passphrase.length < 8) {
      return toast.error("أدخل عبارة المرور ومحتوى النسخة المشفرة");
    }
    try {
      const envelope = JSON.parse(restoreJson);
      const res = await fetch("/api/backup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "verify", passphrase, envelope }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(d.error ?? "فشل التحقق من سلامة النسخة");
      toast.success(`النسخة سليمة ومطابقة للتوقيع SHA-256 (${Object.keys(d.counts ?? {}).length} جداول)`);
    } catch {
      toast.error("صيغة JSON غير صالحة");
    }
  }

  return (
    <div className="sb-fade-in space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sb-glass space-y-3 p-4">
          <h2 className="flex items-center gap-2 text-base font-extrabold">
            <Building2 className="h-5 w-5 sb-cyan-text" /> تعدد الشركات (Multi-Company Isolation)
          </h2>
          <form onSubmit={createCompany} className="grid grid-cols-3 gap-2">
            <input value={compCode} onChange={(e) => setCompCode(e.target.value)} placeholder="الرمز (COMP-2)" className="sb-num rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" required />
            <input value={compName} onChange={(e) => setCompName(e.target.value)} placeholder="اسم الشركة" className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" required />
            <Button type="submit" size="sm" className="bg-cyan-600 text-white">إنشاء شركة</Button>
          </form>
          <div className="space-y-1.5 text-xs">
            {companies.map((c) => (
              <div key={c.id} className="flex justify-between rounded-lg border border-white/10 bg-black/20 px-3 py-2">
                <span><strong>{c.name}</strong> ({c.code})</span>
                <span className="text-slate-400">{c.valuationMethod}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="sb-glass space-y-3 p-4">
          <h2 className="flex items-center gap-2 text-base font-extrabold">
            <Shield className="h-5 w-5 sb-violet-text" /> المستخدمون وصلاحيات RBAC (9 أدوار)
          </h2>
          <form onSubmit={createUser} className="grid grid-cols-2 gap-2">
            <input value={uName} onChange={(e) => setUName(e.target.value)} placeholder="اسم المستخدم" className="sb-num rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" required />
            <input value={uFull} onChange={(e) => setUFull(e.target.value)} placeholder="الاسم الكامل" className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" required />
            <input type="password" value={uPass} onChange={(e) => setUPass(e.target.value)} placeholder="كلمة المرور (8+)" className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" required />
            <div className="flex gap-1">
              <select value={uRole} onChange={(e) => setURole(e.target.value)} className="w-full rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-xs">
                {["ADMIN", "CFO", "ACCOUNTANT", "CASHIER", "WAREHOUSE", "SALES", "PURCHASING", "AUDITOR", "LIMITED"].map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
              <Button type="submit" size="sm" className="bg-violet-600 text-white">+</Button>
            </div>
          </form>
          <div className="space-y-1.5 text-xs">
            {users.map((u) => (
              <div key={u.id} className="flex justify-between rounded-lg border border-white/10 bg-black/20 px-3 py-2">
                <span><strong>{u.fullName}</strong> (@{u.username})</span>
                <span className="sb-chip border-violet-400/30 bg-violet-500/15 text-violet-200">{u.role}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sb-glass space-y-3 p-4">
          <h3 className="text-sm font-bold">النسخ الاحتياطي المشفر AES-256-GCM والتحقق من الاستعادة</h3>
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="عبارة مرور التشفير (8 أحرف فأكثر)"
            className="w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-xs"
          />
          <div className="flex gap-2">
            <Button size="sm" className="bg-emerald-600 text-white" onClick={downloadBackup}>
              <Download className="ml-1 h-3.5 w-3.5" /> إنشاء وتنزيل نسخة مشفرة
            </Button>
            <Button size="sm" variant="outline" className="border-white/15 bg-white/5" onClick={testRestore}>
              <Upload className="ml-1 h-3.5 w-3.5" /> فحص سلامة نسخة
            </Button>
          </div>
          <textarea
            rows={3}
            value={restoreJson}
            onChange={(e) => setRestoreJson(e.target.value)}
            placeholder="الصق JSON النسخة المشفرة هنا للتحقق من فك التشفير وسلامة التوقيع SHA-256…"
            className="sb-num w-full rounded-lg border border-white/15 bg-black/25 p-2 text-[11px]"
          />
        </div>

        <div className="sb-glass space-y-3 p-4">
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            <History className="h-4 w-4 sb-amber-text" /> الجلسات النشطة وسجل المراجعة (Audit Trail)
          </h3>
          {sessions.slice(0, 4).map((s) => (
            <div key={s.id} className="flex items-center justify-between rounded-lg border border-white/10 bg-black/20 px-3 py-1.5 text-xs">
              <span>{s.actor} ({s.role})</span>
              {s.revokedAt ? (
                <span className="text-rose-300">ملغاة</span>
              ) : (
                <Button size="sm" variant="outline" className="h-6 border-white/15 bg-white/5 px-2 text-[10px]" onClick={() => revokeSession(s.id)}>
                  <LogOut className="ml-1 h-3 w-3" /> إنهاء
                </Button>
              )}
            </div>
          ))}
          <div className="sb-scroll max-h-40 space-y-1 overflow-y-auto border-t border-white/10 pt-2 text-[11px]">
            {auditLogs.slice(0, 15).map((a) => (
              <div key={a.id} className="flex justify-between text-slate-300">
                <span><strong>{a.actor}</strong> · {a.action} ({a.entity})</span>
                <span className="sb-num text-slate-500">{a.createdAt.slice(0, 16).replace("T", " ")}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
