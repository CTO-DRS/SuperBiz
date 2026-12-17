import type { Metadata, Viewport } from "next";
import { Cairo } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";

const cairo = Cairo({
  variable: "--font-cairo",
  subsets: ["arabic", "latin"],
});

export const metadata: Metadata = {
  title: "SuperBiz Universal ERP — منظومة المحاسبة وإدارة الأعمال",
  description:
    "منظومة SuperBiz Universal ERP: محاسبة القيد المزدوج والقوائم المالية السبع، نقطة البيع والورديات، المخزون متعدد المستودعات (FIFO/المتوسط المرجح)، الخزينة والبنوك، الرواتب والأصول، الفوترة الإلكترونية ZATCA، وتعدد الشركات والصلاحيات.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "SuperBiz ERP",
  },
  keywords: ["SuperBiz", "ERP", "محاسبة", "نقطة البيع", "ZATCA", "مخزون", "قوائم مالية"],
  openGraph: {
    title: "SuperBiz Universal ERP",
    description: "منظومة المحاسبة وتخطيط موارد المنشآت الشاملة — تعمل عبر جميع المنصات",
    type: "website",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0B1026" },
    { media: "(prefers-color-scheme: light)", color: "#F4F7FB" },
  ],
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <body className={`${cairo.variable} font-[family-name:var(--font-cairo)] antialiased`}>
        {children}
        <Toaster />
      </body>
    </html>
  );
}
