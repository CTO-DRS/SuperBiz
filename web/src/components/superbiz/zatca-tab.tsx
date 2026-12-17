"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { QrCode, KeyRound, FileCode2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ZatcaLog {
  id: string;
  invoiceId: string;
  env: string;
  action: string;
  status: string;
  createdAt: string;
}
interface InvItem {
  id: string;
  number: string;
  total: number;
  uuid: string | null;
  icv: number | null;
  invoiceHash: string | null;
}

export default function ZatcaTab({ refreshKey }: { refreshKey: number }) {
  const [config, setConfig] = useState<{ env: string; lastIcv: number; hasPrivateKey: boolean; vatNumber?: string } | null>(null);
  const [logs, setLogs] = useState<ZatcaLog[]>([]);
  const [invoices, setInvoices] = useState<InvItem[]>([]);
  const [xmlPreview, setXmlPreview] = useState<string>("");

  async function loadAll() {
    const [zRes, iRes] = await Promise.all([
      fetch("/api/zatca").then((r) => r.json()),
      fetch("/api/invoices").then((r) => r.json()),
    ]);
    setConfig(zRes.config ?? null);
    setLogs(zRes.logs ?? []);
    setInvoices(iRes.invoices ?? []);
  }

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [refreshKey]);

  async function generateKeys(env: "SANDBOX" | "SIMULATION" | "PRODUCTION") {
    const res = await fetch("/api/zatca", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "configure", env, generateKeys: true }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(d.error ?? "تعذر تهيئة مفاتيح ZATCA");
    toast.success(`تم توليد مفاتيح ECDSA P-256 المشفّرة للبيئة ${env}`);
    await loadAll();
  }

  async function generatePhase2(invoiceId: string) {
    const res = await fetch("/api/zatca", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "generate_phase2", invoiceId }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(d.error ?? "تعذر توليد حزمة ZATCA المرحلة الثانية");
    toast.success(`تم توليد UBL 2.1 XML وتوقيع ECDSA وQR بـ 9 وسوم TLV (ICV #${d.icv})`);
    setXmlPreview(d.ublXml ?? "");
    await loadAll();
  }

  return (
    <div className="sb-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold">
            <QrCode className="h-5 w-5 sb-violet-text" />
            الفوترة الإلكترونية ZATCA — المرحلة الأولى والثانية (UBL 2.1 + ECDSA + TLV 1–9)
          </h2>
          <p className="text-xs text-slate-400">
            توليد UUID وICV وسلسلة PIH وتجزئة SHA-256 وتوقيع ECDSA P-256 وQR بوسوم 1–9 وفق مواصفات هيئة الزكاة والضريبة والجمارك
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" className="bg-violet-600 text-white" onClick={() => generateKeys("SANDBOX")}>
            <KeyRound className="ml-1 h-3.5 w-3.5" /> توليد مفاتيح Sandbox
          </Button>
          <Button size="sm" variant="outline" className="border-white/15 bg-white/5" onClick={() => generateKeys("SIMULATION")}>
            بيئة المحاكاة Simulation
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <strong>ملاحظة امتثال شفافة:</strong> البنية التحتية للربط والتوقيع (UBL 2.1 XML، تسلسل PIH/ICV، تجزئة SHA-256، توقيع ECDSA، وQR بالوسوم 1–9) مفعّلة ومحلية بالكامل. الإرسال الفعلي إلى بوابة فاتورة الحية يتطلب شهادة CSID رسمية صادرة من بوابة ZATCA للمنشأة.
        </div>
      </div>

      {config && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sb-glass p-3 text-xs">
            <div className="text-slate-400">البيئة النشطة</div>
            <div className="mt-1 text-base font-extrabold text-cyan-300">{config.env}</div>
          </div>
          <div className="sb-glass p-3 text-xs">
            <div className="text-slate-400">آخر عداد ICV</div>
            <div className="sb-num mt-1 text-base font-extrabold text-violet-300">{config.lastIcv}</div>
          </div>
          <div className="sb-glass p-3 text-xs">
            <div className="text-slate-400">مفتاح التوقيع ECDSA P-256</div>
            <div className="mt-1 text-base font-extrabold text-emerald-300">
              {config.hasPrivateKey ? "مُهيّأ ومشفّر AES-256-GCM" : "غير مُولّد بعد"}
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sb-glass overflow-x-auto p-4">
          <h3 className="mb-2 text-sm font-bold">الفواتير الجاهزة للتوقيع ({invoices.length})</h3>
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2">رقم الفاتورة</th>
                <th className="py-2">ICV</th>
                <th className="py-2">التجزئة</th>
                <th className="py-2">إجراء</th>
              </tr>
            </thead>
            <tbody>
              {invoices.slice(0, 15).map((inv) => (
                <tr key={inv.id} className="border-b border-white/5">
                  <td className="sb-num py-2 font-bold">{inv.number}</td>
                  <td className="sb-num py-2">{inv.icv ?? "—"}</td>
                  <td className="sb-num py-2 text-[10px] text-slate-400">
                    {inv.invoiceHash ? `${inv.invoiceHash.slice(0, 14)}…` : "لم تُوقّع"}
                  </td>
                  <td className="py-2">
                    <Button size="sm" variant="outline" className="h-7 border-white/15 bg-white/5 text-[11px]" onClick={() => generatePhase2(inv.id)}>
                      <FileCode2 className="ml-1 h-3 w-3" /> توليد المرحلة 2
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="sb-glass space-y-2 p-4">
          <h3 className="text-sm font-bold">معاينة UBL 2.1 XML / سجل الإرسال ({logs.length})</h3>
          {xmlPreview ? (
            <pre dir="ltr" className="sb-scroll max-h-72 overflow-auto rounded-lg bg-black/40 p-3 text-[10px] text-emerald-300">
              {xmlPreview}
            </pre>
          ) : (
            <div className="space-y-1.5 text-xs">
              {logs.length === 0 ? (
                <p className="text-slate-400">اضغط على &quot;توليد المرحلة 2&quot; لأي فاتورة لعرض مستند UBL 2.1 XML الموقع وسلسلة PIH.</p>
              ) : (
                logs.slice(0, 10).map((l) => (
                  <div key={l.id} className="flex justify-between rounded-lg border border-white/10 bg-black/20 px-3 py-2">
                    <span>{l.action} · {l.env}</span>
                    <span className="sb-chip border-cyan-400/30 bg-cyan-500/10 text-cyan-300">{l.status}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
