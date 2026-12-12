export const REPO = "https://github.com/TheM1N9/perry";
export const INSTALL_GUIDE = `${REPO}/blob/main/INSTALL.md`;
/** Where the desktop app's installers are explained and linked. */
export const DESKTOP_INSTALL = `${REPO}/blob/main/docs/desktop-install.md`;
/** Where the site is served: Vercel's production domain when deployed there. */
export const SITE = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : "http://localhost:3000";


/**
 * The desktop app's installers, straight from the nightly release (its file names stay the same from build to
 * build). Each one carries Perry, so opening it sets him up with no terminal. Unsigned for now: DESKTOP_INSTALL
 * says how to open one the first time.
 */
const NIGHTLY = `${REPO}/releases/download/nightly`;
export const DOWNLOADS = {
  mac: { label: "Mac", file: "Perry-mac-arm64.dmg", note: "Apple Silicon · macOS 13+", url: `${NIGHTLY}/Perry-mac-arm64.dmg` },
  windows: { label: "Windows", file: "Perry-win-x64.exe", note: "Windows · x64", url: `${NIGHTLY}/Perry-win-x64.exe` },
  linux: { label: "Linux", file: "Perry-linux-x86_64.AppImage", note: "AppImage, any distribution · x64", url: `${NIGHTLY}/Perry-linux-x86_64.AppImage` },
  deb: { label: "Debian & Ubuntu", file: "Perry-linux-amd64.deb", note: ".deb · x64", url: `${NIGHTLY}/Perry-linux-amd64.deb` },
} as const;
export type DownloadKey = keyof typeof DOWNLOADS;
export const RELEASES = `${REPO}/releases/tag/nightly`;

/** The mascot's credit, for the footer. The same words as pet/credits.js and mobile/src/credits.ts: change them together. */
export const MASCOT_CREDIT = "Perry the Platypus © Disney. Used with permission.";
