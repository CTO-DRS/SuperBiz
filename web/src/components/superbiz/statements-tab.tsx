"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FileSpreadsheet, Printer, CheckCircle2, AlertTriangle, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtSar } from "@/lib/money";

type StatementKey =
  | "trial_balance"
  | "income_statement"
  | "balance_sheet"
  | "cash_flow"
  | "equity_changes"
  | "general_ledger"
  | "aging";

const STATEMENTS: Array<{ id: StatementKey; label: string }> = [
  { id: "trial_balance", label: "1. ميزان المراجعة" },
  { id: "income_statement", label: "2. قائمة الدخل" },
  { id: "balance_sheet", label: "3. المركز المالي (الميزانية)" },
  { id: "cash_flow", label: "4. التدفقات النقدية" },
  { id: "equity_changes", label: "5. التغيرات في حقوق الملكية" },
  { id: "general_ledger", label: "6. دفتر الأستاذ العام" },
  { id: "aging", label: "7. أعمار الذمم (AR/AP)" },
];

export default function StatementsTab({ refreshKey }: { refreshKey: number }) {
  const [view, setView] = useState<StatementKey>("trial_balance");
  const [consolidated, setConsolidated] = useState(false);
  const [accountCode, setAccountCode] = useState("1010");
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ view });
    if (consolidated) params.set("consolidated", "1");
    if (view === "general_ledger") params.set("account", accountCode);
    fetch(`/api/accounting?${params.toString()}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => toast.error("تعذر تحميل القائمة المالية"))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [view, consolidated, accountCode, refreshKey]);

  const exportUrl = (format: "csv" | "xls") => {
    const typeMap: Record<StatementKey, string> = {
      trial_balance: "trial_balance",
      income_statement: "income_statement",
      balance_sheet: "balance_sheet",
      cash_flow: "cash_flow",
      equity_changes: "equity_changes",
      general_ledger: "trial_balance",
      aging: "aging",
    };
    return `/api/reports?export=${format}&type=${typeMap[view]}`;
  };

  return (
    <div className="sb-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold">القوائم المالية السبع المعتمدة (IFRS / SOCPA)</h2>
          <p className="text-xs text-slate-400">
            مستخرجة مباشرة من القيود اليومية المرحّلة بأرقام قروش دقيقة — مع دعم التوحيد متعدد الشركات والتصدير
          </p>
        </div>
        <div className="sb-no-print flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={consolidated ? "default" : "outline"}
            onClick={() => setConsolidated((v) => !v)}
            className={consolidated ? "bg-cyan-600 text-white" : "border-white/15 bg-white/5"}
          >
            <Building2 className="ml-1 h-3.5 w-3.5" />
            {consolidated ? "تقرير موحّد (كل الشركات)" : "شركة واحدة"}
          </Button>
          <a href={exportUrl("csv")}>
            <Button size="sm" variant="outline" className="border-white/15 bg-white/5">
              <FileSpreadsheet className="ml-1 h-3.5 w-3.5" /> CSV
            </Button>
          </a>
          <a href={exportUrl("xls")}>
            <Button size="sm" variant="outline" className="border-white/15 bg-white/5">
              <FileSpreadsheet className="ml-1 h-3.5 w-3.5" /> Excel (.xls)
            </Button>
          </a>
          <Button size="sm" className="bg-violet-600 text-white" onClick={() => window.print()}>
            <Printer className="ml-1 h-3.5 w-3.5" /> طباعة / PDF
          </Button>
        </div>
      </div>

      <div className="sb-no-print flex flex-wrap gap-1.5">
        {STATEMENTS.map((s) => (
          <Button
            key={s.id}
            size="sm"
            variant={view === s.id ? "default" : "outline"}
            onClick={() => setView(s.id)}
            className={view === s.id ? "bg-violet-600 text-white" : "border-white/15 bg-white/5"}
          >
            {s.label}
          </Button>
        ))}
      </div>

      {view === "general_ledger" && (
        <div className="sb-no-print flex items-center gap-2">
          <label className="text-xs text-slate-300">رمز الحساب:</label>
          <input
            value={accountCode}
            onChange={(e) => setAccountCode(e.target.value)}
            className="sb-num w-32 rounded-lg border border-white/15 bg-black/25 px-3 py-1.5 text-sm"
          />
        </div>
      )}

      <div className="sb-glass overflow-x-auto p-4">
        {loading || !data ? (
          <p className="text-xs text-slate-400">جارٍ إعداد القائمة المالية…</p>
        ) : (
          <StatementRenderer view={view} data={data} />
        )}
      </div>
    </div>
  );
}

function StatementRenderer({ view, data }: { view: StatementKey; data: Record<string, unknown> }) {
  if (view === "trial_balance") {
    const rows = (data.rows as Array<{ code: string; name: string; type: string; debit: number; credit: number }>) ?? [];
    const totalDebit = Number(data.totalDebit ?? 0);
    const totalCredit = Number(data.totalCredit ?? 0);
    const balanced = Boolean(data.balanced);
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-bold">ميزان المراجعة</h3>
          <span className={`sb-chip ${balanced ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300" : "border-rose-400/40 bg-rose-500/15 text-rose-300"}`}>
            {balanced ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
            {balanced ? "متوازن 100%" : "يوجد فرق"}
          </span>
        </div>
        <table className="w-full text-right text-xs">
          <thead>
            <tr className="border-b border-white/10 text-slate-400">
              <th className="py-2">الرمز</th>
              <th className="py-2">الحساب</th>
              <th className="py-2">النوع</th>
              <th className="py-2">مدين</th>
              <th className="py-2">دائن</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.code} className="border-b border-white/5">
                <td className="sb-num py-2 font-bold text-violet-300">{r.code}</td>
                <td className="py-2">{r.name}</td>
                <td className="py-2">{r.type}</td>
                <td className="sb-num py-2">{fmtSar(r.debit)}</td>
                <td className="sb-num py-2">{fmtSar(r.credit)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-white/20 font-extrabold">
              <td colSpan={3} className="py-2">الإجمالي</td>
              <td className="sb-num py-2 text-emerald-300">{fmtSar(totalDebit)}</td>
              <td className="sb-num py-2 text-cyan-300">{fmtSar(totalCredit)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    );
  }

  if (view === "income_statement") {
    const rev = Number(data.totalRevenue ?? 0);
    const cogs = Number(data.totalCogs ?? 0);
    const gross = Number(data.grossProfit ?? 0);
    const opex = Number(data.totalOperatingExpenses ?? 0);
    const net = Number(data.netIncome ?? 0);
    return (
      <div className="space-y-3">
        <h3 className="font-bold">قائمة الدخل (الأرباح والخسائر)</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[
            ["إجمالي الإيرادات", rev, "text-emerald-300"],
            ["تكلفة المبيعات (COGS)", cogs, "text-amber-300"],
            ["مجمل الربح", gross, "text-cyan-300"],
            ["المصروفات التشغيلية", opex, "text-rose-300"],
            ["صافي الربح / (الخسارة)", net, net >= 0 ? "text-emerald-300" : "text-rose-300"],
          ].map(([lbl, val, cls]) => (
            <div key={String(lbl)} className="rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-xs text-slate-400">{String(lbl)}</div>
              <div className={`sb-num mt-1 text-base font-extrabold ${String(cls)}`}>{fmtSar(Number(val))}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (view === "balance_sheet") {
    const assets = Number(data.totalAssets ?? 0);
    const liabilities = Number(data.totalLiabilities ?? 0);
    const equity = Number(data.totalEquity ?? 0);
    const balanced = Boolean(data.balanced);
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-bold">قائمة المركز المالي (الميزانية العمومية)</h3>
          <span className={`sb-chip ${balanced ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300" : "border-rose-400/40 bg-rose-500/15 text-rose-300"}`}>
            {balanced ? "الأصول = الالتزامات + حقوق الملكية ✓" : "غير متوازنة"}
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-white/10 bg-black/20 p-4">
            <div className="text-xs text-slate-400">إجمالي الأصول</div>
            <div className="sb-num mt-1 text-xl font-extrabold text-emerald-300">{fmtSar(assets)}</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/20 p-4">
            <div className="text-xs text-slate-400">إجمالي الالتزامات</div>
            <div className="sb-num mt-1 text-xl font-extrabold text-amber-300">{fmtSar(liabilities)}</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/20 p-4">
            <div className="text-xs text-slate-400">إجمالي حقوق الملكية (شامل صافي الربح)</div>
            <div className="sb-num mt-1 text-xl font-extrabold text-cyan-300">{fmtSar(equity)}</div>
          </div>
        </div>
      </div>
    );
  }

  if (view === "cash_flow") {
    return (
      <div className="space-y-3">
        <h3 className="font-bold">قائمة التدفقات النقدية</h3>
        <div className="grid gap-3 sm:grid-cols-4">
          {[
            ["التدفقات التشغيلية", Number(data.operating ?? 0)],
            ["التدفقات الاستثمارية", Number(data.investing ?? 0)],
            ["التدفقات التمويلية", Number(data.financing ?? 0)],
            ["صافي التغير في النقد", Number(data.netChange ?? 0)],
          ].map(([l, v]) => (
            <div key={String(l)} className="rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-xs text-slate-400">{String(l)}</div>
              <div className="sb-num mt-1 text-lg font-extrabold text-cyan-300">{fmtSar(Number(v))}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (view === "equity_changes") {
    return (
      <div className="space-y-3">
        <h3 className="font-bold">قائمة التغيرات في حقوق الملكية</h3>
        <div className="grid gap-3 sm:grid-cols-4">
          {[
            ["الرصيد الافتتاحي", Number(data.openingEquity ?? 0)],
            ["مساهمات رأس المال", Number(data.capitalContributions ?? 0)],
            ["صافي الربح / (الخسارة)", Number(data.netIncome ?? 0)],
            ["الرصيد الختامي", Number(data.closingEquity ?? 0)],
          ].map(([l, v]) => (
            <div key={String(l)} className="rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-xs text-slate-400">{String(l)}</div>
              <div className="sb-num mt-1 text-lg font-extrabold text-violet-300">{fmtSar(Number(v))}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (view === "general_ledger") {
    const entries = (data.entries as Array<{ date: string; memo: string; debit: number; credit: number; balance: number }>) ?? [];
    return (
      <div className="space-y-3">
        <h3 className="font-bold">دفتر الأستاذ العام — حساب {String(data.account ?? "")}</h3>
        <table className="w-full text-right text-xs">
          <thead>
            <tr className="border-b border-white/10 text-slate-400">
              <th className="py-2">التاريخ</th>
              <th className="py-2">البيان</th>
              <th className="py-2">مدين</th>
              <th className="py-2">دائن</th>
              <th className="py-2">الرصيد التراكمي</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e, i) => (
              <tr key={i} className="border-b border-white/5">
                <td className="sb-num py-2">{e.date.slice(0, 10)}</td>
                <td className="py-2">{e.memo}</td>
                <td className="sb-num py-2">{fmtSar(e.debit)}</td>
                <td className="sb-num py-2">{fmtSar(e.credit)}</td>
                <td className="sb-num py-2 font-bold text-cyan-300">{fmtSar(e.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const buckets = (data.buckets as Array<{ partyName: string; kind: string; current: number; d30: number; d60: number; d90Plus: number; total: number }>) ?? [];
  return (
    <div className="space-y-3">
      <h3 className="font-bold">تحليل أعمار الذمم (AR / AP Aging)</h3>
      <table className="w-full text-right text-xs">
        <thead>
          <tr className="border-b border-white/10 text-slate-400">
            <th className="py-2">الطرف</th>
            <th className="py-2">النوع</th>
            <th className="py-2">0-30 يوم</th>
            <th className="py-2">31-60 يوم</th>
            <th className="py-2">61-90 يوم</th>
            <th className="py-2">+90 يوم</th>
            <th className="py-2">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          {buckets.map((b, i) => (
            <tr key={i} className="border-b border-white/5">
              <td className="py-2 font-bold">{b.partyName}</td>
              <td className="py-2">{b.kind}</td>
              <td className="sb-num py-2">{fmtSar(b.current)}</td>
              <td className="sb-num py-2">{fmtSar(b.d30)}</td>
              <td className="sb-num py-2">{fmtSar(b.d60)}</td>
              <td className="sb-num py-2 text-rose-300">{fmtSar(b.d90Plus)}</td>
              <td className="sb-num py-2 font-bold text-amber-300">{fmtSar(b.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
