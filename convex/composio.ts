"use node";

import type { AuthConfigRetrieveResponse, Composio } from "@composio/core";
import { v } from "convex/values";
import { connectorScope, markTarget } from "./lib/approvalLearning";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { vSource } from "./schema";
import type { ToolCtx } from "./lib/agent";
import { z } from "zod";
import { hide } from "./vault";
import { expiredConnection, reconnectMessage } from "./lib/connection-health";
import { connectedDiagnostic, type ConnectedDiagnostic } from "./lib/connected-error";
import { DEADLINE_MS, InternetError, publicUrl, type ConnectedRead, type InternetFailure, type InternetRequest, type Platform } from "./lib/internet";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { PATHS } from "../runner/home";
import type { Id } from "./_generated/dataModel";
import { encryptCredential, decryptCredential } from "./lib/credential-encryption";
import { AHEAD_MS, checked, eventItems, failed, fresh, mailEnvelopes, mailItems, sentStyle, MAX_ITEMS, MAX_PAGES, nextPage, sinceOf, type Collected, type Item } from "./lib/mailwatch";

/**
 * Assistant's hands on your accounts, through Composio.
 *
 * The important property: Assistant does not ship a Gmail tool, a Calendar tool
 * and a Notion tool. It ships three tools that ask Composio what you have
 * connected and use whatever that turns out to be. Connect Google Calendar in
 * the dashboard and the next turn can already create events, with no redeploy
 * and no code change here. Disconnect it and the ability disappears the same
 * way.
 *
 * That is Composio's Tool Router: a session exposes search and execute over
 * your connected accounts, instead of stuffing a thousand tool schemas into
 * the model's context.
 *
 * Assistant never sees a token. OAuth lives with Composio, and this deployment
 * holds one API key that can act only on the accounts you linked.
 */

/**
 * One owner per install, so the Composio user id is a constant. This is the
 * same reasoning as the rest of Assistant: the isolation boundary is the
 * deployment, not a row.
 */
const USER_ID = "owner";

/**
 * Composio's SDK, loaded the first time it is used rather than as the server starts (issue #401): it is
 * over 10 MB of the server's heap, and an install with no Composio key never needs it.
 */
const sdk = () => import("@composio/core");
type AccountClient = Composio & {
  dispatch(slug: string, account: string, args: Record<string, unknown>): Promise<{ successful: boolean; error?: unknown; data: unknown }>;
};
let InternetClient: (new (apiKey: string) => AccountClient) | undefined;

async function client(apiKey: string | null): Promise<AccountClient> {
  if (!apiKey) {
    throw new Error(
      "COMPOSIO_API_KEY is not set, so no accounts are connected. Get a key " +
        "at composio.dev, then save it under Settings → Connected apps.",
    );
  }
  const { Composio } = await sdk();
  const Client = InternetClient ??= class extends Composio {
    constructor(key: string) {
      super({ apiKey: key, allowTracking: false, disableVersionCheck: true });
      this.client.maxRetries = 0;
      this.client.timeout = DEADLINE_MS;
      this.client.logLevel = "off";
    }

    // Metadata and account checks for a fixed operation happen *before* its
    // final transactional claim. Do not fetch metadata or retry after it.
    async dispatch(slug: string, account: string, args: Record<string, unknown>) {
      return this.client.tools.execute(slug, {
        user_id: USER_ID, connected_account_id: account, arguments: args, version: "latest",
      }, { maxRetries: 0 });
    }
  };
  return new Client(apiKey);
}

