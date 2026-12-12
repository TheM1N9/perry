/**
 * What a chat's engine session has been told of the owner's memory
 * (conversations.recallDigest): a digest of About me and of each pinned
 * section, so a turn sends only what changed (memories.context).
 *
 * It is kept with the chat, not in the runner, and holds for one engine
 * session on one model. A turn records the session it was prepared against
 * (`base`, none for a fresh one, which is sent everything); when it finishes,
 * the digests are the chat's only if the turn ran in that session, or started
 * the one it ran in. A session lost and replaced mid-turn, a compaction, a new
 * chat, another engine or another model: none of it holds, and the next turn
 * is sent everything again. A digest in an older shape (one hash for the whole
 * block) is not understood, and means the same.
 */

/** The digests a turn carries: what it was prepared against, and what it sends. */
type Prepared = { v: 1; base: string | null; on: string; told: Record<string, string> };
/** The digests a chat keeps: the session they hold for. */
type Kept = { v: 1; session: string; on: string; told: Record<string, string> };

/** Digest of the assistant’s name and personality in this engine session. */
export const IDENTITY_KEY = "(assistant identity)";
/** Digest of About me, kept apart from the individual pinned sections. */
export const ABOUT_KEY = "(about me)";

/** The engine and model a session's digests hold for. */
export const toldOn = (engine: string | undefined, model: string | undefined) => `${engine ?? ""}:${model ?? ""}`;

function parse<T extends { v: 1; on: string; told: Record<string, string> }>(text: string | undefined): T | undefined {
  if (!text?.startsWith("{")) return undefined;
  try {
    const value = JSON.parse(text) as T;
    return value?.v === 1 && typeof value.on === "string" && value.told && typeof value.told === "object" ? value : undefined;
  } catch { return undefined; /* not ours: treated as nothing told */ }
}

/** What the chat's session `cursor` on `on` has been told, or nothing (send everything). */
export function toldBefore(kept: string | undefined, cursor: string | undefined, on: string): Record<string, string> | undefined {
  const value = parse<Kept>(kept);
  return value && cursor && value.session === cursor && value.on === on ? value.told : undefined;
}

/** A turn's digests, prepared against the session `base` (none: a fresh session, told everything). */
export const preparedDigest = (base: string | undefined, on: string, told: Record<string, string>) =>
  JSON.stringify({ v: 1, base: base ?? null, on, told } satisfies Prepared);

/**
 * What the chat keeps once the turn finished in `session`: its digests, if
 * that is the session it was prepared against, or a fresh one it started;
 * otherwise nothing, so the next turn is told everything.
 */
export function keptDigest(prepared: string | undefined, session: string | undefined): string | undefined {
  const value = parse<Prepared>(prepared);
  if (!value || !session || (value.base !== null && value.base !== session)) return undefined;
  return JSON.stringify({ v: 1, session, on: value.on, told: value.told } satisfies Kept);
}
