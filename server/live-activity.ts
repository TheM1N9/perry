/**
 * Apple's push service, straight to it: a Live Activity is updated by an APNs push of type `liveactivity`, which Expo's push
 * service (server/push.ts, what every other notification goes through) cannot send. Token-based, so it needs an APNs
 * authentication key from a paid Apple Developer account, set on this computer:
 *
 *   PERRY_APNS_KEY_FILE   the .p8 key's path (or PERRY_APNS_KEY, its text)
 *   PERRY_APNS_KEY_ID     the key's id
 *   PERRY_APNS_TEAM_ID    the team's id
 *   PERRY_APNS_TOPIC      the app's bundle id (default app.perry.mobile)
 *   PERRY_APNS_ENV        "development" for an app built from Xcode, else production
 *
 * Without them nothing is sent, and the phone's own updates (while the app is awake) are all the activity gets. What is sent,
 * to which phone and when is decided in convex/liveActivity.ts.
 */
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, type ClientHttp2Session } from "node:http2";

const TIMEOUT_MS = 15_000;
/** An open connection is closed after this long unused: nothing is kept open for days. */
const IDLE_MS = 60_000;
/** Apple wants the token renewed no more than every 20 minutes and no older than an hour. */
const JWT_MS = 40 * 60_000;

export type ActivityContent = { title: string; state: string; step: string; startedAt: number; endedAt?: number };
export type ActivityPush = {
  /** The activity's own token for an update or end, or the app's token to start one (event "start"). */
  token: string;
  event: "start" | "update" | "end";
  /** A start says what the activity is for and gives the chat's id (mobile's PerryChatAttributes), and shows an alert as it appears. */
  start?: { chatId: string; alert: { title: string; body: string } };
  content: ActivityContent;
  /** Seconds since 1970 after which the phone calls it out of date. */
  staleAt?: number;
  /** Seconds since 1970 when an ended activity leaves the lock screen. */
  dismissAt?: number;
  /** A change of state is sent at once (priority 10); a new step may wait for the phone's budget. */
  urgent: boolean;
};
export type ActivityResult = "ok" | "gone" | "failed";

type Config = { key: ReturnType<typeof createPrivateKey>; keyId: string; teamId: string; topic: string; host: string };

let config: Config | null | undefined;
let jwt: { value: string; at: number } | undefined;
let session: { http: ClientHttp2Session; host: string; idle: ReturnType<typeof setTimeout> } | undefined;

function configured(): Config | null {
  if (config !== undefined) return config;
  try {
    const keyId = process.env.PERRY_APNS_KEY_ID?.trim();
    const teamId = process.env.PERRY_APNS_TEAM_ID?.trim();
    const file = process.env.PERRY_APNS_KEY_FILE?.trim();
    const text = process.env.PERRY_APNS_KEY?.trim() || (file ? readFileSync(file, "utf8") : "");
    config = keyId && teamId && text ? {
      key: createPrivateKey(text), keyId, teamId,
      topic: `${process.env.PERRY_APNS_TOPIC?.trim() || "app.perry.mobile"}.push-type.liveactivity`,
      host: process.env.PERRY_APNS_ENV?.trim().toLowerCase() === "development" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com",
    } : null;
  } catch (error) {
    console.warn(`[perry] live activity push is off: ${error instanceof Error ? error.message : String(error)}`);
    config = null;
  }
  return config;
}

/** Whether this computer can send Live Activity pushes. */
export const activityPushConfigured = () => configured() !== null;

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

function token(c: Config): string {
  if (jwt && Date.now() - jwt.at < JWT_MS) return jwt.value;
  const head = `${base64url(JSON.stringify({ alg: "ES256", kid: c.keyId }))}.${base64url(JSON.stringify({ iss: c.teamId, iat: Math.floor(Date.now() / 1000) }))}`;
  jwt = { value: `${head}.${base64url(sign("sha256", Buffer.from(head), { key: c.key, dsaEncoding: "ieee-p1363" }))}`, at: Date.now() };
  return jwt.value;
}

function connection(c: Config): ClientHttp2Session {
  if (session && session.host === c.host && !session.http.closed && !session.http.destroyed) {
    clearTimeout(session.idle);
  } else {
    session?.http.close();
    const http = connect(c.host);
    http.on("error", () => { if (session?.http === http) session = undefined; });
    http.on("close", () => { if (session?.http === http) { clearTimeout(session.idle); session = undefined; } });
    session = { http, host: c.host, idle: undefined as unknown as ReturnType<typeof setTimeout> };
  }
  const current = session!;
  current.idle = setTimeout(() => { current.http.close(); }, IDLE_MS);
  return current.http;
}

/** One push. Never throws. `gone`: Apple does not know the token any more (the activity ended), so it is dropped. */
export function sendActivityPush(push: ActivityPush): Promise<ActivityResult | "off"> {
  const c = configured();
  if (!c) return Promise.resolve("off");
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: ActivityResult) => { if (!settled) { settled = true; resolve(result); } };
    try {
      const request = connection(c).request({
        ":method": "POST", ":path": `/3/device/${push.token}`,
        authorization: `bearer ${token(c)}`, "apns-push-type": "liveactivity", "apns-topic": c.topic,
        "apns-priority": push.urgent ? "10" : "5", "content-type": "application/json",
      });
      request.setTimeout(TIMEOUT_MS, () => { request.close(); done("failed"); });
      let status = 0;
      let body = "";
      request.on("response", (headers) => { status = Number(headers[":status"]); });
      request.on("data", (chunk: Buffer) => { if (body.length < 2_000) body += chunk.toString(); });
      request.on("end", () => {
        if (status === 200) return done("ok");
        const reason = (() => { try { return (JSON.parse(body) as { reason?: string }).reason ?? ""; } catch { return ""; } })();
        if (status === 410 || reason === "BadDeviceToken" || reason === "Unregistered" || reason === "ExpiredToken") return done("gone");
        console.warn(`[perry] live activity push: Apple answered ${status} ${reason}`);
        if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") jwt = undefined;
        done("failed");
      });
      request.on("error", () => done("failed"));
      request.end(JSON.stringify({ aps: {
        timestamp: Math.floor(Date.now() / 1000), event: push.event,
        "content-state": push.content,
        ...(push.start ? { "attributes-type": "PerryChatAttributes", attributes: { chatId: push.start.chatId }, alert: push.start.alert } : {}),
        ...(push.staleAt ? { "stale-date": push.staleAt } : {}),
        ...(push.dismissAt ? { "dismissal-date": push.dismissAt } : {}),
      } }));
    } catch {
      done("failed");
    }
  });
}