async function session(apiKey: string | null, toolkits?: string[]) {
  return await (await client(apiKey)).sessions.create(USER_ID, {
    manageConnections: true,
    ...(toolkits && toolkits.length > 0 ? { toolkits } : {}),
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type Connector = {
  slug: string;
  name: string;
  connected: boolean;
  status?: string;
  needsAuth: boolean;
};

/**
 * What the owner has actually connected.
 *
 * Returns only live connections, because the full Composio catalogue is over a
 * thousand toolkits and the agent asking "what can I reach" wants the short
 * list, not the catalogue. Composio filters server-side and pages the result,
 * so every page is read: a connection can sit anywhere in the catalogue order.
 */
export const connectors = internalAction({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    configured: boolean;
    connectors: Connector[];
    error?: string;
  }> => {
    const apiKey: string | null = await ctx.runQuery(internal.secrets.get, {
      name: "COMPOSIO_API_KEY",
    });
    if (!apiKey) {
      return {
        configured: false,
        connectors: [],
        error: "No Composio key yet. Add one in Settings → Connected apps.",
      };
    }

    try {
      const s = await session(apiKey);
      const connectors: Connector[] = [];
      let cursor: string | undefined;
      do {
        const page = await s.toolkits({ isConnected: true, cursor });
        for (const t of page.items) {
          if (!t.connection?.isActive && !t.isNoAuth) continue;
          connectors.push({
            slug: t.slug,
            name: t.name,
            connected: true,
            status: t.connection?.connectedAccount?.status,
            needsAuth: !t.isNoAuth,
          });
        }
        cursor = page.cursor;
      } while (cursor);

      return { configured: true, connectors };
    } catch (error) {
      return { configured: true, connectors: [], error: message(error) };
    }
  },
});

export type CatalogApp = { slug: string; name: string; logo?: string; description?: string; category?: string };

/**
 * Composio's catalogue changes rarely and is read whole, which takes seconds, so the last one read is kept, here and on
 * disk (a restart starts with it). Past its time it is still what is shown, while a new one is read for the next ask.
 */
let catalogCache: { at: number; apps: CatalogApp[] } | null = null;
let catalogReading: Promise<CatalogApp[]> | null = null;
const CATALOG_TTL_MS = 6 * 60 * 60_000;

/** A description's first sentence, short enough for one line under the name. */
function blurb(description?: string): string | undefined {
  const first = description?.split(/(?<=[.!?])\s/)[0]?.trim();
  return first ? (first.length > 90 ? `${first.slice(0, 87).trimEnd()}…` : first) : undefined;
}

/** The catalogue kept from before, if there is one. */
async function keptCatalog(): Promise<typeof catalogCache> {
  if (catalogCache) return catalogCache;
  try {
    const read = JSON.parse(await readFile(/*turbopackIgnore: true*/ PATHS.connectorCatalog, "utf8")) as { at?: unknown; apps?: unknown };
    if (typeof read.at === "number" && Array.isArray(read.apps) && read.apps.length) catalogCache ??= { at: read.at, apps: read.apps as CatalogApp[] };
  } catch { /* none kept yet, or unreadable: it is read from Composio */ }
  return catalogCache;
}

async function catalogOf(apiKey: string): Promise<CatalogApp[]> {
  const kept = await keptCatalog();
  if (kept && Date.now() - kept.at < CATALOG_TTL_MS) return kept.apps;
  // One read however many ask.
  const reading = catalogReading ??= readCatalog(apiKey).finally(() => { catalogReading = null; });
  if (!kept) return await reading;
  void reading.catch(() => {}); // the kept one stands; the next ask tries again
  return kept.apps;
}

async function readCatalog(apiKey: string): Promise<CatalogApp[]> {
  const toolkits = await (await client(apiKey)).toolkits.get({ limit: 5000 } as never) as unknown as Array<{
    slug: string; name: string; meta?: { logo?: string; description?: string; categories?: Array<{ name?: string }> };
  }>;
  const apps = toolkits.map((toolkit) => ({
    slug: toolkit.slug,
    name: toolkit.name,
    logo: toolkit.meta?.logo,
    description: blurb(toolkit.meta?.description),
    category: toolkit.meta?.categories?.[0]?.name,
  }));
  catalogCache = { at: Date.now(), apps };
  await writeFile(/*turbopackIgnore: true*/ PATHS.connectorCatalog, JSON.stringify(catalogCache)).catch(() => {}); // only a restart misses it
  return apps;
}

/** Every app Composio can connect, with its logo and a line about it: the catalogue in Apps & skills → Connectors. */
export const catalog = internalAction({
  args: {},
  handler: async (ctx): Promise<{ apps: CatalogApp[]; error?: string }> => {
    const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
    if (!apiKey) return { apps: [], error: "No Composio key yet. Add one in Settings → Connected apps." };
    try {
      return { apps: await catalogOf(apiKey) };
    } catch (error) {
      return { apps: [], error: message(error) };
    }
  },
});

/**
 * A read-only "who am I" per service: Composio keeps no account name, so the
 * service is asked, with the answer cached for a day. Services not listed show when they
 * were connected instead.
 */
const WHO_AM_I: Record<string, [action: string, args: Record<string, unknown>]> = {
  gmail: ["GMAIL_GET_PROFILE", { user_id: "me" }],
  googlecalendar: ["GOOGLECALENDAR_GET_CALENDAR_PROFILE", {}],
  googledrive: ["GOOGLEDRIVE_GET_ABOUT", {}],
  outlook: ["OUTLOOK_GET_PROFILE", {}],
  github: ["GITHUB_GET_THE_AUTHENTICATED_USER", {}],
  slack: ["SLACK_TEST_AUTH", {}],
  notion: ["NOTION_GET_ABOUT_ME", {}],
  linear: ["LINEAR_GET_CURRENT_USER", {}],
  twitter: ["TWITTER_USER_LOOKUP_ME", {}],
  youtube: ["YOUTUBE_LIST_CHANNELS", { part: "snippet", mine: true }],
};
/** The fields that name an account, best first: an address, then a handle, then a display name. */
const IDENTITY_FIELDS = ["emailAddress", "email", "mail", "userPrincipalName", "login", "username", "screen_name", "handle", "user", "name", "title", "summary"];

export type AccountProfile = { email?: string; username?: string; displayName?: string; workspace?: string };

/** Only public identity fields from the read-only profile reply, never auth data. */
function profileOf(data: unknown, toolkit: string): AccountProfile {
  const fields: Record<string, string> = {};
  const queue: Array<[unknown, number]> = [[data, 0]];
  for (let index = 0; index < queue.length && index < 100; index++) {
    const [value, depth] = queue[index];
    if (!value || typeof value !== "object" || depth > 5) continue;
    for (const [key, inner] of Object.entries(value).slice(0, 100)) {
      if (typeof inner === "string" && inner.trim() && !(key in fields)) fields[key] = inner.trim();
      else if (inner && typeof inner === "object" && queue.length < 100) queue.push([inner, depth + 1]);
    }
  }
  const first = (...keys: string[]) => keys.map((key) => fields[key]).find(Boolean);
  const profile = {
    email: first("emailAddress", "email", "mail", "userPrincipalName"),
    username: first("login", "username", "screen_name", "handle", "user"),
    displayName: first("display_name", "displayName", "real_name", "name", "title"),
    workspace: first("workspace_name", "team_name", "team"),
  };
  // Notion's root name belongs to the integration bot; the person is its owner.
  if (toolkit === "notion") {
    const reply = data as { bot?: { owner?: { user?: { name?: string } } } } | null;
    const name = reply?.bot?.owner?.user?.name;
    profile.displayName = typeof name === "string" && name.trim() ? name.trim() : undefined;
  }
  return Object.fromEntries(Object.entries(profile).filter(([, value]) => value !== undefined));
}

/** The best identity in a "who am I" reply, however deep the service put it. */
export function identityOf(data: unknown): string | undefined {
  const found: Record<string, string> = {};
  const queue: Array<[unknown, number]> = [[data, 0]];
  while (queue.length) {
    const [value, depth] = queue.shift()!;
    if (!value || typeof value !== "object" || depth > 4) continue;
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (typeof inner === "string" && inner.trim() && IDENTITY_FIELDS.includes(key) && !(key in found)) found[key] = inner.trim();
      else if (inner && typeof inner === "object") queue.push([inner, depth + 1]);
    }
  }
  const best = IDENTITY_FIELDS.find((key) => found[key]);
  return best ? found[best] : undefined;
}

export type ConnectedAccount = {
  id: string;
  toolkit: string;
  name: string;
  logo?: string;
  status: string;
  createdAt?: string;
  authExpiredAt?: number;
  /** The account it is signed in to, when the service says. */
  account?: string;
  profile?: AccountProfile;
};

export type ConnectedAccounts = { configured: boolean; accounts: ConnectedAccount[]; error?: string; /** A quick answer, from before: ask in full next. */ unchecked?: boolean };

/** The last full answer, for the key it was read with: what the page shows at once while it is read again. One, replaced by each read. */
let lastAccounts: { apiKey: string; accounts: ConnectedAccount[] } | null = null;
/** How many were disconnected: a read that began before one still has it, and is not kept. */
let disconnected = 0;

/**
 * Every connection, one row per account: a service can be connected twice
 * (two Google accounts), and an expired one is shown so it can be renewed.
 *
 * The full answer waits for Composio, and once a day for each service to say
 * whose account it is. `quick` waits for no service: the last full answer, or
 * without one Composio's list with the names already known.
 */
export const accounts = internalAction({
  args: { quick: v.optional(v.boolean()) },
  handler: async (ctx, { quick }): Promise<ConnectedAccounts> => {
    const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
    // No key yet is not a failure: the page shows how to set one up, with the key field under it.
    if (!apiKey) return { configured: false, accounts: [] };
    if (quick && lastAccounts?.apiKey === apiKey) return { configured: true, accounts: lastAccounts.accounts, unchecked: true };
    try {
      const began = disconnected;
      // Asked beside the list, not after it: it only gives each app its name and logo.
      const catalog = quick ? keptCatalog().then((kept) => kept?.apps ?? []) : catalogOf(apiKey).catch(() => [] as CatalogApp[]);
      const composio = await client(apiKey);
      const items: Array<{ id: string; status: string; createdAt?: string; alias?: string | null; toolkit: { slug: string } }> = [];
      let cursor: string | undefined;
      do {
        const page = await composio.connectedAccounts.list({ userIds: [USER_ID], limit: 100, ...(cursor ? { cursor } : {}) } as never) as unknown as { items: typeof items; nextCursor?: string | null };
        items.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      const health: Record<string, number> = await ctx.runQuery(internal.connectorHealth.read, { accounts: items.map((item) => ({ accountId: item.id, toolkit: item.toolkit.slug })) });
      const apps = await catalog;
      const known: Record<string, { identity?: string; profile?: AccountProfile; checkedAt: number }> = await ctx.runQuery(internal.connectorAccounts.identities, { accountIds: items.map((item) => item.id) });
      // Upgrade older cached identities once; refresh profiles at most daily.
      const ask = items.filter((item) => item.status === "ACTIVE" && WHO_AM_I[item.toolkit.slug]
        && (health[item.id] !== undefined || !known[item.id] || !known[item.id].profile || Date.now() - known[item.id].checkedAt > 86_400_000));
      if (!quick) await Promise.all(ask.map(async (item) => {
        const [action, args] = WHO_AM_I[item.toolkit.slug];
        const startedAt = Date.now();
        const result = await composio.tools.execute(action, { userId: USER_ID, connectedAccountId: item.id, arguments: args, dangerouslySkipVersionCheck: true } as never)
          .catch((error: unknown) => ({ successful: false, error })) as { successful?: boolean; data?: unknown; error?: unknown } | null;
        if (result?.successful || expiredConnection(result?.error)) {
          await ctx.runMutation(internal.connectorHealth.observe, { accountId: item.id, toolkit: item.toolkit.slug, startedAt, expired: !result?.successful }).catch(() => null);
          if (result?.successful) delete health[item.id];
          else health[item.id] = startedAt;
        }
        const profile = { ...known[item.id]?.profile, ...(result?.successful ? profileOf(result.data, item.toolkit.slug) : {}) };
        const identity = (result?.successful ? identityOf(result.data) : undefined) ?? known[item.id]?.identity;
        await ctx.runMutation(internal.connectorAccounts.remember, { accountId: item.id, toolkit: item.toolkit.slug, identity, profile });
        known[item.id] = { identity, profile, checkedAt: Date.now() };
      }));

      const bySlug = new Map(apps.map((app) => [app.slug, app]));
      const found = items.map((item): ConnectedAccount => {
        const app = bySlug.get(item.toolkit.slug);
        return {
          id: item.id,
          toolkit: item.toolkit.slug,
          name: app?.name ?? item.toolkit.slug,
          logo: app?.logo,
          status: health[item.id] !== undefined ? "EXPIRED" : item.status,
          authExpiredAt: health[item.id],
          createdAt: item.createdAt,
          account: item.alias || known[item.id]?.identity,
          profile: known[item.id]?.profile,
        };
      });
      if (quick && (ask.length || !apps.length)) return { configured: true, accounts: found, unchecked: true };
      if (began === disconnected) lastAccounts = { apiKey, accounts: found };
      return { configured: true, accounts: found };
    } catch (error) {
      return { configured: true, accounts: [], error: message(error) };
    }
  },
});

/** Remove a connection at Composio: Perry can no longer act on that account. */
export const disconnect = internalAction({
  args: { accountId: v.string() },
  handler: async (ctx, args): Promise<{ error?: string }> => {
    try {
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
      const composio = await client(apiKey);
      const account = await composio.connectedAccounts.get(args.accountId);
      await composio.connectedAccounts.delete(args.accountId);
      lastAccounts = null; // it has the one just removed
      disconnected++;
      await ctx.runMutation(internal.connectorHealth.forget, { accountId: args.accountId, toolkit: account.toolkit.slug });
      recheckInternetConnections();
      await ctx.runMutation(internal.connectorAccounts.forget, { accountId: args.accountId });
      return {};
    } catch (error) {
      return { error: message(error) };
    }
  },
});

/**
 * Start an OAuth flow for a toolkit and hand back the URL to open.
 *
 * The owner finishes it in a browser. Assistant only ever learns that the account
 * exists, never the token behind it. Without a callback URL, Composio's
 * hosted page ends the flow on its own screen instead of sending you back.
 */
export const authorize = internalAction({
  args: { toolkit: v.string(), callbackUrl: v.optional(v.string()), accountId: v.optional(v.string()) },
  handler: async (
    ctx,
    args,
  ): Promise<{ redirectUrl?: string; status?: string; error?: string }> => {
    try {
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, {
        name: "COMPOSIO_API_KEY",
      });
      if (args.accountId) {
        const startedAt = Date.now();
        const composio = await client(apiKey);
        // Listing by owner prevents refreshing an unrelated account ID.
        let cursor: string | undefined;
        let owned = false;
        do {
          const page = await composio.connectedAccounts.list({ userIds: [USER_ID], toolkitSlugs: [args.toolkit], limit: 100, ...(cursor ? { cursor } : {}) });
          owned = page.items.some((item) => item.id === args.accountId && item.toolkit.slug === args.toolkit);
          cursor = page.nextCursor ?? undefined;
        } while (!owned && cursor);
        if (!owned) return { error: "That account is no longer connected to this toolkit. Refresh the list." };
        const refreshed = await composio.connectedAccounts.refresh(args.accountId, { redirectUrl: args.callbackUrl, validateCredentials: true });
        if (refreshed.id === args.accountId && refreshed.status === "ACTIVE" && !refreshed.redirect_url) {
          await ctx.runMutation(internal.connectorHealth.observe, { accountId: args.accountId, toolkit: args.toolkit, startedAt, expired: false }).catch(() => null);
          recheckInternetConnections();
          return { status: "ACTIVE" };
        }
        return { redirectUrl: refreshed.redirect_url ?? undefined, status: refreshed.status,
          ...(!refreshed.redirect_url ? { error: "Sign-in is not active yet. Refresh or try reconnecting again." } : {}) };
      }
      const s = await session(apiKey);
      const request = await s.authorize(
        args.toolkit.toLowerCase().trim(),
        args.callbackUrl ? { callbackUrl: args.callbackUrl } : undefined,
      );

      const raw = request as unknown as Record<string, unknown>;
      const redirectUrl =
        typeof raw.redirectUrl === "string"
          ? raw.redirectUrl
          : typeof raw.redirect_url === "string"
            ? (raw.redirect_url as string)
            : undefined;

      return {
        redirectUrl,
        status: typeof raw.status === "string" ? raw.status : undefined,
        ...(redirectUrl
          ? {}
          : { error: "Composio did not return a link to open." }),
      };
    } catch {
      return { error: "Could not start or verify sign-in. Check Composio and try reconnecting this account again." };
    }
  },
});

export type TokenAuthField = {
  name: string;
  displayName: string;
  description: string;
  required: boolean;
  isSecret?: boolean;
};
export type TokenAuthOption = {
  mode: string;
  name: string;
  authHintUrl?: string;
  fields: TokenAuthField[];
};

/**
 * Toolkits whose Composio catalogue entry only lists OAuth, but whose API
 * accepts a bearer token regardless of how the connection got it (an OAuth
 * token and a personal access token look the same to GitHub). Composio lets a
 * custom auth config declare this scheme even when it isn't catalogued,
 * confirmed by creating one by hand against the live API.
 */
const UNCATALOGUED_TOKEN_OPTIONS: Record<string, TokenAuthOption> = {
  github: {
    mode: "BEARER_TOKEN",
    name: "Personal access token",
    authHintUrl: "https://github.com/settings/tokens",
    fields: [
      { name: "token", displayName: "Token", description: "A personal access token with the scopes you want Perry to use.", required: true, isSecret: true },
    ],
  },
};

/**
 * Ways to connect a toolkit by pasting a credential (a token you already
 * have) instead of signing in through OAuth, when the toolkit offers one.
 * GitHub also takes a personal access token, using the access already granted
 * to that token.
 */
export const tokenAuthOptions = internalAction({
  args: { toolkit: v.string() },
  handler: async (ctx, args): Promise<{ options: TokenAuthOption[]; error?: string }> => {
    const slug = args.toolkit.toLowerCase().trim();
    if (slug !== "github") return { options: [], error: "Token connections are currently supported only for GitHub." };
    try {
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, {
        name: "COMPOSIO_API_KEY",
      });
      const toolkit = await (await client(apiKey)).toolkits.get(slug, { signal: AbortSignal.timeout(15_000) });
      const options: TokenAuthOption[] = (toolkit.authConfigDetails ?? [])
        .filter((detail) => ["API_KEY", "BASIC", "BEARER_TOKEN"].includes(detail.mode))
        .map((detail) => ({
          mode: detail.mode,
          name: detail.name,
          authHintUrl: detail.authHintUrl ?? undefined,
          fields: [
            ...detail.fields.connectedAccountInitiation.required,
            ...detail.fields.connectedAccountInitiation.optional,
          ].map((field) => ({
            name: field.name,
            displayName: field.displayName,
            description: field.description,
            required: field.required,
            isSecret: field.isSecret,
          })),
        }));
      if (options.length === 0 && UNCATALOGUED_TOKEN_OPTIONS[slug]) options.push(UNCATALOGUED_TOKEN_OPTIONS[slug]);
      return { options };
    } catch (error) {
      return { options: [], error: message(error) };
    }
  },
});

