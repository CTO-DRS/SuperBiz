"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Warehouse, ArrowLeftRight, ClipboardCheck, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtSar } from "@/lib/money";

interface WarehouseRow {
  id: string;
  code: string;
  name: string;
}
interface StockRow {
  id: string;
  qty: number;
  avgCost: number;
  warehouse: { name: string };
  product: { id: string; name: string; sku: string };
}
interface MovementRow {
  id: string;
  type: string;
  qty: number;
  unitCost: number;
  totalCost: number;
  createdAt: string;
  product: { name: string };
  warehouse: { name: string };
}

export default function InventoryErpTab({
  refreshKey,
  onChanged,
}: {
  refreshKey: number;
  onChanged: () => void;
}) {
  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([]);
  const [stocks, setStocks] = useState<StockRow[]>([]);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [valuationMethod, setValuationMethod] = useState<"WEIGHTED_AVG" | "FIFO">("WEIGHTED_AVG");

  const [newWhCode, setNewWhCode] = useState("");
  const [newWhName, setNewWhName] = useState("");

  const [fromWh, setFromWh] = useState("");
  const [toWh, setToWh] = useState("");
  const [trProd, setTrProd] = useState("");
  const [trQty, setTrQty] = useState("1");

  const [cntWh, setCntWh] = useState("");
  const [cntProd, setCntProd] = useState("");
  const [cntQty, setCntQty] = useState("0");

  async function loadAll() {
    const res = await fetch("/api/inventory");
    const d = await res.json().catch(() => ({}));
    setWarehouses(d.warehouses ?? []);
    setStocks(d.stocks ?? []);
    setMovements(d.movements ?? []);
    if (d.company?.valuationMethod) setValuationMethod(d.company.valuationMethod);
  }

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [refreshKey]);

  async function postInv(body: Record<string, unknown>, okMsg: string) {
    const res = await fetch("/api/inventory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر تنفيذ عملية المخزون");
      return false;
    }
    toast.success(okMsg);
    await loadAll();
    onChanged();
    return true;
  }

  const uniqueProducts = Array.from(
    new Map(stocks.map((s) => [s.product.id, s.product])).values()
  );

  return (
    <div className="sb-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold">
            <Warehouse className="h-5 w-5 sb-violet-text" />
            إدارة المستودعات والتحويلات والجرد والتقييم
          </h2>
          <p className="text-xs text-slate-400">
            سياسة التقييم الحالية: <strong className="text-cyan-300">{valuationMethod}</strong> · حركات مرتبطة بالقيود المحاسبية تلقائياً
          </p>
        </div>
        <div className="flex gap-1.5">
          {(["WEIGHTED_AVG", "FIFO"] as const).map((m) => (
            <Button
              key={m}
              size="sm"
              variant={valuationMethod === m ? "default" : "outline"}
              className={valuationMethod === m ? "bg-violet-600 text-white" : "border-white/15 bg-white/5"}
              onClick={() =>
                postInv({ action: "set_valuation", method: m }, `تم اعتماد سياسة التقييم ${m}`)
              }
            >
              <Layers className="ml-1 h-3.5 w-3.5" /> {m}
            </Button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void postInv(
              { action: "warehouse", code: newWhCode.trim(), name: newWhName.trim() },
              "تم إنشاء المستودع الجديد"
            ).then((ok) => {
              if (ok) { setNewWhCode(""); setNewWhName(""); }
            });
          }}
          className="sb-glass space-y-2.5 p-4"
        >
          <h3 className="text-sm font-bold">إضافة مستودع جديد</h3>
          <input
            value={newWhCode}
            onChange={(e) => setNewWhCode(e.target.value)}
            placeholder="رمز المستودع (WH-02)"
            className="sb-num w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-xs"
            required
          />
          <input
            value={newWhName}
            onChange={(e) => setNewWhName(e.target.value)}
            placeholder="اسم المستودع"
            className="w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-xs"
            required
          />
          <Button type="submit" size="sm" className="w-full bg-violet-600 text-white">حفظ المستودع</Button>
        </form>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void postInv(
              {
                action: "transfer",
                fromWarehouseId: fromWh,
                toWarehouseId: toWh,
                productId: trProd,
                qty: Number(trQty) || 1,
              },
              "تم تنفيذ التحويل بين المستودعات"
            );
          }}
          className="sb-glass space-y-2.5 p-4"
        >
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            <ArrowLeftRight className="h-4 w-4 sb-cyan-text" /> تحويل بين مستودعين
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <select value={fromWh} onChange={(e) => setFromWh(e.target.value)} className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-xs" required>
              <option value="">من مستودع</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
            <select value={toWh} onChange={(e) => setToWh(e.target.value)} className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-xs" required>
              <option value="">إلى مستودع</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <select value={trProd} onChange={(e) => setTrProd(e.target.value)} className="col-span-2 rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-xs" required>
              <option value="">اختر الصنف</option>
              {uniqueProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <input type="number" min="1" value={trQty} onChange={(e) => setTrQty(e.target.value)} className="sb-num rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-xs" />
          </div>
          <Button type="submit" size="sm" className="w-full bg-cyan-600 text-white">تنفيذ التحويل</Button>
        </form>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void postInv(
              {
                action: "stocktake",
                warehouseId: cntWh,
                productId: cntProd,
                countedQty: Number(cntQty) || 0,
              },
              "تم اعتماد الجرد الفعلي وترحيل قيد التسوية"
            );
          }}
          className="sb-glass space-y-2.5 p-4"
        >
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            <ClipboardCheck className="h-4 w-4 sb-green-text" /> جرد فعلي وتسوية فروقات
          </h3>
          <select value={cntWh} onChange={(e) => setCntWh(e.target.value)} className="w-full rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-xs" required>
            <option value="">اختر المستودع</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <div className="grid grid-cols-3 gap-2">
            <select value={cntProd} onChange={(e) => setCntProd(e.target.value)} className="col-span-2 rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-xs" required>
              <option value="">اختر الصنف</option>
              {uniqueProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <input type="number" min="0" value={cntQty} onChange={(e) => setCntQty(e.target.value)} placeholder="الكمية الفعلية" className="sb-num rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-xs" />
          </div>
          <Button type="submit" size="sm" className="w-full bg-emerald-600 text-white">اعتماد الجرد</Button>
        </form>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="sb-glass overflow-x-auto p-4">
          <h3 className="mb-2 text-sm font-bold">أرصدة المستودعات ({stocks.length})</h3>
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2">المستودع</th>
                <th className="py-2">الصنف</th>
                <th className="py-2">الكمية</th>
                <th className="py-2">متوسط التكلفة</th>
              </tr>
            </thead>
            <tbody>
              {stocks.map((s) => (
                <tr key={s.id} className="border-b border-white/5">
                  <td className="py-2">{s.warehouse.name}</td>
                  <td className="py-2 font-bold">{s.product.name}</td>
                  <td className="sb-num py-2">{s.qty}</td>
                  <td className="sb-num py-2 text-cyan-300">{fmtSar(s.avgCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="sb-glass overflow-x-auto p-4">
          <h3 className="mb-2 text-sm font-bold">آخر الحركات المخزنية ({movements.length})</h3>
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2">النوع</th>
                <th className="py-2">الصنف</th>
                <th className="py-2">الكمية</th>
                <th className="py-2">القيمة</th>
              </tr>
            </thead>
            <tbody>
              {movements.slice(0, 20).map((m) => (
                <tr key={m.id} className="border-b border-white/5">
                  <td className="py-2 font-bold text-violet-300">{m.type}</td>
                  <td className="py-2">{m.product.name}</td>
                  <td className="sb-num py-2">{m.qty}</td>
                  <td className="sb-num py-2">{fmtSar(m.totalCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
