"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { BookOpen, Plus, RotateCcw, Lock, Unlock, Layers, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtSar, sarToQirsh } from "@/lib/money";

interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: string;
  isControl: boolean;
  active: boolean;
}
interface CostCenterRow {
  id: string;
  code: string;
  name: string;
}
interface FiscalPeriodRow {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
}
interface JournalRow {
  id: string;
  date: string;
  memo: string;
  refType: string;
  status: string;
  lines: Array<{ id: string; account: string; debit: number; credit: number }>;
}

export default function AccountingTab({
  refreshKey,
  onChanged,
}: {
  refreshKey: number;
  onChanged: () => void;
}) {
  const [section, setSection] = useState<"journals" | "coa" | "periods" | "costCenters">("journals");
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [journals, setJournals] = useState<JournalRow[]>([]);
  const [periods, setPeriods] = useState<FiscalPeriodRow[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenterRow[]>([]);
  const [loading, setLoading] = useState(true);

  // قيد يدوي جديد
  const [memo, setMemo] = useState("");
  const [lines, setLines] = useState<Array<{ account: string; debit: string; credit: string }>>([
    { account: "1010", debit: "", credit: "" },
    { account: "4000", debit: "", credit: "" },
  ]);

  // حساب جديد
  const [newAccCode, setNewAccCode] = useState("");
  const [newAccName, setNewAccName] = useState("");
  const [newAccType, setNewAccType] = useState<"ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE">("EXPENSE");

  // مركز تكلفة جديد
  const [ccCode, setCcCode] = useState("");
  const [ccName, setCcName] = useState("");

  async function loadAll() {
    setLoading(true);
    try {
      const [coaRes, jRes, pRes, ccRes] = await Promise.all([
        fetch("/api/accounting?view=coa").then((r) => r.json()),
        fetch("/api/accounting?view=journals").then((r) => r.json()),
        fetch("/api/accounting?view=periods").then((r) => r.json()),
        fetch("/api/accounting?view=costCenters").then((r) => r.json()),
      ]);
      setAccounts(coaRes.accounts ?? []);
      setJournals(jRes.journals ?? []);
      setPeriods(pRes.periods ?? []);
      setCostCenters(ccRes.costCenters ?? []);
    } catch {
      toast.error("تعذر تحميل بيانات المحاسبة");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [refreshKey]);

  const totalDebit = lines.reduce((s, l) => s + sarToQirsh(Number(l.debit) || 0), 0);
  const totalCredit = lines.reduce((s, l) => s + sarToQirsh(Number(l.credit) || 0), 0);
  const balanced = totalDebit > 0 && totalDebit === totalCredit;

  async function submitJournal(e: React.FormEvent) {
    e.preventDefault();
    if (!balanced) {
      toast.error("القيد غير متوازن — يجب أن يتساوى إجمالي المدين والدائن");
      return;
    }
    const payload = {
      action: "journal",
      memo: memo.trim() || "قيد يومية يدوي",
      lines: lines
        .map((l) => ({
          account: l.account,
          debit: sarToQirsh(Number(l.debit) || 0),
          credit: sarToQirsh(Number(l.credit) || 0),
        }))
        .filter((l) => l.debit > 0 || l.credit > 0),
    };
    const res = await fetch("/api/accounting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "فشل ترحيل القيد");
      return;
    }
    toast.success("تم ترحيل القيد المتوازن بنجاح");
    setMemo("");
    setLines([
      { account: "1010", debit: "", credit: "" },
      { account: "4000", debit: "", credit: "" },
    ]);
    await loadAll();
    onChanged();
  }

  async function reverseJournal(entryId: string) {
    const reason = window.prompt("سبب عكس القيد المحاسبي:", "تصحيح قيد مرحّل");
    if (!reason) return;
    const res = await fetch("/api/accounting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reverse", entryId, reason }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر عكس القيد");
      return;
    }
    toast.success("تم إنشاء القيد العكسي المعتمد");
    await loadAll();
    onChanged();
  }

  async function addAccount(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/accounting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "account",
        code: newAccCode.trim(),
        name: newAccName.trim(),
        type: newAccType,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر إنشاء الحساب");
      return;
    }
    toast.success("تمت إضافة الحساب إلى شجرة الحسابات");
    setNewAccCode("");
    setNewAccName("");
    await loadAll();
  }

  async function togglePeriod(p: FiscalPeriodRow) {
    const action = p.status === "OPEN" ? "close_period" : "reopen_period";
    const res = await fetch("/api/accounting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, periodId: p.id }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر تحديث حالة الفترة المالية");
      return;
    }
    toast.success(p.status === "OPEN" ? "تم إغلاق الفترة المالية" : "تمت إعادة فتح الفترة");
    await loadAll();
  }

  async function runClosing(periodId: string) {
    const res = await fetch("/api/accounting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "closing_entry", periodId }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر تنفيذ قيد الإقفال السنوي");
      return;
    }
    toast.success("تم ترحيل قيد إقفال الأرباح والخسائر في الأرباح المبقاة");
    await loadAll();
    onChanged();
  }

  async function addCostCenter(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/accounting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "cost_center", code: ccCode.trim(), name: ccName.trim() }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر إنشاء مركز التكلفة");
      return;
    }
    toast.success("تم إنشاء مركز التكلفة");
    setCcCode("");
    setCcName("");
    await loadAll();
  }

  return (
    <div className="sb-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold">
            <BookOpen className="h-5 w-5 sb-violet-text" />
            النواة المحاسبية — القيد المزدوج وشجرة الحسابات
          </h2>
          <p className="text-xs text-slate-400">
            قيود مرحّلة غير قابلة للحذف أو التعديل المباشر · عكس قيود موثّق · إقفال الفترات المالية
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["journals", "القيود اليومية"],
              ["coa", `شجرة الحسابات (${accounts.length})`],
              ["periods", `الفترات المالية (${periods.length})`],
              ["costCenters", `مراكز التكلفة (${costCenters.length})`],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              variant={section === id ? "default" : "outline"}
              onClick={() => setSection(id)}
              className={section === id ? "bg-violet-600 text-white" : "border-white/15 bg-white/5"}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      {section === "journals" && (
        <div className="grid gap-4 lg:grid-cols-12">
          <form onSubmit={submitJournal} className="sb-glass space-y-3 p-4 lg:col-span-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">ترحيل قيد يومية يدوي</h3>
              <span
                className={`sb-chip ${
                  balanced
                    ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                    : "border-amber-400/40 bg-amber-500/15 text-amber-300"
                }`}
              >
                <Scale className="h-3 w-3" />
                {balanced ? "متوازن" : "غير متوازن"}
              </span>
            </div>
            <input
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="البيان / شرح القيد المحاسبي"
              className="w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
              required
            />
            <div className="space-y-2">
              {lines.map((l, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-1.5">
                  <select
                    value={l.account}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, account: e.target.value } : x))
                      )
                    }
                    className="col-span-6 rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-xs"
                  >
                    {accounts.map((a) => (
                      <option key={a.code} value={a.code}>
                        {a.code} — {a.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="مدين"
                    value={l.debit}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, debit: e.target.value, credit: "" } : x))
                      )
                    }
                    className="sb-num col-span-3 rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-xs"
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="دائن"
                    value={l.credit}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, credit: e.target.value, debit: "" } : x))
                      )
                    }
                    className="sb-num col-span-3 rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-xs"
                  />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>إجمالي المدين: <strong className="sb-num sb-green-text">{fmtSar(totalDebit)}</strong></span>
              <span>إجمالي الدائن: <strong className="sb-num sb-cyan-text">{fmtSar(totalCredit)}</strong></span>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="border-white/15 bg-white/5"
                onClick={() => setLines((p) => [...p, { account: "1010", debit: "", credit: "" }])}
              >
                <Plus className="ml-1 h-3.5 w-3.5" /> سطر جديد
              </Button>
              <Button type="submit" size="sm" disabled={!balanced} className="mr-auto bg-violet-600 text-white">
                ترحيل القيد
              </Button>
            </div>
          </form>

          <div className="sb-glass overflow-hidden p-4 lg:col-span-7">
            <h3 className="mb-3 text-sm font-bold">سجل القيود المرحّلة ({journals.length})</h3>
            {loading ? (
              <p className="text-xs text-slate-400">جارٍ التحميل…</p>
            ) : (
              <div className="sb-scroll max-h-[520px] space-y-2.5 overflow-y-auto pl-1">
                {journals.map((j) => {
                  const sumD = j.lines.reduce((s, l) => s + l.debit, 0);
                  return (
                    <div key={j.id} className="rounded-xl border border-white/10 bg-black/20 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold">{j.memo}</div>
                          <div className="text-[11px] text-slate-400">
                            {new Date(j.date).toLocaleString("ar-SA")} · {j.refType} ·{" "}
                            <span className="sb-num">{fmtSar(sumD)}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`sb-chip ${
                              j.status === "REVERSED"
                                ? "border-amber-400/40 bg-amber-500/15 text-amber-300"
                                : "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                            }`}
                          >
                            {j.status}
                          </span>
                          {j.status === "POSTED" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 border-white/15 bg-white/5 px-2 text-xs"
                              onClick={() => reverseJournal(j.id)}
                            >
                              <RotateCcw className="ml-1 h-3 w-3" /> عكس القيد
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 grid gap-1 border-t border-white/5 pt-2 text-xs">
                        {j.lines.map((l) => (
                          <div key={l.id} className="flex justify-between text-slate-300">
                            <span>حساب {l.account}</span>
                            <span className="sb-num">
                              {l.debit > 0 ? `مدين ${fmtSar(l.debit)}` : `دائن ${fmtSar(l.credit)}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {section === "coa" && (
        <div className="grid gap-4 lg:grid-cols-12">
          <form onSubmit={addAccount} className="sb-glass space-y-3 p-4 lg:col-span-4">
            <h3 className="text-sm font-bold">إضافة حساب جديد في الدليل</h3>
            <input
              value={newAccCode}
              onChange={(e) => setNewAccCode(e.target.value)}
              placeholder="رقم الحساب (مثال: 5080)"
              className="sb-num w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
              required
            />
            <input
              value={newAccName}
              onChange={(e) => setNewAccName(e.target.value)}
              placeholder="اسم الحساب"
              className="w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
              required
            />
            <select
              value={newAccType}
              onChange={(e) => setNewAccType(e.target.value as typeof newAccType)}
              className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm"
            >
              <option value="ASSET">أصول (ASSET)</option>
              <option value="LIABILITY">التزامات (LIABILITY)</option>
              <option value="EQUITY">حقوق ملكية (EQUITY)</option>
              <option value="REVENUE">إيرادات (REVENUE)</option>
              <option value="EXPENSE">مصروفات (EXPENSE)</option>
            </select>
            <Button type="submit" className="w-full bg-violet-600 text-white">
              <Plus className="ml-1 h-4 w-4" /> حفظ الحساب
            </Button>
          </form>

          <div className="sb-glass overflow-x-auto p-4 lg:col-span-8">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2">الرمز</th>
                  <th className="py-2">اسم الحساب</th>
                  <th className="py-2">النوع</th>
                  <th className="py-2">رقابي</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-b border-white/5">
                    <td className="sb-num py-2 font-bold text-violet-300">{a.code}</td>
                    <td className="py-2">{a.name}</td>
                    <td className="py-2">{a.type}</td>
                    <td className="py-2">{a.isControl ? "نعم" : "لا"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === "periods" && (
        <div className="sb-glass space-y-3 p-4">
          <h3 className="text-sm font-bold">إدارة الفترات المالية والإقفال السنوي</h3>
          <div className="grid gap-3 md:grid-cols-2">
            {periods.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/20 p-3">
                <div>
                  <div className="font-bold">{p.name}</div>
                  <div className="sb-num text-xs text-slate-400">
                    {p.startDate.slice(0, 10)} → {p.endDate.slice(0, 10)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`sb-chip ${
                      p.status === "OPEN"
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                        : "border-rose-400/40 bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {p.status === "OPEN" ? "مفتوحة" : "مغلقة"}
                  </span>
                  <Button size="sm" variant="outline" className="border-white/15 bg-white/5" onClick={() => togglePeriod(p)}>
                    {p.status === "OPEN" ? <Lock className="ml-1 h-3.5 w-3.5" /> : <Unlock className="ml-1 h-3.5 w-3.5" />}
                    {p.status === "OPEN" ? "إغلاق" : "فتح"}
                  </Button>
                  <Button size="sm" className="bg-cyan-600 text-white" onClick={() => runClosing(p.id)}>
                    قيد الإقفال
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {section === "costCenters" && (
        <div className="grid gap-4 lg:grid-cols-12">
          <form onSubmit={addCostCenter} className="sb-glass space-y-3 p-4 lg:col-span-4">
            <h3 className="flex items-center gap-1.5 text-sm font-bold">
              <Layers className="h-4 w-4 sb-cyan-text" /> مركز تكلفة جديد
            </h3>
            <input
              value={ccCode}
              onChange={(e) => setCcCode(e.target.value)}
              placeholder="الرمز (مثال: CC-OPS)"
              className="sb-num w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
              required
            />
            <input
              value={ccName}
              onChange={(e) => setCcName(e.target.value)}
              placeholder="اسم مركز التكلفة"
              className="w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
              required
            />
            <Button type="submit" className="w-full bg-violet-600 text-white">حفظ</Button>
          </form>
          <div className="sb-glass p-4 lg:col-span-8">
            <div className="grid gap-2 sm:grid-cols-2">
              {costCenters.map((c) => (
                <div key={c.id} className="rounded-xl border border-white/10 bg-black/20 p-3">
                  <div className="sb-num text-xs text-cyan-300">{c.code}</div>
                  <div className="font-bold">{c.name}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
