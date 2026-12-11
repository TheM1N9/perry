import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Fraunces, Inter } from "next/font/google";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Motion } from "@/components/fx/Motion";
import { REPO, SITE } from "@/lib/site";
import "./globals.css";

/** Headlines: Fraunces, calm and editorial. */
const fraunces = Fraunces({ subsets: ["latin"], style: ["normal", "italic"], axes: ["SOFT", "WONK", "opsz"], variable: "--font-fraunces", display: "swap" });

/** The wordmark: Bricolage Grotesque, heavy and a little narrow. */
const bricolage = Bricolage_Grotesque({ subsets: ["latin"], axes: ["opsz", "wdth"], variable: "--font-bricolage", display: "swap" });

/** Everything else. */
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

const jetbrains = localFont({
  src: "./fonts/jetbrains-mono-latin-wght-normal.woff2",
  weight: "100 800",
  variable: "--font-jetbrains",
  display: "swap",
});

const TITLE = "Perry: the AI assistant that lives on your computer";
/** The full description: search results and anything that shows a long summary. */
const DESCRIPTION =
  "Perry is a free, open-source personal AI assistant that runs on your own Mac, Windows or Linux computer. " +
  "Message it from WhatsApp, Telegram, the phone app or the web, and it does the work on your machine: with your files, " +
  "your apps and accounts, and a browser signed in as you. Pair several computers and a chat moves to the one that has " +
  "what the job needs. A desktop Pet listens when you hold a key, looks at your screen when you're stuck, and offers to " +
  "take meeting notes, transcribed on your computer. Brain keeps what you tell it as pages you can open and edit. The Board " +
  "shows the work Perry starts on its own from your email and calendar, and nothing is sent, published, deleted or paid for " +
  "without your yes. It runs on the AI plan you already have: Claude Code, Codex, Cursor, Gemini CLI and 11 more.";
/** The short one, for share cards. */
const SHORT =
  "A personal AI assistant that runs on your own computer. Message it from anywhere; it works with your files, apps and browser, " +
  "takes your meeting notes, remembers you, and asks before anything leaves. Free and open source.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: "Perry",
  keywords: [
    "Perry", "personal AI assistant", "AI assistant on your computer", "local AI assistant", "open source AI assistant",
    "WhatsApp AI assistant", "Telegram AI assistant", "AI meeting notes", "local transcription", "AI agent",
    "Claude Code", "Codex", "desktop pet", "AI memory", "self-hosted assistant", "macOS", "Windows", "Linux",
  ],
  authors: [{ name: "Perry contributors", url: REPO }],
  category: "productivity",
  alternates: { canonical: "/" },
  openGraph: {
    title: TITLE,
    description: SHORT,
    siteName: "Perry",
    type: "website",
    url: "/",
    locale: "en_US",
  },
  twitter: { card: "summary_large_image", title: TITLE, description: SHORT },
  robots: { index: true, follow: true },
};

/** The same, for search engines that read structured data. */
const STRUCTURED = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Perry",
  description: DESCRIPTION,
  applicationCategory: "ProductivityApplication",
  operatingSystem: "macOS, Windows, Linux",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  license: "https://opensource.org/licenses/MIT",
  url: SITE,
  codeRepository: REPO,
};

export const viewport: Viewport = {
  themeColor: "#f6f3ec",
  colorScheme: "light",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" style={{ overflowX: "clip" }} className={`${fraunces.variable} ${bricolage.variable} ${inter.variable} ${jetbrains.variable}`}>
      <body className="grain min-h-dvh overflow-x-clip bg-paper text-ink">
        <a
          href="#main"
          className="fixed left-3 -top-16 z-50 rounded-lg bg-ink px-3 py-2 font-medium text-paper focus:top-3"
        >
          Skip to content
        </a>
        <Motion>{children}</Motion>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(STRUCTURED).replace(/</g, "\\u003c") }} />
        {/* Vercel Web Analytics and Speed Insights: cookieless, sent to this site's own /_vercel paths, and nothing is sent in development. */}
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