/**
 * Connect a toolkit with a pasted credential instead of OAuth. Reuses an
 * enabled custom auth config made by this flow; the credential itself goes
 * only to connected-account initiation.
 */
export const connectWithToken = internalAction({
  args: { toolkit: v.string(), mode: v.string(), credentials: v.record(v.string(), v.string()) },
  handler: async (ctx, args): Promise<{ status?: string; error?: string }> => {
    const credentials = Object.fromEntries(Object.entries(args.credentials).map(([name, value]) => [name, value.trim()]));
    let apiKey: string | null = null;
    try {
      const slug = args.toolkit.toLowerCase().trim();
      const available: { options: TokenAuthOption[]; error?: string } = await ctx.runAction(internal.composio.tokenAuthOptions, { toolkit: slug });
      const option = available.options.find((item) => item.mode === args.mode);
      if (!option) return { error: available.error ?? "This token authentication method isn't supported for GitHub." };
      if (Object.keys(args.credentials).some((name) => !option.fields.some((field) => field.name === name))) return { error: "Only the requested credential fields can be supplied." };
      if (option.fields.some((field) => field.required && !credentials[field.name])) return { error: "Fill in each required credential field." };
      if (Object.values(args.credentials).some((value) => value.length > 4_096)) return { error: "A credential field is too long." };
      const { AuthSchemeEnum, ConnectionDataSchema } = await sdk();
      const mode = AuthSchemeEnum.parse(option.mode);
      const config = ConnectionDataSchema.safeParse({ authScheme: mode, val: { ...credentials, status: "ACTIVE" } });
      if (!config.success) return { error: "The token credential fields are incomplete or invalid." };
      apiKey = await ctx.runQuery(internal.secrets.get, {
        name: "COMPOSIO_API_KEY",
      });
      const composio = await client(apiKey);
      const requestOptions = { signal: AbortSignal.timeout(25_000) };

      // Matched on name too, not just authScheme: otherwise an unrelated auth
      // config the owner made by hand (or Composio's own) that happens to
      // share the scheme would get silently reused and mutated.
      let existing: AuthConfigRetrieveResponse | undefined;
      let cursor: string | undefined;
      do {
        const page = await composio.authConfigs.list({ toolkit: slug, isComposioManaged: false, ...(cursor ? { cursor } : {}) }, requestOptions);
        existing = page.items.find((config) => config.toolkit.slug === slug && config.authScheme === mode && config.name === `${slug} (token)` && config.isComposioManaged === false && config.status === "ENABLED");
        cursor = page.nextCursor ?? undefined;
      } while (!existing && cursor);
      // A custom auth config the agent's tool-router session can't see is
      // connected only on paper: the dashboard shows it, but search/execute
      // (which run through that session) keep reporting the toolkit as not
      // connected. isEnabledForToolRouter is what actually turns it on there.
      if (existing && !existing.isEnabledForToolRouter) {
        await composio.authConfigs.update(existing.id, { type: "custom", isEnabledForToolRouter: true }, requestOptions);
      }
      const authConfigId = existing
        ? existing.id
        : (
            await composio.authConfigs.create(slug, {
              type: "use_custom_auth",
              name: `${slug} (token)`,
              authScheme: mode,
              credentials: {},
              isEnabledForToolRouter: true,
            }, requestOptions)
          ).id;

      const request = await composio.connectedAccounts.initiate(USER_ID, authConfigId, {
        allowMultiple: true,
        config: config.data,
      }, requestOptions);
      if (request.status !== "ACTIVE") return { status: request.status, error: "GitHub hasn't confirmed this connection. Refresh connected accounts before trying again." };
      recheckInternetConnections();
      return { status: request.status };
    } catch (error) {
      return { error: hide(message(error), [...Object.values(args.credentials), ...Object.values(credentials), ...(apiKey ? [apiKey] : [])]) };
    }
  },
});

