"use client";

/**
 * هيكل SuperBiz Universal ERP (Phase 7 & Phase 8)
 * - واجهة PWA متجاوبة بالكامل (سطح المكتب: Sidebar ذكي قابل للطي · الجوال: شريط سفلي + قائمة منزلقة)
 * - دعم العربية RTL والإنجليزية LTR، والوضع الداكن والفاتح
 * - محول الشركات (Multi-Company)، حالة الاتصال والمزامنة من IndexedDB، وتسجيل Service Worker
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LayoutDashboard, ShoppingCart, FileText, Package, HandCoins,
  Receipt, BarChart3, Map, ShieldCheck, RefreshCw, Store,
  HeartPulse, BookOpen, FileSpreadsheet, ClipboardList, Warehouse,
  Landmark, Users, QrCode, Building2, Sun, Moon, Languages,
  Wifi, WifiOff, CloudUpload, PanelRightClose, PanelRightOpen,
  Menu, X, LogOut,
} from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t, type Lang, type DictKey } from "@/lib/i18n";
import { listOfflineOps, runOfflineSync } from "@/lib/offline-queue";

import DashboardTab from "@/components/superbiz/dashboard-tab";
import PosTab from "@/components/superbiz/pos-tab";
import AccountingTab from "@/components/superbiz/accounting-tab";
import StatementsTab from "@/components/superbiz/statements-tab";
import CommercialTab from "@/components/superbiz/commercial-tab";
import InvoicesTab from "@/components/superbiz/invoices-tab";
import InventoryTab from "@/components/superbiz/inventory-tab";
import InventoryErpTab from "@/components/superbiz/inventory-erp-tab";
import TreasuryTab from "@/components/superbiz/treasury-tab";
import DebtsTab from "@/components/superbiz/debts-tab";
import ExpensesTab from "@/components/superbiz/expenses-tab";
import HrAssetsTab from "@/components/superbiz/hr-assets-tab";
import ZatcaTab from "@/components/superbiz/zatca-tab";
import ReportsTab from "@/components/superbiz/reports-tab";
import AdminTab from "@/components/superbiz/admin-tab";
import RoadmapTab from "@/components/superbiz/roadmap-tab";
import InspectionTab from "@/components/superbiz/inspection-tab";

export const TABS: ReadonlyArray<{
  id:
    | "dashboard"
    | "pos"
    | "accounting"
    | "statements"
    | "commercial"
    | "invoices"
    | "inventory"
    | "warehouses"
    | "treasury"
    | "debts"
    | "expenses"
    | "hrAssets"
    | "zatca"
    | "reports"
    | "admin"
    | "roadmap"
    | "inspection";
  labelKey: DictKey;
  icon: React.ComponentType<{ className?: string }>;
  group: "core" | "finance" | "ops" | "system";
}> = [
  { id: "dashboard", labelKey: "dashboard", icon: LayoutDashboard, group: "core" },
  { id: "pos", labelKey: "pos", icon: ShoppingCart, group: "core" },
  { id: "invoices", labelKey: "invoices", icon: FileText, group: "core" },
  { id: "commercial", labelKey: "commercial", icon: ClipboardList, group: "core" },
  { id: "accounting", labelKey: "accounting", icon: BookOpen, group: "finance" },
  { id: "statements", labelKey: "statements", icon: FileSpreadsheet, group: "finance" },
  { id: "treasury", labelKey: "treasury", icon: Landmark, group: "finance" },
  { id: "debts", labelKey: "debts", icon: HandCoins, group: "finance" },
  { id: "expenses", labelKey: "expenses", icon: Receipt, group: "finance" },
  { id: "inventory", labelKey: "inventory", icon: Package, group: "ops" },
  { id: "warehouses", labelKey: "inventory", icon: Warehouse, group: "ops" },
  { id: "hrAssets", labelKey: "hrAssets", icon: Users, group: "ops" },
  { id: "zatca", labelKey: "zatca", icon: QrCode, group: "ops" },
  { id: "reports", labelKey: "reports", icon: BarChart3, group: "system" },
  { id: "admin", labelKey: "admin", icon: Building2, group: "system" },
  { id: "roadmap", labelKey: "roadmap", icon: Map, group: "system" },
  { id: "inspection", labelKey: "inspection", icon: ShieldCheck, group: "system" },
] as const;

export type TabId = (typeof TABS)[number]["id"];

export default function SuperBizApp() {
  const router = useRouter();
  const [tab, setTab] = useState<TabId>("dashboard");
  const [refreshKey, setRefreshKey] = useState(0);
  const [pulse, setPulse] = useState<number | null>(null);
  const [lang, setLang] = useState<Lang>("ar");
  const [light, setLight] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [online, setOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [sessionInfo, setSessionInfo] = useState<{ actor?: string; role?: string }>({});

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const refreshPending = useCallback(async () => {
    const ops = await listOfflineOps();
    setPendingCount(ops.filter((o) => o.status === "PENDING").length);
  }, []);

  const handleSync = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await runOfflineSync();
      await refreshPending();
      if (res.applied > 0 || res.conflicts > 0) {
        toast.success(`المزامنة: ${res.applied} مطبّقة · ${res.duplicates} مكررة · ${res.conflicts} تعارضات`);
        refresh();
      } else {
        toast.info("لا توجد عمليات معلّقة للمزامنة");
      }
    } catch {
      toast.error("تعذر إتمام المزامنة — سيتم المحاولة عند استقرار الاتصال");
    } finally {
      setSyncing(false);
    }
  }, [syncing, refreshPending, refresh]);

  // تسجيل Service Worker ومراقبة حالة الاتصال
  useEffect(() => {
    if (typeof window === "undefined") return;
    const initTimer = setTimeout(() => {
      setOnline(navigator.onLine);
      void refreshPending();
    }, 0);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    const onOnline = () => {
      setOnline(true);
      void handleSync();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      clearTimeout(initTimer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [handleSync, refreshPending]);

  // مزامنة لغة وdir الوثيقة
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);

  // جلب معلومات الجلسة ونبض العمل
  useEffect(() => {
    fetch("/api/auth/session")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.authenticated) {
          setSessionInfo({ actor: d.actor ?? d.username ?? "owner", role: d.role ?? "OWNER" });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (tab !== "dashboard") return;
    fetch("/api/dashboard")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.pulse != null && setPulse(d.pulse))
      .catch(() => {});
  }, [tab, refreshKey]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  const labelFor = (item: (typeof TABS)[number]) =>
    item.id === "warehouses"
      ? lang === "ar"
        ? "المستودعات والجرد"
        : "Warehouses & FIFO"
      : t(lang, item.labelKey);

  const body = useMemo(() => {
    switch (tab) {
      case "dashboard": return <DashboardTab refreshKey={refreshKey} />;
      case "pos": return <PosTab refreshKey={refreshKey} onChanged={() => { refresh(); void refreshPending(); }} />;
      case "accounting": return <AccountingTab refreshKey={refreshKey} onChanged={refresh} />;
      case "statements": return <StatementsTab refreshKey={refreshKey} />;
      case "commercial": return <CommercialTab refreshKey={refreshKey} onChanged={refresh} />;
      case "invoices": return <InvoicesTab refreshKey={refreshKey} onChanged={refresh} />;
      case "inventory": return <InventoryTab refreshKey={refreshKey} onChanged={refresh} />;
      case "warehouses": return <InventoryErpTab refreshKey={refreshKey} onChanged={refresh} />;
      case "treasury": return <TreasuryTab refreshKey={refreshKey} onChanged={refresh} />;
      case "debts": return <DebtsTab refreshKey={refreshKey} onChanged={refresh} />;
      case "expenses": return <ExpensesTab refreshKey={refreshKey} onChanged={refresh} />;
      case "hrAssets": return <HrAssetsTab refreshKey={refreshKey} onChanged={refresh} />;
      case "zatca": return <ZatcaTab refreshKey={refreshKey} />;
      case "reports": return <ReportsTab refreshKey={refreshKey} />;
      case "admin": return <AdminTab refreshKey={refreshKey} onChanged={refresh} />;
      case "roadmap": return <RoadmapTab />;
      case "inspection": return <InspectionTab />;
    }
  }, [tab, refreshKey, refresh, refreshPending]);

  const mobileBottomTabs: TabId[] = ["dashboard", "pos", "statements", "invoices"];

  return (
    <div
      className={cn("sb-root flex min-h-screen", light && "sb-light")}
      dir={lang === "ar" ? "rtl" : "ltr"}
    >
      {/* قائمة سطح المكتب الجانبية الذكية */}
      <aside
        aria-label="التنقل الرئيسي"
        className={cn(
          "sb-no-print sticky top-0 hidden h-screen shrink-0 flex-col border-l border-white/10 bg-[#0B1026]/90 backdrop-blur-xl transition-all lg:flex",
          collapsed ? "w-[74px]" : "w-64"
        )}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-3 py-3.5">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B5CF6] to-[#22D3EE] shadow-lg shadow-violet-500/20">
              <Store className="h-5 w-5 text-white" />
            </div>
            {!collapsed && (
              <div className="leading-tight">
                <div className="text-base font-extrabold tracking-tight">
                  Super<span className="sb-violet-text">Biz</span>{" "}
                  <span className="text-[10px] font-bold text-cyan-300">ERP</span>
                </div>
                <div className="text-[10px] text-slate-400">{t(lang, "brandSub")}</div>
              </div>
            )}
          </div>
          <button
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? t(lang, "expandSidebar") : t(lang, "collapseSidebar")}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            {collapsed ? <PanelRightOpen className="h-4 w-4" /> : <PanelRightClose className="h-4 w-4" />}
          </button>
        </div>

        <nav className="sb-scroll flex-1 space-y-1 overflow-y-auto px-2 py-3">
          {TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                title={labelFor(item)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-semibold transition-colors",
                  active
                    ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/40"
                    : "text-slate-400 hover:bg-white/5 hover:text-slate-100"
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && <span className="truncate">{labelFor(item)}</span>}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-2.5 text-xs">
          {!collapsed && sessionInfo.actor && (
            <div className="mb-2 flex items-center justify-between rounded-lg bg-white/5 px-2.5 py-1.5">
              <span className="truncate font-bold">{sessionInfo.actor}</span>
              <span className="sb-chip border-violet-400/30 bg-violet-500/15 text-[10px] text-violet-200">
                {sessionInfo.role}
              </span>
            </div>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={logout}
            className="w-full justify-center gap-1.5 border-white/15 bg-white/5 hover:bg-rose-500/15"
          >
            <LogOut className="h-3.5 w-3.5" />
            {!collapsed && t(lang, "logout")}
          </Button>
        </div>
      </aside>

      {/* العمود الرئيسي */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* الترويسة العلوية */}
        <header className="sb-no-print sticky top-0 z-30 border-b border-white/10 bg-[#0B1026]/80 backdrop-blur-xl">
          <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-2 px-4 py-2.5">
            <div className="flex items-center gap-2 lg:hidden">
              <button
                onClick={() => setDrawerOpen(true)}
                aria-label={t(lang, "menu")}
                className="rounded-lg border border-white/15 bg-white/5 p-2"
              >
                <Menu className="h-4 w-4" />
              </button>
              <span className="text-sm font-extrabold">
                Super<span className="sb-violet-text">Biz</span> ERP
              </span>
            </div>

            <div className="hidden text-sm font-bold lg:block">
              {labelFor(TABS.find((x) => x.id === tab) ?? TABS[0])}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              {pulse !== null && (
                <span className="sb-chip hidden border-emerald-400/30 bg-emerald-400/10 text-emerald-300 md:inline-flex">
                  <HeartPulse className="h-3.5 w-3.5" />
                  <span className="sb-num">{pulse}</span>/100
                </span>
              )}

              <button
                onClick={handleSync}
                className={cn(
                  "sb-chip transition hover:opacity-90",
                  online
                    ? "border-cyan-400/30 bg-cyan-400/10 text-cyan-300"
                    : "border-amber-400/40 bg-amber-500/15 text-amber-300"
                )}
              >
                {online ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{online ? t(lang, "online") : t(lang, "offline")}</span>
                {pendingCount > 0 && (
                  <span className="sb-num inline-flex items-center gap-0.5 rounded-full bg-amber-500/30 px-1.5 text-[10px]">
                    <CloudUpload className="h-3 w-3" /> {pendingCount}
                  </span>
                )}
              </button>

              <Button
                size="sm"
                variant="outline"
                onClick={() => setLight((v) => !v)}
                aria-label={light ? t(lang, "darkMode") : t(lang, "lightMode")}
                className="h-8 border-white/15 bg-white/5 px-2.5"
              >
                {light ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={() => setLang((l) => (l === "ar" ? "en" : "ar"))}
                className="h-8 gap-1 border-white/15 bg-white/5 px-2.5 text-xs"
              >
                <Languages className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t(lang, "switchLang")}</span>
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={refresh}
                aria-label={t(lang, "refresh")}
                className="h-8 border-white/15 bg-white/5 px-2.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </header>

        {/* المحتوى */}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 pb-24 lg:pb-6">{body}</main>

        {/* تذييل سطح المكتب */}
        <footer className="sb-no-print mt-auto hidden border-t border-white/10 bg-[#0B1026]/70 backdrop-blur lg:block">
          <div className="mx-auto flex w-full max-w-7xl items-center justify-between px-4 py-3 text-xs text-slate-500">
            <div className="flex items-center gap-1.5">
              <Store className="h-3.5 w-3.5 sb-violet-text" />
              SuperBiz Universal ERP © 2026 CTO-DRS — Double-Entry · IFRS/SOCPA · ZATCA Phase 1 & 2 · PWA
            </div>
            <span>Integer Qirsh Money · Multi-Company · Offline-First Sync</span>
          </div>
        </footer>
      </div>

      {/* شريط التنقل السفلي للجوال */}
      <nav
        aria-label="تنقل الجوال السفلي"
        className="sb-no-print fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-white/15 bg-[#0B1026]/95 px-1 py-1.5 backdrop-blur-xl lg:hidden"
      >
        {mobileBottomTabs.map((id) => {
          const item = TABS.find((x) => x.id === id)!;
          const Icon = item.icon;
          const active = tab === id;
          return (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={cn(
                "flex flex-col items-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold",
                active ? "text-violet-300" : "text-slate-400"
              )}
            >
              <Icon className="h-4 w-4" />
              <span className="truncate">{labelFor(item)}</span>
            </button>
          );
        })}
        <button
          onClick={() => setDrawerOpen(true)}
          className="flex flex-col items-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold text-cyan-300"
        >
          <Menu className="h-4 w-4" />
          <span>{t(lang, "more")}</span>
        </button>
      </nav>

      {/* قائمة الجوال المنزلقة لكل وحدات ERP */}
      {drawerOpen && (
        <div className="sb-no-print fixed inset-0 z-50 flex bg-black/60 backdrop-blur-sm lg:hidden">
          <div className="sb-scroll flex h-full w-72 flex-col bg-[#0B1026] p-4 shadow-2xl overflow-y-auto">
            <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-3">
              <span className="font-extrabold">SuperBiz Universal ERP</span>
              <button onClick={() => setDrawerOpen(false)} className="rounded-lg p-1 text-slate-400">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-1">
              {TABS.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setTab(item.id);
                      setDrawerOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold",
                      active ? "bg-violet-500/20 text-violet-200" : "text-slate-300 hover:bg-white/5"
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    {labelFor(item)}
                  </button>
                );
              })}
            </div>
            <Button size="sm" variant="outline" onClick={logout} className="mt-4 w-full border-white/15 bg-white/5">
              <LogOut className="ml-1.5 h-4 w-4" /> {t(lang, "logout")}
            </Button>
          </div>
          <div className="flex-1" onClick={() => setDrawerOpen(false)} />
        </div>
      )}

      <Toaster position="bottom-center" richColors theme={light ? "light" : "dark"} />
    </div>
  );
}
