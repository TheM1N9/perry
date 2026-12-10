import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const alt = "Perry, the AI assistant that lives on your computer. Message it from anywhere; it does the work on your machine.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// ImageResponse can't read woff2, so the card has its own copies of Inter Tight, and its own pictures.
const dir = join(process.cwd(), "app/og");
const [semibold, regular, logo, wash] = await Promise.all([
  readFile(join(dir, "inter-tight-600.woff")),
  readFile(join(dir, "inter-tight-400.woff")),
  readFile(join(dir, "logo.png")),
  readFile(join(dir, "wash.jpg")),
]);
const dataUrl = (bytes: Buffer, type: string) => `data:${type};base64,${bytes.toString("base64")}`;

/** The share card: the app icon and Perry's name on the site's sunlit page, with the one line that says what he is. */
export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", fontFamily: "Inter Tight", color: "#1b1a17", background: "#f6f3ec" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={dataUrl(wash, "image/jpeg")} width={1200} height={630} style={{ position: "absolute", inset: 0, objectFit: "cover" }} alt="" />
        <div style={{ position: "absolute", inset: 0, display: "flex", background: "linear-gradient(90deg, rgba(246,243,236,0.92) 0%, rgba(246,243,236,0.7) 48%, rgba(246,243,236,0) 78%)" }} />
        <div style={{ position: "relative", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "64px 76px 66px", width: 760 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 38, fontWeight: 600, letterSpacing: "-0.03em" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={dataUrl(logo, "image/png")} width={64} height={64} style={{ borderRadius: 15 }} alt="" />
            Perry
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
            <div style={{ display: "flex", fontSize: 60, fontWeight: 600, lineHeight: 1.04, letterSpacing: "-0.035em" }}>The AI assistant that lives on your computer.</div>
            <div style={{ display: "flex", fontSize: 25, lineHeight: 1.35, color: "#4a4740" }}>Message it from WhatsApp, Telegram, your phone or the web. It does the work on your machine and asks before anything leaves.</div>
          </div>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 19, color: "#4a4740" }}>
            {["Free & open source", "Mac · Windows · Linux", "Runs on your AI plan"].map((t) => (
              <div key={t} style={{ display: "flex", alignItems: "center", flexShrink: 0, whiteSpace: "nowrap", height: 44, padding: "0 18px", borderRadius: 999, background: "rgba(255,255,255,0.75)", border: "1px solid rgba(27,26,23,0.1)" }}>{t}</div>
            ))}
          </div>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={dataUrl(logo, "image/png")} width={340} height={340} style={{ position: "absolute", right: 70, top: 145, borderRadius: 78, boxShadow: "0 40px 80px rgba(70,50,15,0.35)" }} alt="" />
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Inter Tight", data: semibold, weight: 600, style: "normal" },
        { name: "Inter Tight", data: regular, weight: 400, style: "normal" },
      ],
    },
  );
}
