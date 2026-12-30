import type { Metadata } from "next";
import "./globals.css";
import { Inter, JetBrains_Mono, Outfit } from "next/font/google";
import { cn } from "@/lib/utils";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/sonner";

const inter = Inter({subsets:['latin'],variable:'--font-sans'});
// Headings and the logotype.
const outfit = Outfit({ subsets: ["latin"], weight: ["600", "700"], variable: "--font-heading" });
// All code (chat code blocks, <pre>/<code>, font-mono): loaded only on pages that show some.
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", preload: false });

export const metadata: Metadata = {
  // The pages below give their own title, shown before the app name.
  title: { template: "%s · Bebert AI", default: "Bebert AI" },
  description: "Assistant de recherche pour archives personnelles",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // next-themes sets the theme class on <html> before hydration.
    <html lang="fr" className={cn("font-sans", inter.variable, outfit.variable, jetbrainsMono.variable)} suppressHydrationWarning>
      <body>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {children}
          <Toaster richColors position="bottom-right" />
        </ThemeProvider>
      </body>
    </html>
  );
}