export type FoundAction = {
  slug: string;
  description?: string;
  toolkit?: string;
  inputSchema?: unknown;
};

export type SearchResult = {
  actions: FoundAction[];
  /** Composio's advice for the matched use cases: how to run them and what goes wrong. */
  guidance?: Array<{ useCase: string; executionGuidance?: string; knownPitfalls?: string[]; steps?: string[] }>;
  /** Toolkits the search needed that are not connected, with why. */
  notConnected?: string[];
  error?: string;
};

/**
 * Find the actual operation for a request, across connected accounts.
 *
 * The agent calls this before acting, which is what makes a newly connected
 * account usable immediately: the tool list is looked up at the moment of use
 * rather than baked in at deploy time.
 */
export const search = internalAction({
  args: { query: v.string(), toolkits: v.optional(v.array(v.string())) },
  handler: async (ctx, args): Promise<SearchResult> => {
    try {
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, {
        name: "COMPOSIO_API_KEY",
      });
      const s = await session(apiKey, args.toolkits);
      const found = await s.search({
        query: args.query,
        ...(args.toolkits && args.toolkits.length > 0
          ? { toolkits: args.toolkits }
          : {}),
      });
      if (!found.success && found.error) return { actions: [], error: found.error };

      const slugs = [...new Set(found.results.flatMap((result) => [...result.primaryToolSlugs, ...result.relatedToolSlugs]))];
      const actions = slugs.slice(0, 15).map((slug) => {
        const schema = found.toolSchemas[slug];
        return {
          slug,
          toolkit: schema?.toolkit,
          description: schema?.description?.slice(0, 400),
          inputSchema: schema?.inputSchema,
        };
      });
      const notConnected = found.toolkitConnectionStatuses
        .filter((status) => !status.hasActiveConnection)
        .map((status) => `${status.toolkit}: ${status.statusMessage}`);
      return {
        actions,
        guidance: found.results.slice(0, 3).map((result) => ({
          useCase: result.useCase,
          executionGuidance: result.executionGuidance,
          knownPitfalls: result.knownPitfalls,
          steps: result.recommendedPlanSteps,
        })),
        ...(notConnected.length ? { notConnected } : {}),
      };
    } catch (error) {
      return { actions: [], error: message(error) };
    }
  },
});

/** Discover the same live account at proposal and dispatch. A pinned ID may
 * be on a later page. An implicit choice needs proof there is just one. */
async function operationAccount(composio: AccountClient, toolkit: string, id?: string) {
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const { items, nextCursor } = await composio.connectedAccounts.list({
      userIds: [USER_ID], toolkitSlugs: [toolkit], limit: 100, ...(cursor ? { cursor } : {}),
    });
    const account = id ? items.find(item => item.id === id) : items[0];
    if (account || !id || !nextCursor) {
      const complete = page === 0 && !nextCursor;
      return { account, single: complete && items.length === 1, empty: complete && !items.length };
    }
    cursor = nextCursor;
  }
  return { account: undefined, single: false, empty: false };
}

