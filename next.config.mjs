// @ts-check
// JavaScript, not TypeScript: `next start` compiles a next.config.ts with SWC, which keeps SWC's native
// library (over 20 MB) resident in the server for as long as it runs (issue #401).
import { randomUUID } from "node:crypto";
import { PHASE_PRODUCTION_BUILD } from "next/constants.js";

/** @type {import("next").NextConfig} */
const config = {
  // Next.js 16 blocks dev resources, hot reload among them, for any origin
  // other than localhost unless it is listed here. The dashboard is also opened
  // at 127.0.0.1, and from other devices over Tailscale by its 100.x address or
  // its ts.net name.
  allowedDevOrigins: ["127.0.0.1", "100.*.*.*", "**.ts.net"],
  // WhatsApp's client (server/whatsapp.ts) and the canvas visuals are drawn on for the phone (server/visual.ts, native
  // code) are loaded by Node as they ship, not bundled.
  serverExternalPackages: ["baileys", "qrcode", "@napi-rs/canvas"],
  poweredByHeader: false,
  // The React Compiler runs only on files that opt in with "use memo" (components/dashboard/chat/ so far), not on the
  // whole app: its closures are measured there first (artifacts/render-census) because a compiled long-lived
  // component can keep old renders alive.
  reactCompiler: { compilationMode: "annotation" },
  // Pages' modules load when a page is first opened, not all of them as the server starts (issue #401): one
  // person's dashboard opens a few of its pages, and the server keeps running for days.
  experimental: {
    preloadEntriesOnStart: false,
    // Local HTTP has six connections per origin. Merge small scripts so opening a chat
    // doesn't take five rounds of requests before its transcript can start loading.
    turbopackChunking: { minChunkSize: 180_000, maxChunkCountPerGroup: 10, maxMergeChunkSize: 350_000 },
    // The nonce makes every route dynamic. Reuse recently visited page shells for a minute (like the
    // client's idle queries). The screens still subscribe to live data and recheck it on every visit.
    staleTimes: { dynamic: 60 },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Over plain HTTP a browser looks up the site of every link on a page, before any is clicked.
          { key: "X-DNS-Prefetch-Control", value: "off" },
        ],
      },
      {
        // A stored file's signed URL (issue #405) must not leak through Referer. Later rules win for the same header.
        source: "/api/backend/storage/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        // Media/PDF API responses must remain embeddable by Perry's own file viewer.
        source: "/((?!api/).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
        ],
      },
    ];
  },
  // Pages that moved when the dashboard was rebuilt, and again when Settings
  // took sections; old links and bookmarks still land. A query goes along, so
  // /activity?session=…, /skills?skill=… and Composio's way back to
  // /connectors?connected=… keep working. Settings' old ?tab= links are
  // proxy.ts's to send on, without the ?tab=.
  async redirects() {
    return [
      { source: "/tasks", destination: "/board?channel=tasks", permanent: false },
      { source: "/about", destination: "/brain?open=about", permanent: false },
      // Memory and Notes became Brain (issue #210): a page, a search, and the old About you all land there.
      { source: "/memory", destination: "/brain", permanent: false },
      { source: "/notes", destination: "/brain", permanent: false },
      { source: "/notes/:id", destination: "/brain/:id", permanent: false },
      { source: "/profile", destination: "/settings/general", permanent: false },
      { source: "/keys", destination: "/settings/logins", permanent: false },
      { source: "/setup", destination: "/settings/telegram", permanent: false },
      { source: "/apps", destination: "/apps/connectors", permanent: false },
      { source: "/connectors", destination: "/apps/connectors", permanent: false },
      { source: "/skills", destination: "/apps/skills", permanent: false },
      { source: "/computer", destination: "/settings/devices", permanent: false },
      // Usage joined Engines, and Computers joined Devices: their old addresses (the pet's, notifications', bookmarks') land there.
      { source: "/settings/usage", destination: "/settings/engines?find=Engines", permanent: false },
      { source: "/settings/computers", destination: "/settings/devices", permanent: false },
      { source: "/activity", destination: "/settings/activity", permanent: false },
      // People has one home, in Settings; the directory's old addresses (bookmarks, the year page's past links) land there.
      { source: "/people", destination: "/settings/people", permanent: false },
      { source: "/people/:id", destination: "/settings/people/:id", permanent: false },
      // Approval rules joined Approvals.
      { source: "/settings/approval-rules", destination: "/settings/access?find=Always%20allowed", permanent: false },
    ];
  },
};

/**
 * @param {string} phase
 * @returns {import("next").NextConfig}
 */
export default function nextConfig(phase) {
  // One identity compiled into both sides of this build. At next start the
  // compiled modules keep their inlined value; this config must not invent a
  // runtime version or inspect a replacement build sitting on disk.
  // Compiler workers reload config and inherit this build's environment.
  const uiBuildId = phase === PHASE_PRODUCTION_BUILD
    ? (process.env.PERRY_UI_BUILD_ID ??= randomUUID())
    : "";
  return {
    ...config,
    // Perry prebuilt (scripts/build-artifact.ts): a server.js that runs with only the files it needs beside it, and
    // nothing to install. Folders the dashboard never loads stay out of the trace however its code reads files.
    ...(process.env.PERRY_STANDALONE === "1" ? {
      output: "standalone",
      outputFileTracingExcludes: {
        "/*": ["pet/**", "site/**", "mobile/**", "docs/**", "film/**", "evals/**", "artifacts/**", "licenses/**", "dist/**", ".git/**", "node_modules/typescript/**", "node_modules/electron/**"],
      },
    } : {}),
    env: { PERRY_UI_BUILD_ID: uiBuildId },
    // Reuse the identity as Next's native build ID. When a deploymentId is
    // supplied Next uses a constant BUILD_ID instead; our compiled token still
    // distinguishes separate builds without enabling automatic navigation.
    generateBuildId: () => uiBuildId || null,
  };
}
