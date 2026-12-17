"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Landmark, ArrowUpDown, CheckSquare, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtSar, sarToQirsh } from "@/lib/money";

interface TreasuryAcc {
  id: string;
  code: string;
  name: string;
  kind: string;
  balance: number;
}
interface VoucherRow {
  id: string;
  voucherNo: string;
  kind: string;
  amount: number;
  memo: string;
  date: string;
}
interface ShiftRow {
  id: string;
  status: string;
  openingCash: number;
  expectedCash: number;
  actualCash: number | null;
  variance: number | null;
  openedAt: string;
  closedAt: string | null;
}

export default function TreasuryTab({
  refreshKey,
  onChanged,
}: {
  refreshKey: number;
  onChanged: () => void;
}) {
  const [accounts, setAccounts] = useState<TreasuryAcc[]>([]);
  const [vouchers, setVouchers] = useState<VoucherRow[]>([]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);

  const [vKind, setVKind] = useState<"RECEIPT" | "PAYMENT" | "TRANSFER">("RECEIPT");
  const [accId, setAccId] = useState("");
  const [toAccId, setToAccId] = useState("");
  const [amountSar, setAmountSar] = useState("500");
  const [memo, setMemo] = useState("");

  const [openCashSar, setOpenCashSar] = useState("500");
  const [closeCashSar, setCloseCashSar] = useState("500");

  async function loadAll() {
    const [tRes, pRes] = await Promise.all([
      fetch("/api/treasury").then((r) => r.json()),
      fetch("/api/pos").then((r) => r.json()),
    ]);
    setAccounts(tRes.accounts ?? []);
    setVouchers(tRes.vouchers ?? []);
    setShifts(pRes.shifts ?? []);
    if (!accId && tRes.accounts?.[0]?.id) setAccId(tRes.accounts[0].id);
  }

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [refreshKey]);

  async function submitVoucher(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/treasury", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "voucher",
        kind: vKind,
        accountId: accId,
        toAccountId: vKind === "TRANSFER" ? toAccId : undefined,
        amount: sarToQirsh(Number(amountSar) || 0),
        memo: memo.trim() || `سند ${vKind}`,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر ترحيل السند");
      return;
    }
    toast.success("تم ترحيل السند المالي والقيد المحاسبي بنجاح");
    setMemo("");
    await loadAll();
    onChanged();
  }

  async function openShift() {
    const res = await fetch("/api/pos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "open_shift", openingCash: sarToQirsh(Number(openCashSar) || 0) }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر فتح الوردية");
      return;
    }
    toast.success("تم فتح وردية الكاشير");
    await loadAll();
  }

  async function closeShift(shiftId: string) {
    const res = await fetch("/api/pos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "close_shift",
        shiftId,
        actualCash: sarToQirsh(Number(closeCashSar) || 0),
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر إغلاق الوردية");
      return;
    }
    toast.success("تم إغلاق الوردية وترحيل فروقات الصندوق (إن وجدت)");
    await loadAll();
    onChanged();
  }

  const openShiftRow = shifts.find((s) => s.status === "OPEN");

  return (
    <div className="sb-fade-in space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-extrabold">
          <Landmark className="h-5 w-5 sb-green-text" />
          الخزينة والبنوك وورديات نقاط البيع
        </h2>
        <p className="text-xs text-slate-400">
          صناديق وحسابات بنكية متعددة · سندات قبض وصرف وتحويل · ورديات كاشير بقيد عجز/زيادة تلقائي
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {accounts.map((a) => (
          <div key={a.id} className="sb-glass p-4">
            <div className="text-xs text-slate-400">{a.kind === "BANK" ? "حساب بنكي" : "صندوق نقدي"} · {a.code}</div>
            <div className="mt-0.5 font-bold">{a.name}</div>
            <div className="sb-num mt-2 text-lg font-extrabold text-emerald-300">{fmtSar(a.balance)}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <form onSubmit={submitVoucher} className="sb-glass space-y-3 p-4 lg:col-span-5">
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            <ArrowUpDown className="h-4 w-4 sb-cyan-text" /> سند خزينة جديد
          </h3>
          <select value={vKind} onChange={(e) => setVKind(e.target.value as typeof vKind)} className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm">
            <option value="RECEIPT">سند قبض (RECEIPT)</option>
            <option value="PAYMENT">سند صرف (PAYMENT)</option>
            <option value="TRANSFER">تحويل بين الصناديق/البنوك (TRANSFER)</option>
          </select>
          <select value={accId} onChange={(e) => setAccId(e.target.value)} className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm" required>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({fmtSar(a.balance)})</option>)}
          </select>
          {vKind === "TRANSFER" && (
            <select value={toAccId} onChange={(e) => setToAccId(e.target.value)} className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm" required>
              <option value="">— إلى صندوق / بنك —</option>
              {accounts.filter((a) => a.id !== accId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
          <input type="number" step="0.01" min="0.01" value={amountSar} onChange={(e) => setAmountSar(e.target.value)} placeholder="المبلغ (ر.س)" className="sb-num w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm" required />
          <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="البيان / الملاحظات" className="w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm" />
          <Button type="submit" className="w-full bg-violet-600 text-white">ترحيل السند</Button>
        </form>

        <div className="sb-glass space-y-3 p-4 lg:col-span-7">
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            <Clock className="h-4 w-4 sb-amber-text" /> إدارة وردية الكاشير (POS Shift)
          </h3>
          {openShiftRow ? (
            <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-3 space-y-2">
              <div className="flex justify-between text-sm font-bold">
                <span>وردية مفتوحة حالياً</span>
                <span className="sb-num text-emerald-300">المتوقع: {fmtSar(openShiftRow.expectedCash)}</span>
              </div>
              <div className="flex gap-2">
                <input type="number" step="0.01" value={closeCashSar} onChange={(e) => setCloseCashSar(e.target.value)} placeholder="النقد الفعلي في الدرج (ر.س)" className="sb-num flex-1 rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-sm" />
                <Button size="sm" className="bg-amber-600 text-white" onClick={() => closeShift(openShiftRow.id)}>
                  <CheckSquare className="ml-1 h-4 w-4" /> إغلاق وجرد الوردية
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <input type="number" step="0.01" value={openCashSar} onChange={(e) => setOpenCashSar(e.target.value)} placeholder="العهدة الافتتاحية (ر.س)" className="sb-num flex-1 rounded-lg border border-white/15 bg-black/25 px-3 py-1.5 text-sm" />
              <Button size="sm" className="bg-emerald-600 text-white" onClick={openShift}>فتح وردية جديدة</Button>
            </div>
          )}

          <h4 className="pt-2 text-xs font-bold text-slate-400">آخر السندات ({vouchers.length})</h4>
          <div className="sb-scroll max-h-60 overflow-y-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-1.5">الرقم</th>
                  <th className="py-1.5">النوع</th>
                  <th className="py-1.5">البيان</th>
                  <th className="py-1.5">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {vouchers.slice(0, 15).map((v) => (
                  <tr key={v.id} className="border-b border-white/5">
                    <td className="sb-num py-1.5 text-cyan-300">{v.voucherNo}</td>
                    <td className="py-1.5">{v.kind}</td>
                    <td className="py-1.5">{v.memo}</td>
                    <td className="sb-num py-1.5 font-bold">{fmtSar(v.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
