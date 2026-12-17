"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ClipboardList, ArrowRightLeft, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtSar, sarToQirsh } from "@/lib/money";

interface DocRow {
  id: string;
  docNo: string;
  kind: string;
  status: string;
  total: number;
  date: string;
  party?: { name: string } | null;
}

interface PartyRow {
  id: string;
  name: string;
  kind: string;
}

interface ProductRow {
  id: string;
  name: string;
  price: number;
  cost: number;
}

const KIND_LABELS: Record<string, string> = {
  QUOTATION: "عرض سعر",
  SALES_ORDER: "أمر بيع",
  PURCHASE_REQUEST: "طلب شراء",
  PURCHASE_ORDER: "أمر شراء",
  CREDIT_NOTE: "إشعار دائن",
  DEBIT_NOTE: "إشعار مدين",
};

export default function CommercialTab({
  refreshKey,
  onChanged,
}: {
  refreshKey: number;
  onChanged: () => void;
}) {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [parties, setParties] = useState<PartyRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [kind, setKind] = useState<keyof typeof KIND_LABELS>("QUOTATION");
  const [partyId, setPartyId] = useState("");
  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState("2");
  const [priceSar, setPriceSar] = useState("100");
  const [landedSar, setLandedSar] = useState("0");

  async function loadAll() {
    const [dRes, pRes, prRes] = await Promise.all([
      fetch("/api/commercial").then((r) => r.json()),
      fetch("/api/parties").then((r) => r.json()),
      fetch("/api/products").then((r) => r.json()),
    ]);
    setDocs(dRes.docs ?? []);
    setParties(pRes.parties ?? []);
    setProducts(prRes.products ?? []);
  }

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [refreshKey]);

  async function createDoc(e: React.FormEvent) {
    e.preventDefault();
    const prod = products.find((p) => p.id === productId);
    const res = await fetch("/api/commercial", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "create",
        kind,
        partyId: partyId || null,
        landedCost: sarToQirsh(Number(landedSar) || 0),
        items: [
          {
            productId: prod?.id ?? null,
            desc: prod?.name ?? "بند تجاري",
            qty: Number(qty) || 1,
            unitPrice: sarToQirsh(Number(priceSar) || 0),
          },
        ],
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر إنشاء المستند التجاري");
      return;
    }
    toast.success(`تم إنشاء ${KIND_LABELS[kind]} بنجاح`);
    await loadAll();
    onChanged();
  }

  async function convertToInvoice(docId: string) {
    const res = await fetch("/api/commercial", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "convert_to_invoice", docId }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(d.error ?? "تعذر تحويل المستند إلى فاتورة");
      return;
    }
    toast.success(`تم التحويل والترحيل إلى فاتورة ${d.invoice?.number ?? ""}`);
    await loadAll();
    onChanged();
  }

  return (
    <div className="sb-fade-in space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-extrabold">
          <ClipboardList className="h-5 w-5 sb-cyan-text" />
          دورة المبيعات والمشتريات (عروض الأسعار · أوامر البيع والشراء · التكاليف الإضافية)
        </h2>
        <p className="text-xs text-slate-400">
          تحويل مباشر من عرض سعر أو أمر شراء إلى فاتورة رسمية بقيد مزدوج وحركة مخزون وتكلفة Landed Cost
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <form onSubmit={createDoc} className="sb-glass space-y-3 p-4 lg:col-span-4">
          <h3 className="text-sm font-bold">مستند تجاري جديد</h3>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as keyof typeof KIND_LABELS)}
            className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm"
          >
            {Object.entries(KIND_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select
            value={partyId}
            onChange={(e) => setPartyId(e.target.value)}
            className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm"
          >
            <option value="">— اختر عميل / مورد —</option>
            {parties.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.kind})</option>
            ))}
          </select>
          <select
            value={productId}
            onChange={(e) => {
              setProductId(e.target.value);
              const pr = products.find((x) => x.id === e.target.value);
              if (pr) setPriceSar(((kind.startsWith("PURCHASE") ? pr.cost : pr.price) / 100).toFixed(2));
            }}
            className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm"
          >
            <option value="">— اختر صنفاً —</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="number"
              min="1"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              placeholder="الكمية"
              className="sb-num rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              value={priceSar}
              onChange={(e) => setPriceSar(e.target.value)}
              placeholder="سعر الوحدة (ر.س)"
              className="sb-num rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
            />
          </div>
          {kind.startsWith("PURCHASE") && (
            <input
              type="number"
              step="0.01"
              min="0"
              value={landedSar}
              onChange={(e) => setLandedSar(e.target.value)}
              placeholder="تكاليف الشحن والجمارك Landed Cost (ر.س)"
              className="sb-num w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"
            />
          )}
          <Button type="submit" className="w-full bg-violet-600 text-white">
            <Plus className="ml-1 h-4 w-4" /> إنشاء المستند
          </Button>
        </form>

        <div className="sb-glass overflow-x-auto p-4 lg:col-span-8">
          <h3 className="mb-3 text-sm font-bold">المستندات التجارية ({docs.length})</h3>
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2">الرقم</th>
                <th className="py-2">النوع</th>
                <th className="py-2">الطرف</th>
                <th className="py-2">الإجمالي</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">إجراء</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id} className="border-b border-white/5">
                  <td className="sb-num py-2 font-bold text-cyan-300">{d.docNo}</td>
                  <td className="py-2">{KIND_LABELS[d.kind] ?? d.kind}</td>
                  <td className="py-2">{d.party?.name ?? "—"}</td>
                  <td className="sb-num py-2 font-bold">{fmtSar(d.total)}</td>
                  <td className="py-2">{d.status}</td>
                  <td className="py-2">
                    {d.status !== "CONVERTED" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 border-white/15 bg-white/5 px-2 text-[11px]"
                        onClick={() => convertToInvoice(d.id)}
                      >
                        <ArrowRightLeft className="ml-1 h-3 w-3" /> تحويل لفاتورة
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
