/**
 * The launcher's long-press list on Android (modules/perry-intents): the latest chats and Today's list, next to the static Ask Perry, Add a
 * to-do and Start notes of plugins/android-shortcuts. Published from the chat list the phone keeps (chats/cache.ts), and only when the
 * three newest change, so it is a few calls a day. Unpairing and the vault locking take them away (no chat's name stays on the launcher).
 */
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

type Native = {
  setRecentChats(chats: { id: string; title: string }[]): Promise<void>;
  clearRecentChats(): Promise<void>;
  openQuick(link: string): Promise<void>;
};

const native = Platform.OS === "android" ? requireOptionalNativeModule<Native>("PerryIntents") : null;
/** What was last published, so an unchanged list is not published again. */
let last = "";

export function publishRecentChats(chats: readonly { id: string; title: string; lastMessageAt: number }[]) {
  if (!native) return;
  const top = [...chats].sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, 3).map(({ id, title }) => ({ id, title }));
  const next = JSON.stringify(top);
  if (next === last) return;
  last = next;
  void native.setRecentChats(top).catch(() => { last = ""; });
}

export function clearRecentChats() {
  last = "";
  void native?.clearRecentChats().catch(() => {});
}

/**
 * For redirectSystemPath (src/app/+native-intent.tsx): perry://intent/todo and /today, as a link from another app or from voice reaches the
 * app. Android's shortcuts open the dialog directly; here the app was opened by the link, so it asks for the dialog and stays where it is.
 * `undefined`: not one of these.
 */
export function routeQuickLink(path: string, initial: boolean): string | null | undefined {
  if (!native || !/^\/?intent\/(?:todo|today)\/?(?:\?|$)/.test(path.replace(/^perry:\/\//, ""))) return undefined;
  const link = path.startsWith("perry://") ? path : `perry://${path.replace(/^\//, "")}`;
  void native.openQuick(link).catch(() => {});
  return initial ? "/" : null;
}
