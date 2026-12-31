import type { Metadata, Viewport } from "next";
import { Anton, Manrope } from "next/font/google";
import "./globals.css";
import SiteTopBar from "@/components/SiteTopBar";
import SiteFooter from "@/components/SiteFooter";

const anton = Anton({ subsets: ["latin"], weight: "400", variable: "--font-anton", display: "swap" });
const manrope = Manrope({ subsets: ["latin"], variable: "--font-manrope", display: "swap" });

export const metadata: Metadata = {
  title: "NIVARA – Care. Anytime.",
  description: "Nixi, the AI receptionist for Indian clinics and service businesses. Answers calls and books appointments 24/7 in Hindi, English and Hinglish.",
};

export const viewport: Viewport = { themeColor: "#f8f7f2" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${anton.variable} ${manrope.variable} bg-cream`}>
      <body className="font-sans antialiased">
        <SiteTopBar />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
