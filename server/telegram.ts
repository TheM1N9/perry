import { TELEGRAM_COMMANDS } from "../convex/lib/commands";
import type { Runtime } from "./runtime";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Telegram, by long polling: this process asks Telegram for new updates, so no
 * public URL or webhook is needed and nothing listens on the internet for it.
 * While Perry is not running, Telegram keeps a bot's updates for 24 hours and
 * they are handled when it starts again.
 *
 * Acceptance records a per-bot receipt and queues local effects atomically.
 * Failed acceptance leaves the offset unchanged; replay finds the receipt.
 */

const api = () => (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, "");
const POLL_SECONDS = 30;
const offsetKey = (botId: string) => `telegram.offset.${botId}`;

type Update = { update_id: number } & Record<string, unknown>;
type Reply<T> = { ok: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };

const sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal })
  .catch((error) => { if (!signal.aborted) throw error; });

async function call<T>(token: string, method: string, body: object, signal?: AbortSignal): Promise<Reply<T>> {
  const response = await fetch(`${api()}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(method === "getUpdates" ? (POLL_SECONDS + 15) * 1000 : 15_000), ...(signal ? [signal] : [])]),
  });
  return await response.json() as Reply<T>;
}

/** Start polling; returns a function that stops it. */
export function pollTelegram(runtime: Runtime): () => void {
  const stop = new AbortController();
  void (async () => {
    let cleared: string | null = null;
    let botId: string | null = null;
    let quietSince = 0;
    while (!stop.signal.aborted) {
      // Armed before the read, so a token saved meanwhile still ends the wait.
      const read = new AbortController();
      const onStop = () => read.abort();
      stop.signal.addEventListener("abort", onStop, { once: true });
      const saved = runtime.whenChanged(["secrets"], 60_000, read.signal).finally(() => stop.signal.removeEventListener("abort", onStop));
      const token = await runtime.runQuery("secrets:get", { name: "TELEGRAM_BOT_TOKEN" }, { internal: true })
        .then((result) => result.value as string | null, () => undefined);
      // The read failed: no answer, asked again shortly.
      if (token === undefined) { read.abort(); await sleep(15_000, stop.signal); continue; }
      if (!token) {
        // No bot; Perry is used from the dashboard. A token saved in Settings → Telegram is picked up here, as it is saved.
        await saved;
        continue;
      }
      read.abort();
      try {
        // A bot set up for Convex had a webhook, and getUpdates refuses to run while one is set.
        if (cleared !== token) {
          const identity = await call<{ id: number }>(token, "getMe", {}, stop.signal);
          if (!identity.ok || !identity.result?.id) throw new Error("Telegram could not identify this bot.");
          botId = String(identity.result.id);
          const removed = await call<boolean>(token, "deleteWebhook", { drop_pending_updates: false }, stop.signal);
          if (!removed.ok) throw new Error(removed.description ?? "Telegram refused to remove the old webhook.");
          cleared = token;
          console.log("[perry] Telegram: polling for messages");
          // The list Telegram shows on typing "/"; a refusal or a stall costs only the menu, never the messages.
          const listed = await call<boolean>(token, "setMyCommands", { commands: TELEGRAM_COMMANDS }, AbortSignal.any([stop.signal, AbortSignal.timeout(10_000)]))
            .catch((error): Reply<boolean> => ({ ok: false, description: error instanceof Error ? error.message : String(error) }));
          if (!listed.ok) console.error(`[perry] Telegram: could not list the commands: ${listed.description ?? "refused"}`);
        }
        const key = offsetKey(botId!);
        const offset = Number(await runtime.kv.get(key) ?? 0) || undefined;
        const reply = await call<Update[]>(token, "getUpdates", {
          offset,
          timeout: POLL_SECONDS,
            allowed_updates: ["message", "edited_message", "callback_query", "message_reaction"],
        }, AbortSignal.any([stop.signal, AbortSignal.timeout((POLL_SECONDS + 15) * 1000)]));
        if (!reply.ok) {
          if (reply.error_code === 409) { cleared = null; continue; }
          if (reply.error_code === 401 || reply.error_code === 404) {
            // A token Telegram does not know; wait for a new one rather than hammer it.
            if (Date.now() - quietSince > 600_000) console.error(`[perry] Telegram: ${reply.description ?? "the bot token was refused"}`);
            quietSince = Date.now();
            await sleep(60_000, stop.signal);
            continue;
          }
          await sleep(Math.max(reply.parameters?.retry_after ?? 5, 1) * 1000, stop.signal);
          continue;
        }
        for (const update of reply.result ?? []) {
          if (stop.signal.aborted) break;
          const current = await runtime.runQuery("secrets:get", { name: "TELEGRAM_BOT_TOKEN" }, { internal: true });
          if (current.value !== token) break;
          await runtime.runMutation("ingest:acceptTelegram", { botId: botId!, update }, { internal: true });
          await runtime.kv.set(key, String(update.update_id + 1));
        }
      } catch (error) {
        if (stop.signal.aborted) break;
        console.error(`[perry] Telegram: ${error instanceof Error ? error.message : String(error)}; trying again shortly`);
        await sleep(10_000, stop.signal);
      }
    }
  })();
  return () => stop.abort();
}
