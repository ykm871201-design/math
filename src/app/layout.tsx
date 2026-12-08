import type { Metadata, Viewport } from "next";
import "@fontsource/jua/index.css";
import "@fontsource/gowun-dodum/index.css";
import "./globals.css";
import { AppEffects, MotionPrefs } from "@/components/ui/AppEffects";

export const metadata: Metadata = {
  title: "눈보라 산장의 물약 대작전",
  description: "들이가 같은 카드, 모아! 모아! — 3학년 2학기 5단원 들이와 무게 수학 놀이",
  applicationName: "눈보라 산장의 물약 대작전",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#233d5b",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full">
        <MotionPrefs>{children}</MotionPrefs>
        <AppEffects />
      </body>
    </html>
  );
}
