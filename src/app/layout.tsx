import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Mueblebot", template: "%s · Mueblebot" },
  description: "Atención y ventas por WhatsApp para tiendas de muebles",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#fbfbfa", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