/** Bounded preparation calls fail closed unless provider metadata identifies the exact operation as read-only. */
export const execute = internalAction({
  args: { slug: v.string(), calendarRefresh: v.optional(v.boolean()), args: v.optional(v.any()), accountId: v.optional(v.string()), readOnly: v.optional(v.boolean()), firstOutside: v.optional(v.boolean()), conversationId: v.optional(v.id("conversations")), turnId: v.optional(v.id("codexTurns")), requestId: v.optional(v.string()) },
  handler: async (
    ctx,
    input,
  ): Promise<{ ok: boolean; data?: unknown; error?: string; diagnostic?: ConnectedDiagnostic; approvalId?: Id<"approvals">; requestId?: string; state?: string }> => {
    let selected: { accountId: string; toolkit: string } | undefined;
    let singleAccount = false;
    let canMark = false;
    let bounded = false;
    let claimed: Id<"approvals"> | undefined;
    let requestId: string | undefined;
    let stage = "credentials";
    const startedAt = Date.now();
    const failed = async (error: unknown) => {
      const diagnostic = connectedDiagnostic(error, stage, input.slug);
      if (selected && diagnostic.category === "expired_auth") {
        await ctx.runMutation(internal.connectorHealth.observe, { ...selected, startedAt, expired: true }).catch(() => null);
        recheckInternetConnections();
      }
      console.error("[composio] execution failed", diagnostic);
      return { ok: false, error: `${diagnostic.reason} ${diagnostic.repair}`, diagnostic };
    };
    try {
      // Scheduled calendar refresh has no chat turn. Only the four fixed
      // operations in meetings.syncCalendar, with verified read-only metadata.
      const calendar = input.calendarRefresh && !input.turnId && input.readOnly &&
        ["GOOGLECALENDAR_LIST_CALENDARS", "GOOGLECALENDAR_EVENTS_LIST", "OUTLOOK_LIST_CALENDARS", "OUTLOOK_LIST_USER_CALENDAR_VIEW"].includes(input.slug);
      if (!calendar && (!input.turnId || !await ctx.runQuery(internal.codex.internetMayRead, { turnId: input.turnId }))) return { ok: false, error: "This operation requires an active turn." };
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
      // A lost acknowledgement must never cause the SDK to repeat an account write.
      const composio = await client(apiKey);
      stage = "tool_metadata";
      // Resolve metadata from the SDK, never infer the toolkit from a slug prefix.
      const tool = await composio.tools.getRawComposioToolBySlug(input.slug).catch(() => null);
      const markOperation = input.slug === "GMAIL_MARK_AS_READ" || input.slug === "GMAIL_ADD_LABEL_TO_EMAIL";
      const mailWrite = /^(?:GMAIL|OUTLOOK)_(?:SEND|REPLY|FORWARD)(?:_|$)/i.test(input.slug);
      const verifiedRead = Boolean(!markOperation && !mailWrite && tool && tool.slug === input.slug && tool.tags?.includes("readOnlyHint")
        && !tool.tags.some(tag => ["createHint", "updateHint", "destructiveHint"].includes(tag)));
      if (input.readOnly && !verifiedRead) {
        return { ok: false, error: "This operation is not verified as read-only. Prepare a proposal for the owner instead; missing, conflicting or unavailable tool metadata cannot authorize execution." };
      }
      // Router helper tools may not have standalone metadata. They still execute,
      // but without an exact account we do not infer or persist account health.
      const toolkit = tool?.toolkit?.slug;
      if (!toolkit) return { ok: false, error: "No verified toolkit metadata for this operation. Use find_action to select a standalone app tool." };
      if (toolkit) {
        stage = "account_selection";
        const { account, single, empty } = await operationAccount(composio, toolkit, input.accountId);
        const accountless = tool.isNoAuth === true && empty && !input.accountId;
        if (!accountless && !input.accountId && !single) return { ok: false, error: "Select an explicit connected account id with list_connectors. Perry will not guess between accounts." };
        if (!account && !accountless) return { ok: false, error: "That connected account does not belong to this owner and toolkit." };
        if (account) selected = { accountId: account.id, toolkit };
        singleAccount = single;
        canMark = !!account && account.status === "ACTIVE" && !account.isDisabled && !account.authConfig.isDisabled && account.toolkit.slug === "gmail";
        if (account && ["EXPIRED", "REVOKED"].includes(account.status)) {
          await ctx.runMutation(internal.connectorHealth.observe, { ...selected!, startedAt, expired: true }).catch(() => null);
          return { ok: false, error: reconnectMessage };
        }
      }
      if (!verifiedRead) {
        if (!tool || tool.slug !== input.slug || !selected || !input.turnId || !input.conversationId) return { ok: false, error: "A connected write requires current operation metadata, a connected account and an active owner chat. Discover the operation and reconnect the account before trying again." };
        const scope = JSON.stringify({ accountId: selected.accountId, toolkit: selected.toolkit, slug: input.slug, args: input.args ?? {} }, (_key, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
        if (scope.length > 12_000) return { ok: false, error: "This operation is too large to review. Prepare a smaller operation." };
        requestId = input.requestId ?? `${input.turnId}:${createHash("sha256").update(scope).digest("hex")}`;
        const target = canMark && selected.toolkit === "gmail" && isMarkUpdate(tool.tags)
          ? markTarget(input.slug, input.args ?? {}) : undefined;
        const learnable = (markOperation ? !!target : input.firstOutside) && !tool.tags?.includes("destructiveHint")
          ? connectorScope(selected.toolkit, selected.accountId, input.slug, input.args ?? {}) : undefined;
        const reserved = await ctx.runMutation(internal.approvals.connected, {
          conversationId: input.conversationId, turnId: input.turnId, requestId, scope, slug: input.slug, learnable,
          target, firstOutside: input.firstOutside, singleAccount,
        });
        if (!reserved.id) return { ok: false, state: "scope_changed", requestId, error: reserved.error };
        const id = reserved.id;
        bounded = !!reserved.bounded;
        const claim = await ctx.runMutation(internal.approvals.claimConnected, { id, turnId: input.turnId, learnable: bounded || input.firstOutside ? learnable : undefined });
        if (claim.state === "pending" && reserved.prepared) return { ok: false, state: "pending", requestId,
          error: "Needs you has the exact step. Perry will run it once if approved. Continue independent work without waiting or asking again." };
        if (claim.state === "done") return claim.result ? { ...JSON.parse(decryptCredential("secrets", claim.result)), requestId } : { ok: true, state: "done", requestId, error: "This operation already completed. Its response is no longer retained; inspect the destination account for the outcome. It was not repeated." };
        if (claim.state !== "claimed") return { ok: false, state: claim.state, requestId, ...(claim.state === "pending" ? { approvalId: id } : {}), error: claim.state === "pending" ? "Waiting for the owner to review this exact operation." : ["executing", "unknown"].includes(claim.state) ? "This operation entered execution and will not be repeated. Check the destination account before preparing a new operation; its outcome may be unknown." : "The operation was declined, expired or stopped. Tell the owner where things stand." };
        claimed = id;
      }
      if (input.turnId && !await ctx.runQuery(internal.codex.internetMayRead, { turnId: input.turnId })) {
        if (claimed) await ctx.runMutation(internal.approvals.finishConnected, { id: claimed });
        return { ok: false, error: "This operation was stopped before execution." };
      }
      // Standalone app tools use the native account-specific execution API.
      // The router's `account` option returns HTTP 400/code 4300 on projects
      // without multi-account selection. Native execution pins the account
      // without requiring that project feature. Router helpers stay on s.execute.
      stage = "execution";
      const result = bounded && selected
        ? await composio.dispatch(input.slug, selected.accountId, input.args).then(reply => ({ data: reply.data, error: reply.successful ? null : (reply.error ?? "execution_failed") }))
        : selected
        ? await composio.tools.execute(input.slug, {
          userId: USER_ID,
          connectedAccountId: selected.accountId,
          arguments: (input.args ?? {}) as Record<string, unknown>,
          dangerouslySkipVersionCheck: true,
        }).then((reply) => ({ data: reply.data, error: reply.successful ? null : (reply.error ?? "execution_failed") }))
        : await (await session(apiKey)).execute(input.slug, (input.args ?? {}) as Record<string, unknown>);
      if (result.error) {
        const failure = await failed(result.error);
        if (claimed) await ctx.runMutation(internal.approvals.finishConnected, { id: claimed });
        return { ...failure, ...(claimed ? { state: "unknown", requestId } : {}) };
      }
      if (selected) await ctx.runMutation(internal.connectorHealth.observe, { ...selected, startedAt, expired: false }).catch(() => null);
      if (verifiedRead && selected && ["gmail", "outlook"].includes(selected.toolkit) && /_(EMAILS?|MESSAGES?|THREADS?)(_|$)/.test(input.slug)) {
        const messages = mailEnvelopes(result.data);
        if (messages.length) await ctx.runMutation(internal.people.mail, { account: selected.accountId, messages }).catch(() => console.warn("People could not index mail metadata."));
      }
      const output = { ok: true, data: result.data };
      if (claimed) {
        const serialized = JSON.stringify(output);
        await ctx.runMutation(internal.approvals.finishConnected, { id: claimed, result: encryptCredential("secrets", serialized.length <= 256_000 ? serialized : JSON.stringify({ ok: true, state: "done", error: "The operation completed. Its large response was not retained. Inspect the destination account; do not repeat the operation." })) });
      }
      return { ...output, ...(requestId ? { requestId } : {}) };
    } catch (error) {
      if (claimed) await ctx.runMutation(internal.approvals.finishConnected, { id: claimed }).catch(() => null);
      if (!claimed && input.turnId) {
        const active = await ctx.runQuery(internal.codex.internetMayRead, { turnId: input.turnId }).catch(() => null);
        if (active === false) return { ok: false, state: "stopped", error: "This operation was stopped before execution. No account operation was dispatched." };
      }
      const failure = await failed(error);
      return claimed ? { ...failure, state: "unknown", requestId, error: `${failure.error} The operation entered execution and will not be repeated. Check the destination account before preparing another operation.` } : failure;
    }
  },
});

function isMarkUpdate(tags?: readonly string[]) {
  return tags?.includes("updateHint") && !tags.some(tag => ["readOnlyHint", "createHint", "destructiveHint"].includes(tag));
}

/** Only these fixed operations use the direct dispatch path. No tool or
 * account is selected from a provider response, file, draft or model call. */
async function verifyFixed(composio: AccountClient, slug: string, accountId: string, onlyAccount = false) {
  const read = slug === "GOOGLECALENDAR_EVENTS_LIST";
  const toolkit = read ? "googlecalendar" : "gmail";
  const tool = await composio.tools.getRawComposioToolBySlug(slug);
  if (tool?.slug !== slug || tool.toolkit?.slug !== toolkit || !tool.tags?.length || tool.tags.includes("destructiveHint")) return false;
  if (read) {
    if (!tool.tags.includes("readOnlyHint") || tool.tags.some(tag => ["createHint", "updateHint"].includes(tag))) return false;
  } else if (slug === "GMAIL_SEND_EMAIL") {
    if (tool.tags.includes("readOnlyHint") || !tool.tags.some(tag => ["createHint", "updateHint"].includes(tag))) return false;
  } else if (!isMarkUpdate(tool.tags)) return false;
  const { account, single } = await operationAccount(composio, toolkit, accountId);
  return (!onlyAccount || single) && account?.toolkit.slug === toolkit && account.status === "ACTIVE"
    && !account.isDisabled && !account.authConfig.isDisabled;
}

export async function weeklyConnection(ctx: ActionCtx, plan: { calendarAccount: string; mailAccount: string }, send: boolean) {
  const connection = await client(await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" }));
  // The outgoing draft contains calendar titles. Revoking the source before
  // dispatch also withdraws permission to release them. Never reread events.
  if (!await verifyFixed(connection, "GOOGLECALENDAR_EVENTS_LIST", plan.calendarAccount) ||
    (send && !await verifyFixed(connection, "GMAIL_SEND_EMAIL", plan.mailAccount))) throw new Error("Account or operation is unavailable.");
  return connection;
}

export const resumeMark = internalAction({
  args: { id: v.id("approvals") },
  handler: async (ctx, { id }): Promise<void> => {
    const row = await ctx.runQuery(internal.approvals.approvedMark, { id });
    if (!row) return;
    let claimed = false;
    try {
      const { accountId, slug, toolkit, args } = JSON.parse(row.scope);
      const learnable = connectorScope(toolkit, accountId, slug, args);
      if (toolkit !== "gmail" || !row.message || row.message !== markTarget(slug, args) || !learnable) return;
      const composio = await client(await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" }));
      if (!await verifyFixed(composio, slug, accountId, row.singleAccount)) return;
      const claim = await ctx.runMutation(internal.approvals.claimConnected, { id, turnId: row.turnId, learnable });
      if (claim.state !== "claimed") return;
      claimed = true;
      const response = await composio.dispatch(slug, accountId, args);
      const result = response.successful ? encryptCredential("secrets", JSON.stringify({ ok: true, state: "done" })) : undefined;
      await ctx.runMutation(internal.approvals.finishConnected, { id, result });
    } catch {
      if (claimed) await ctx.runMutation(internal.approvals.finishConnected, { id });
    } finally {
      if (!claimed) await ctx.runMutation(internal.approvals.markUnavailable, { id });
    }
  },
});

// --- What the Heartbeat reads before it thinks (jobs.run) ----------------------------------------

const MAIL_READ = "GMAIL_FETCH_EMAILS";
const EVENTS_READ = "GOOGLECALENDAR_EVENTS_LIST";
const WATCHED: Record<string, string> = { gmail: "Gmail", googlecalendar: "Google Calendar" };
/** Accounts read per app: a few is every owner's; more is a connection gone wrong. */
const ACCOUNTS_PER_APP = 4;

/**
 * Mail and calendar activity since each connected Gmail and Google Calendar account was last read, bounded as the
 * Heartbeat's prompt says (at most ten threads and ten events, sent mail included), with fixed read-only
 * operations pinned to each account, never a guess between accounts. An account that cannot be read says why
 * (signed out, or the read failed) and keeps its last check, so the next one reads from there: not reading is
 * never "nothing new". No Composio key, or no such account, is no sources.
 */
export const recentActivity = internalAction({
  args: { sources: v.array(vSource), now: v.number() },
  handler: async (ctx, args): Promise<{ configured: boolean; collected: Collected[]; error?: string }> => {
    const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
    if (!apiKey) return { configured: false, collected: [] };
    try {
      const composio = await client(apiKey);
      const before = new Map(args.sources.map((source) => [source.key, source]));
      const found: Array<{ id: string; status: string; toolkit: { slug: string } }> = [];
      for (const toolkit of Object.keys(WATCHED)) {
        const page = await composio.connectedAccounts.list({ userIds: [USER_ID], toolkitSlugs: [toolkit], limit: ACCOUNTS_PER_APP });
        found.push(...page.items.slice(0, ACCOUNTS_PER_APP));
      }
      const health: Record<string, number> = await ctx.runQuery(internal.connectorHealth.read, { accounts: found.map((item) => ({ accountId: item.id, toolkit: item.toolkit.slug })) });
      const known: Record<string, { identity?: string }> = await ctx.runQuery(internal.connectorAccounts.identities, { accountIds: found.map((item) => item.id) });
      const verified = new Map<string, Promise<boolean>>();
      // Only an operation the provider marks read-only runs here: this is a read, whatever the slug says.
      const readOnly = (slug: string) => {
        if (!verified.has(slug)) verified.set(slug, composio.tools.getRawComposioToolBySlug(slug).then((tool) => Boolean(tool && tool.slug === slug && tool.tags?.includes("readOnlyHint")
          && !tool.tags.some((tag) => ["createHint", "updateHint", "destructiveHint"].includes(tag)))).catch(() => false));
        return verified.get(slug)!;
      };
      const collected = await Promise.all(found.map(async (item): Promise<Collected> => {
        const toolkit = item.toolkit.slug;
        const base = { key: item.id, label: `${WATCHED[toolkit]}${known[item.id]?.identity ? ` (${known[item.id].identity})` : ""}` };
        const prior = before.get(item.id);
        if (item.status !== "ACTIVE" || health[item.id] !== undefined) {
          return { source: failed(prior, base, health[item.id] !== undefined || ["EXPIRED", "REVOKED", "FAILED"].includes(item.status) ? "sign-in expired or revoked; reconnect it in Apps & skills → Connectors" : `not active (${item.status.toLowerCase()})`), items: [] };
        }
        const startedAt = Date.now();
        const read = async (slug: string, input: Record<string, unknown>) => {
          if (!await readOnly(slug)) throw new Error(`${slug} could not be verified as read-only`);
          const reply = await composio.tools.execute(slug, { userId: USER_ID, connectedAccountId: item.id, arguments: input, dangerouslySkipVersionCheck: true });
          if (!reply.successful) throw new Error(String(reply.error ?? "the read failed"));
          return reply.data;
        };
        const since = sinceOf(prior, args.now);
        // A read follows its pages (three at most), so a busy half hour or a night offline is read to its end, not cut at ten.
        const pages = async (slug: string, input: Record<string, unknown>, parse: (data: unknown) => Item[], param: string) => {
          const items: Item[] = [];
          let token: string | undefined;
          for (let page = 0; page < MAX_PAGES; page++) {
            const data = await read(slug, { ...input, ...(token ? { [param]: token } : {}) });
            if (slug === MAIL_READ) {
              const messages = mailEnvelopes(data).filter(m => !prior?.seen.includes(m.id));
              if (messages.length) await ctx.runMutation(internal.people.mail, { account: item.id, messages }).catch(() => console.warn("People could not index mail metadata."));
            }
            items.push(...parse(data));
            token = nextPage(data);
            if (!token) break;
          }
          return { items, cut: token !== undefined };
        };
        try {
          let read_: { items: Item[]; cut: boolean };
          let upcoming: Item[] | undefined;
          if (toolkit === "gmail") {
            read_ = await pages(MAIL_READ, { query: `(in:inbox OR in:sent) after:${Math.floor(since / 1000)}`, max_results: MAX_ITEMS, include_payload: true }, mailItems, "page_token");
          } else {
            read_ = await pages(EVENTS_READ, { calendarId: "primary", updatedMin: new Date(since).toISOString(), showDeleted: true, singleEvents: true, maxResults: MAX_ITEMS }, eventItems, "pageToken");
            upcoming = eventItems(await read(EVENTS_READ, { calendarId: "primary", timeMin: new Date(args.now).toISOString(), timeMax: new Date(args.now + AHEAD_MS).toISOString(), singleEvents: true, orderBy: "startTime", maxResults: MAX_ITEMS })).slice(0, MAX_ITEMS);
          }
          await ctx.runMutation(internal.connectorHealth.observe, { accountId: item.id, toolkit, startedAt, expired: false }).catch(() => null);
          const { shown, older } = fresh(read_.items, prior);
          // Still more after the pages it follows: the newest are here, and the rest is said not to be.
          const source = checked(prior, base, read_.items, args.now, read_.cut ? "more new items than were read; only the newest are listed" : undefined);
          return { source, items: shown, ...(older ? { older } : {}), ...(upcoming ? { upcoming } : {}) };
        } catch (error) {
          const expired = expiredConnection(error);
          if (expired) await ctx.runMutation(internal.connectorHealth.observe, { accountId: item.id, toolkit, startedAt, expired: true }).catch(() => null);
          return { source: failed(prior, base, expired ? "sign-in expired or revoked; reconnect it in Apps & skills → Connectors" : `could not be read (${message(error).slice(0, 120)})`), items: [] };
        }
      }));
      return { configured: true, collected };
    } catch (error) {
      return { configured: true, collected: [], error: message(error) };
    }
  },
});

const INTERNET_TOOLKITS: Partial<Record<Platform, string>> = { github: "github", youtube: "youtube", reddit: "reddit", x: "twitter", instagram: "instagram", linkedin: "linkedin" };
const READ_OPERATION = /_(GET|LIST|FETCH|SEARCH|FIND|READ|RETRIEVE|QUERY|COUNT|CHECK|DESCRIBE|VIEW|LOOKUP)(_|$)/i;
const UNSAFE_OPERATION = /(?:SECRET|TOKEN|COOKIE|PASSWORD|CREDENTIAL|EXPORT|DOWNLOAD|EXECUTE|PROXY|INSTALL|PURCHASE|CREATE|UPDATE|DELETE|SEND|PUBLISH)(?:_|$)/i;
const accountCache = new Map<string, { at: number; accounts: ConnectedRead["accounts"]; truncated: boolean }>();
export function recheckInternetConnections() { accountCache.clear(); }

/** SDK models share this native client; internet reads own retries, deadlines and sanitized diagnostics. */
/** SDK errors may wrap the HTTP error; classify it without exposing provider messages or headers. */
function internetFailure(error: unknown): InternetFailure {
  if (error instanceof InternetError) return error.failure;
  let cause = error;
  let status: number | undefined;
  let retryAfter: string | null = null;
  for (let depth = 0; cause && typeof cause === "object" && depth < 4; depth++) {
    const http = z.object({ status: z.number().optional(), statusCode: z.number().optional() }).safeParse(cause);
    if (http.success) status ??= http.data.status ?? http.data.statusCode;
    if ("headers" in cause && cause.headers instanceof Headers) retryAfter ??= cause.headers.get("retry-after");
    cause = "cause" in cause ? cause.cause : undefined;
  }
  const text = error instanceof Error ? error.message : String(error);
  const code = status === 429 || /\b429\b|rate.?limit/i.test(text) ? "rate_limited" : expiredConnection(error) ? "expired_auth" : status === 403 || /\b403\b|forbidden/i.test(text) ? "forbidden" : status === 401 || /\b401\b|unauthori[sz]ed/i.test(text) ? "auth_required" : error instanceof z.ZodError ? "malformed" : "unavailable";
  const retryTime = retryAfter ? Number.isFinite(Number(retryAfter)) ? Date.now() + Math.max(0, Number(retryAfter)) * 1000 : Date.parse(retryAfter) : NaN;
  return { code, message: "The selected connected read failed; no other account or public substitute was tried.", repair: code === "expired_auth" || code === "auth_required" ? "Reconnect the affected account in Apps & skills." : code === "rate_limited" ? "Wait for the provider's rate limit to reset." : "Check the selected account's permission or the current discovered input schema.", ...(Number.isFinite(retryTime) ? { retryAt: new Date(retryTime).toISOString() } : {}) };
}

/** Read-only discovery and execution, pinned to an explicitly selected account. No connection setup or fallback. */
export async function internetRead(ctx: ToolCtx, request: InternetRequest, platform: Platform, signal: AbortSignal): Promise<ConnectedRead> {
  const toolkit = INTERNET_TOOLKITS[platform];
  const empty: ConnectedRead = { state: "setup_required", actions: [], accounts: [], repair: "Use a public supported operation, or connect the relevant account in Apps & skills." };
  if (!toolkit) return empty;
  const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
  if (!apiKey) return empty;
  let executionStartedAt: number | undefined;
  try {
    const composio = await client(apiKey);
    let cached = accountCache.get(toolkit);
    if (!cached || Date.now() - cached.at > 60_000 || request.connector) {
      const accounts: ConnectedRead["accounts"] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 3; page++) {
        const listed = await composio.connectedAccounts.list({ userIds: [USER_ID], toolkitSlugs: [toolkit], limit: 100, ...(cursor ? { cursor } : {}) }, { signal });
        accounts.push(...listed.items.map((item) => ({ id: item.id, status: item.status })));
        cursor = listed.nextCursor ?? undefined;
        if (!cursor) break;
      }
      cached = { at: Date.now(), accounts, truncated: Boolean(cursor) }; accountCache.set(toolkit, cached);
    }
    const checked = { accounts: cached.accounts, accountsTruncated: cached.truncated, checkedAt: new Date(cached.at).toISOString(), cacheAgeMs: Date.now() - cached.at };
    if (request.connector && !cached.accounts.some((a) => a.id === request.connector?.accountId && a.status === "ACTIVE")) {
      accountCache.delete(toolkit);
      const absent = !cached.accounts.some((a) => a.id === request.connector?.accountId);
      return { ...empty, ...checked, state: absent && cached.truncated ? "degraded" : "expired_auth", repair: absent && cached.truncated ? "The selected account was not in the first 300 accounts. Account coverage is incomplete; inspect it in Apps & skills." : "The selected account is unavailable or no longer active. Recheck that account in Apps & skills; do not switch accounts automatically." };
    }
    if (!cached.accounts.some((a) => a.status === "ACTIVE")) return { ...empty, ...checked, state: cached.truncated ? "degraded" : cached.accounts.length ? "expired_auth" : "setup_required", repair: cached.truncated ? "Account coverage is incomplete; inspect accounts in Apps & skills." : cached.accounts.length ? "Reconnect the affected account in Apps & skills." : empty.repair };
    const s = await composio.sessions.create(USER_ID, {
      toolkits: [toolkit], tags: ["readOnlyHint"], manageConnections: false,
      workbench: { enable: false },
      multiAccount: { enable: true, requireExplicitSelection: true },
      ...(request.connector ? { connectedAccounts: { [toolkit]: request.connector.accountId } } : {}),
    }, { signal });
    // The SDK's Session interface omits trailing cancellation options; its concrete public class supports them.
    if (!(s instanceof (await sdk()).ToolRouterSession)) throw new Error("Unsupported connected session implementation.");
    const query = `Read-only ${request.operation}: ${"query" in request ? request.query : request.url}`;
    const found = await s.search({ query, toolkits: [toolkit] }, { signal });
    if (!found.success || found.error) {
      accountCache.delete(toolkit);
      return { ...empty, ...checked, state: "degraded", error: internetFailure(new Error(found.error ?? "Discovery failed")), repair: "Connected operation discovery failed. Recheck later; this is not evidence that the account has no such operation." };
    }
    if (JSON.stringify(found.toolSchemas).length > 200_000) return { ...empty, ...checked, state: "degraded", error: { code: "malformed", message: "Discovered schemas exceeded the 200 KB limit.", repair: "Narrow the requested operation." } };
    const slugs = [...new Set(found.results.flatMap((r) => r.primaryToolSlugs))].sort();
    const matchesOperation = (slug: string) => request.operation === "comments" ? /COMMENT|REPL(Y|IES)|THREAD/i.test(slug)
      : request.operation === "transcript" ? /TRANSCRIPT|CAPTION/i.test(slug)
      : request.operation === "search" ? /SEARCH|QUERY|FIND/i.test(slug) : true;
    const actions = slugs.filter((slug) => READ_OPERATION.test(slug) && !UNSAFE_OPERATION.test(slug) && matchesOperation(slug) && found.toolSchemas[slug]?.toolkit?.toLowerCase() === toolkit)
      .slice(0, 10).map((slug) => ({ slug, description: found.toolSchemas[slug]?.description?.slice(0, 400), inputSchema: found.toolSchemas[slug]?.inputSchema }));
    const discovery: ConnectedRead = { state: "available", ...checked, actions };
    if (!request.connector) return { ...discovery, repair: "Select the intended account ID, then call again with an exact discovered slug and arguments matching its schema. Existing configured-plan usage applies." };
    const selected = actions.find((a) => a.slug === request.connector?.slug);
    if (!selected) return { ...discovery, error: { code: "policy", message: "That operation is not in current read-only discovery for this request.", repair: "Use a returned read operation and the same account; writes and secret access use their existing approval boundary." } };
    const schema = z.object({ type: z.literal("object") }).loose().parse(selected.inputSchema);
    // Zod 4's native JSON Schema reader validates current provider arguments, rather than a hand-written validator.
    const input = z.fromJSONSchema(schema);
    const args = z.record(z.string(), z.unknown()).parse(input.parse(request.connector.args));
    const serialized = JSON.stringify(args);
    if (serialized.length > 12_000 || /"[^"\n]*(?:token|password|cookie|secret|credential|authorization|api[_-]?key|connected_account|account_id)[^"\n]*"\s*:/i.test(serialized)) {
      return { ...discovery, error: { code: "policy", message: "Credentials and account overrides are not accepted as adapter arguments.", repair: "Use the selected connected account and its discovered read schema." } };
    }
    for (const [key, value] of Object.entries(args)) {
      if (/^(limit|max_results|maxResults|page_size|per_page)$/i.test(key) && typeof value === "number") args[key] = Math.min(request.limit, Math.max(1, value));
    }
    input.parse(args);
    for (const value of serialized.matchAll(/https?:[^"\s]+/g)) {
      const url = publicUrl(value[0]);
      const host = new URL(url).hostname.replace(/^www\./, "");
      const allowed = platform === "x" ? ["x.com", "twitter.com"] : platform === "github" ? ["github.com", "api.github.com"] : [`${platform}.com`];
      if (!allowed.includes(host)) return { ...discovery, error: { code: "policy", message: "An adapter argument points outside the selected platform.", repair: "Use a source on the selected platform." } };
    }
    executionStartedAt = Date.now();
    const executed = await composio.tools.execute(selected.slug, {
      userId: USER_ID, connectedAccountId: request.connector.accountId,
      arguments: args, dangerouslySkipVersionCheck: true,
    }, { signal });
    if (!executed.successful) {
      accountCache.delete(toolkit);
      if (expiredConnection(executed.error)) await ctx.runMutation(internal.connectorHealth.observe, { accountId: request.connector.accountId, toolkit, startedAt: executionStartedAt, expired: true }).catch(() => null);
      return { ...discovery, error: internetFailure(executed.error ?? new Error("Connected execution failed")) };
    }
    await ctx.runMutation(internal.connectorHealth.observe, { accountId: request.connector.accountId, toolkit, startedAt: executionStartedAt, expired: false }).catch(() => null);
    if (JSON.stringify(executed.data).length > 1_000_000) return { ...discovery, error: { code: "malformed", message: "The connected response exceeded the 1 MB adapter limit.", repair: "Request fewer results." } };
    return { ...discovery, data: executed.data, backend: `connected:${toolkit}:${selected.slug}` };
  } catch (error) {
    if (signal.aborted) throw error;
    if (executionStartedAt !== undefined && request.connector && expiredConnection(error)) await ctx.runMutation(internal.connectorHealth.observe, { accountId: request.connector.accountId, toolkit, startedAt: executionStartedAt, expired: true }).catch(() => null);
    accountCache.delete(toolkit);
    return { ...empty, state: "degraded", error: internetFailure(error) };
  }
}

// --- Triggers: events that start jobs (jobs.ts, server/triggers.ts) ---------------

export type TriggerOption = { slug: string; name: string; description: string; config: Record<string, unknown>; instructions?: string };

/**
 * The events a connected app can send, to start a job on: a new email, a new
 * pull request, an event about to begin. `query` narrows them by words in the
 * name or description.
 */
export const triggerTypes = internalAction({
  args: { toolkit: v.string(), query: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ triggers: TriggerOption[]; error?: string }> => {
    try {
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
      const listed = await (await client(apiKey)).triggers.listTypes({ toolkits: [args.toolkit.toLowerCase()], limit: 50 });
      const words = (args.query ?? "").toLowerCase().split(/\W+/).filter((word) => word.length > 2);
      const triggers = listed.items
        .map((item) => ({ slug: item.slug, name: item.name, description: item.description.slice(0, 300), config: item.config, ...(item.instructions ? { instructions: item.instructions.slice(0, 400) } : {}) }))
        .filter((item) => !words.length || words.some((word) => `${item.name} ${item.description}`.toLowerCase().includes(word)));
      return { triggers: triggers.slice(0, 12) };
    } catch (error) {
      return { triggers: [], error: message(error) };
    }
  },
});

/** Start a trigger on the owner's connected account; its events name the instance id returned. */
export const createTrigger = internalAction({
  args: { slug: v.string(), config: v.optional(v.any()) },
  handler: async (ctx, args): Promise<{ instanceId?: string; name?: string; toolkit?: string; error?: string }> => {
    try {
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
      const composio = await client(apiKey);
      const type = await composio.triggers.getType(args.slug);
      const made = await composio.triggers.create(USER_ID, args.slug, { triggerConfig: (args.config ?? {}) as Record<string, unknown> });
      return { instanceId: made.triggerId, name: type.name, toolkit: type.toolkit.slug };
    } catch (error) {
      return { error: message(error) };
    }
  },
});

/** Stop a trigger no job uses any more. Failing is only logged: Composio's events for it are ignored anyway. */
export const deleteTrigger = internalAction({
  args: { instanceId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    try {
      const apiKey: string | null = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
      await (await client(apiKey)).triggers.delete(args.instanceId);
    } catch (error) {
      console.error(`could not delete the Composio trigger ${args.instanceId}: ${message(error)}`);
    }
    return null;
  },
});

/** A single sent-folder read per opt-in, separate from the assistant's tools,
 * activity feed and approval receipts. Only fixed style notes leave this action. */
export const sampleStyle = internalAction({
  args: { consent: v.string() },
  handler: async (ctx, args): Promise<void> => {
    if (!await ctx.runQuery(internal.writing.allowed, args)) return;
    let notes: string[] = [];
    try {
      const key = await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" });
      if (!key) return;
      const composio = await client(key);
      for (const [toolkit, slug, input] of [
        ["gmail", MAIL_READ, { query: "in:sent -in:drafts", max_results: 8, verbose: true, include_payload: true }],
        ["outlook", "OUTLOOK_LIST_SENT_ITEMS_MESSAGES", { top: 8, select: ["body", "isDraft"] }],
      ] as const) {
        const accounts = await composio.connectedAccounts.list({ userIds: [USER_ID], toolkitSlugs: [toolkit], limit: ACCOUNTS_PER_APP });
        const account = accounts.items.find(item => item.status === "ACTIVE" && item.toolkit.slug === toolkit);
        if (!account) continue;
        const tool = await composio.tools.getRawComposioToolBySlug(slug);
        if (tool?.slug !== slug || tool.toolkit?.slug !== toolkit || !tool.tags?.includes("readOnlyHint")
          || tool.tags.some(tag => ["createHint", "updateHint", "destructiveHint"].includes(tag))) continue;
        if (!await ctx.runQuery(internal.writing.allowed, args)) return;
        const reply = await composio.tools.execute(slug, { userId: USER_ID, connectedAccountId: account.id, arguments: input, dangerouslySkipVersionCheck: true });
        if (reply.successful) notes = sentStyle(reply.data, toolkit);
        break;
      }
    } catch {
      // Provider errors can include mail. Never save them in logs or scheduled failure records.
    } finally {
      await ctx.runMutation(internal.writing.sampled, { ...args, notes });
    }
  },
});
