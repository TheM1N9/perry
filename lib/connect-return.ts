/**
 * Where a connector's sign-in (Composio) sends the owner back to.
 *
 * In a browser, to the Connectors screen itself. From the desktop app the sign-in happens in the system browser
 * (Google and others refuse an app's own window), so Composio sends that browser to /connected, which opens the
 * app again with a perry:// link (pet/desktop/links.js, which checks the same shapes and builds the route itself).
 */

export const CONNECTORS_PATH = "/apps/connectors";
/** Toolkit slugs and Composio account ids, as pet/desktop/links.js accepts them. */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/;

export type ConnectReturn = { slug: string; status: string | null; accountId: string | null; desktop: boolean };

/** The address Composio sends the owner back to, on this Perry: the Connectors screen, or /connected for the desktop app. */
export function connectCallback(origin: string, pathname: string, slug: string, accountId: string | undefined, desktop: boolean): string {
  const query = new URLSearchParams({ connected: slug });
  if (accountId) query.set("account", accountId);
  if (desktop) query.set("return", "desktop");
  return `${origin}${desktop ? "/connected" : pathname}?${query}`;
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** What /connected was sent back with (Composio adds `status`), or null when it isn't a toolkit's return. */
export function readReturn(query: Record<string, string | string[] | undefined>): ConnectReturn | null {
  const slug = (first(query.connected) ?? "").toLowerCase();
  if (!SLUG.test(slug)) return null;
  const account = first(query.account);
  const status = first(query.status);
  return {
    slug,
    // Anything but success is a sign-in that didn't finish.
    status: status === undefined ? null : status.toLowerCase() === "success" ? "success" : "failed",
    accountId: account && ACCOUNT.test(account) ? account : null,
    desktop: first(query.return) === "desktop",
  };
}

/** The Connectors screen, with what the sign-in came to, for it to say. */
export function connectorsPath({ slug, status, accountId }: ConnectReturn): string {
  const query = new URLSearchParams({ connected: slug });
  if (status) query.set("status", status);
  if (accountId) query.set("account", accountId);
  return `${CONNECTORS_PATH}?${query}`;
}

/** The link that opens the desktop app on the Connectors screen. */
export function desktopLink({ slug, status, accountId }: ConnectReturn): string {
  const query = new URLSearchParams({ slug });
  if (status) query.set("status", status);
  if (accountId) query.set("account", accountId);
  return `perry://connected?${query}`;
}
