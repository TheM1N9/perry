/**
 * Perry's versions and where each kind is published, shared by the desktop app (its own updates, and the Perry it
 * carries), the perry command (`perry update`) and the dashboard (Settings → General → Updates).
 *
 *   stable    1.2.0, from a v1.2.0 tag: GitHub's latest release, releases/latest/download/<file>
 *   nightly   1.2.0-nightly.41, each build of main: the "nightly" pre-release, releases/download/nightly/<file>
 *
 * A build of a pull request, or one made by hand, is 1.2.0-g<commit> and follows nightly. Each release holds
 * release.json ({ version, commit, channel }), the app's update files (latest.yml, latest-mac.yml, latest-linux.yml),
 * and the perry command's archives with SHA256SUMS.
 */

export const RELEASES = "https://github.com/TheM1N9/perry/releases";
export const CHANNELS = ["nightly", "stable"];

/** major.minor.patch, then the pre-release's dot-separated words; null for anything else. */
function parse(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version ?? "").trim());
  const pre = match?.[4] ? match[4].split(".") : [];
  // Numbers without leading zeros, and no empty words, as semantic versioning (and electron-builder) has them.
  if (!match || pre.some((word) => !word || /^0\d+$/.test(word)) || match.slice(1, 4).some((part) => /^0\d/.test(part))) return null;
  return { core: match.slice(1, 4).map(Number), pre };
}

/**
 * Semantic versioning's order: 1 when `a` is newer than `b`, -1 when older, 0 when the same, null when either is not
 * a version (one can't be said to be newer).
 */
export function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] > y.core[i] ? 1 : -1;
  // A pre-release comes before its release.
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (i >= x.pre.length) return -1;
    if (i >= y.pre.length) return 1;
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === q) continue;
    const [pn, qn] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    // Numbers by value, and before words.
    if (pn && qn) return Number(p) > Number(q) ? 1 : -1;
    if (pn !== qn) return pn ? -1 : 1;
    return p > q ? 1 : -1;
  }
  return 0;
}

/** Which kind of release a version is: stable without a pre-release, nightly otherwise. */
export const channelOf = (version) => parse(version)?.pre.length === 0 ? "stable" : "nightly";

/** The channel a Perry follows: PERRY_CHANNEL when it names one, else his version's. */
export const channelFor = (version, wanted) => CHANNELS.includes(wanted) ? wanted : channelOf(version);

/** Where a channel's files are downloaded from: `releases` is PERRY_RELEASES's, GitHub's by default. */
export function channelBase(channel, releases = RELEASES) {
  const base = String(releases || RELEASES).replace(/\/+$/, "");
  return channel === "stable" ? `${base}/latest/download` : `${base}/download/nightly`;
}

/** This computer's perry command archive in a release, as scripts/pack-cli.ts names it; null where none is built. */
export function archiveName(platform = process.platform, arch = process.arch) {
  const target = `${platform}-${arch}`;
  if (!["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"].includes(target)) return null;
  return platform === "win32" ? `perry-${target}.zip` : `perry-${target}.tar.gz`;
}
