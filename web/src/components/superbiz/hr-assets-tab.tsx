"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Users, Building, Calculator } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtSar, sarToQirsh } from "@/lib/money";

interface EmpRow {
  id: string;
  empNo: string;
  fullName: string;
  jobTitle: string | null;
  baseSalary: number;
  allowances: number;
}
interface PayrollRow {
  id: string;
  periodLabel: string;
  totalNet: number;
  status: string;
}
interface AssetRow {
  id: string;
  assetCode: string;
  name: string;
  purchaseCost: number;
  accumulatedDepreciation: number;
  usefulLifeMonths: number;
  status: string;
}

export default function HrAssetsTab({
  refreshKey,
  onChanged,
}: {
  refreshKey: number;
  onChanged: () => void;
}) {
  const [employees, setEmployees] = useState<EmpRow[]>([]);
  const [runs, setRuns] = useState<PayrollRow[]>([]);
  const [assets, setAssets] = useState<AssetRow[]>([]);

  const [empName, setEmpName] = useState("");
  const [empTitle, setEmpTitle] = useState("محاسب");
  const [empSalary, setEmpSalary] = useState("6000");

  const [assetName, setAssetName] = useState("");
  const [assetCost, setAssetCost] = useState("12000");
  const [assetMonths, setAssetMonths] = useState("36");

  async function loadAll() {
    const [hRes, aRes] = await Promise.all([
      fetch("/api/hr").then((r) => r.json()),
      fetch("/api/assets").then((r) => r.json()),
    ]);
    setEmployees(hRes.employees ?? []);
    setRuns(hRes.runs ?? []);
    setAssets(aRes.assets ?? []);
  }

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [refreshKey]);

  async function addEmployee(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/hr", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "employee",
        fullName: empName.trim(),
        jobTitle: empTitle.trim(),
        baseSalary: sarToQirsh(Number(empSalary) || 0),
      }),
    });
    if (!res.ok) return toast.error("تعذر إضافة الموظف");
    toast.success("تم تسجيل الموظف");
    setEmpName("");
    await loadAll();
  }

  async function runPayroll() {
    const periodLabel = new Date().toISOString().slice(0, 7);
    const res = await fetch("/api/hr", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "payroll_run", periodLabel }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(d.error ?? "تعذر إعداد مسير الرواتب");
    toast.success(`تم اعتماد مسير رواتب ${periodLabel} وترحيل قيد الاستحقاق`);
    await loadAll();
    onChanged();
  }

  async function payPayroll(runId: string) {
    const res = await fetch("/api/hr", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "pay_payroll", runId }),
    });
    if (!res.ok) return toast.error("تعذر صرف الرواتب");
    toast.success("تم صرف مسير الرواتب وترحيل قيد الدفع");
    await loadAll();
    onChanged();
  }

  async function addAsset(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/assets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "create",
        name: assetName.trim(),
        purchaseCost: sarToQirsh(Number(assetCost) || 0),
        usefulLifeMonths: Number(assetMonths) || 36,
      }),
    });
    if (!res.ok) return toast.error("تعذر تسجيل الأصل الثابت");
    toast.success("تم تسجيل الأصل الثابت وترحيل قيد الاقتناء");
    setAssetName("");
    await loadAll();
    onChanged();
  }

  async function depreciateAsset(assetId: string) {
    const res = await fetch("/api/assets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "depreciate", assetId, months: 1 }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(d.error ?? "تعذر احتساب الإهلاك");
    toast.success("تم ترحيل قسط الإهلاك الشهري");
    await loadAll();
    onChanged();
  }

  return (
    <div className="sb-fade-in grid gap-4 lg:grid-cols-2">
      <div className="sb-glass space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-extrabold">
            <Users className="h-5 w-5 sb-violet-text" /> الموارد البشرية والرواتب
          </h2>
          <Button size="sm" className="bg-emerald-600 text-white" onClick={runPayroll}>
            إصدار مسير الشهر
          </Button>
        </div>
        <form onSubmit={addEmployee} className="grid grid-cols-3 gap-2">
          <input value={empName} onChange={(e) => setEmpName(e.target.value)} placeholder="اسم الموظف" className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" required />
          <input value={empTitle} onChange={(e) => setEmpTitle(e.target.value)} placeholder="المسمى" className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" />
          <div className="flex gap-1">
            <input type="number" value={empSalary} onChange={(e) => setEmpSalary(e.target.value)} placeholder="الراتب" className="sb-num w-full rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-xs" />
            <Button type="submit" size="sm" className="bg-violet-600 text-white">+</Button>
          </div>
        </form>
        <div className="space-y-1.5 text-xs">
          {employees.map((e) => (
            <div key={e.id} className="flex justify-between rounded-lg border border-white/10 bg-black/20 px-3 py-2">
              <span><strong>{e.fullName}</strong> · {e.jobTitle ?? "—"}</span>
              <span className="sb-num font-bold text-cyan-300">{fmtSar(e.baseSalary + e.allowances)}</span>
            </div>
          ))}
        </div>
        {runs.length > 0 && (
          <div className="space-y-1.5 border-t border-white/10 pt-2 text-xs">
            <div className="font-bold text-slate-400">مسيرات الرواتب</div>
            {runs.map((r) => (
              <div key={r.id} className="flex items-center justify-between rounded-lg border border-white/10 bg-black/20 px-3 py-2">
                <span>{r.periodLabel} · <strong className="sb-num">{fmtSar(r.totalNet)}</strong></span>
                {r.status === "POSTED" ? (
                  <Button size="sm" variant="outline" className="h-7 border-white/15 bg-white/5 text-[11px]" onClick={() => payPayroll(r.id)}>
                    صرف الآن
                  </Button>
                ) : (
                  <span className="sb-chip border-emerald-400/40 bg-emerald-500/15 text-emerald-300">{r.status}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="sb-glass space-y-3 p-4">
        <h2 className="flex items-center gap-2 text-base font-extrabold">
          <Building className="h-5 w-5 sb-cyan-text" /> الأصول الثابتة والإهلاك
        </h2>
        <form onSubmit={addAsset} className="grid grid-cols-3 gap-2">
          <input value={assetName} onChange={(e) => setAssetName(e.target.value)} placeholder="اسم الأصل الثابت" className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs" required />
          <input type="number" value={assetCost} onChange={(e) => setAssetCost(e.target.value)} placeholder="التكلفة (ر.س)" className="sb-num rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-xs" />
          <div className="flex gap-1">
            <input type="number" value={assetMonths} onChange={(e) => setAssetMonths(e.target.value)} placeholder="أشهر" className="sb-num w-full rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-xs" />
            <Button type="submit" size="sm" className="bg-cyan-600 text-white">+</Button>
          </div>
        </form>
        <div className="space-y-2 text-xs">
          {assets.map((a) => {
            const nbv = a.purchaseCost - a.accumulatedDepreciation;
            return (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/20 p-3">
                <div>
                  <div className="font-bold">{a.name} <span className="sb-num text-slate-400">({a.assetCode})</span></div>
                  <div className="sb-num text-[11px] text-slate-400">
                    التكلفة: {fmtSar(a.purchaseCost)} · مجمع الإهلاك: {fmtSar(a.accumulatedDepreciation)} · الدفتري: {fmtSar(nbv)}
                  </div>
                </div>
                <Button size="sm" variant="outline" className="h-7 border-white/15 bg-white/5 text-[11px]" onClick={() => depreciateAsset(a.id)}>
                  <Calculator className="ml-1 h-3 w-3" /> إهلاك شهر
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
