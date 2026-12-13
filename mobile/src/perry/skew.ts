/**
 * Perry on the computer can be older than the app: an app built from a newer branch calls functions an older Perry
 * does not have. The server says what it can do in /api/version (phoneRecording); and when a call still reaches a
 * function the server lacks, that is recognised here and explained, instead of the server's own wording.
 */
import { BackendError } from "@/client/backend";

/** Said where a feature is not offered, and in place of the raw error when its call finds no such function. */
export const UPDATE_PERRY_TO_RECORD = "Update Perry on your computer to record meetings from your phone.";
export const UPDATE_PERRY = "Update Perry on your computer to use this.";

/** The server's answer to a call for a function it does not have: 404 "No mutation named meetings:startPhone." (server/runtime.ts). */
export const isMissingFunction = (error: unknown): boolean =>
  error instanceof BackendError && error.status === 404 && /\bno (?:public )?(?:function|query|mutation|action) named\b/i.test(error.message);

/** What to tell the owner of a failed call: the update to make when the function is missing, else `fallback`'s wording. */
export const skewMessage = (error: unknown, fallback: (error: unknown) => string, missing = UPDATE_PERRY): string =>
  isMissingFunction(error) ? missing : fallback(error);

/** What this app relies on Perry to do, by the name /api/version gives it, and what is lost without it. */
const APP_FEATURES: Record<string, string> = { phoneRecording: "recording meetings from this phone", knowledge: "reviewing what Perry knows", phoneUse: "phone access" };

/** `behind`: Perry on the computer lacks what this app relies on (update Perry). `ahead`: it can do more than this app knows (update the app). */
export type Skew = { kind: "behind"; lost: string[] } | { kind: "ahead" };

export function skewOf(version: { features: string[] }): Skew | null {
  const lost = Object.keys(APP_FEATURES).filter((name) => !version.features.includes(name)).map((name) => APP_FEATURES[name]!);
  if (lost.length) return { kind: "behind", lost };
  return version.features.some((name) => !(name in APP_FEATURES)) ? { kind: "ahead" } : null;
}
