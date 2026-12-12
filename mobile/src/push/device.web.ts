/**
 * For checking the app in a browser (Expo's web target) only, as
 * perry/store.web.ts is: a browser gets no push from Perry. A check can stand
 * in for the phone by setting `window.__perryPhone` before the app loads, then
 * tap a notification with `window.__perryPhone.tap(...)`. The app ships to iOS
 * and Android, which use device.ts.
 */
import { PushUnavailable, type Permission, type Presented, type Tap } from "./types";

type Phone = {
  permission?: Permission;
  /** The Expo push token the phone would give; without one it has none to give. */
  token?: string;
  presented?: Presented[];
  /** The tap that opened the app, if one did. */
  launched?: Tap;
  /** Opens as on a phone: where it was, or on New chat. Without it the browser's address says where to open. */
  opens?: boolean;
  tap?: (tap: Tap) => void;
};

const phone = () => (globalThis as { __perryPhone?: Phone }).__perryPhone;

export const setup = async () => {};

export const showInForeground = (): (() => void) => () => {};

export const permission = async (): Promise<Permission> => phone()?.permission ?? "denied";

export async function requestPermission(): Promise<Permission> {
  const stand = phone();
  if (stand) stand.permission = "granted";
  return permission();
}

const BROWSER = "This build of the app can't receive them: a browser is not a phone.";

/** A stand-in phone with no token to give is a build that can't have one, as an iPhone app built without push is. */
export const unavailable = (): string | null => phone()?.token ? null : BROWSER;

export async function pushToken(): Promise<string> {
  const token = phone()?.token;
  if (!token) throw new PushUnavailable(BROWSER);
  return token;
}

export function onTap(listener: (tap: Tap) => void): () => void {
  const stand = phone();
  if (!stand) return () => {};
  stand.tap = listener;
  const launched = stand.launched;
  delete stand.launched;
  if (launched) listener(launched);
  return () => { if (stand.tap === listener) delete stand.tap; };
}

export const onTokenChange = (_listener: () => void) => () => {};

export const presented = async (): Promise<Presented[]> => [...phone()?.presented ?? []];

export async function dismiss(id: string): Promise<void> {
  const stand = phone();
  if (stand) stand.presented = stand.presented?.filter((notification) => notification.id !== id);
}

export const tapPending = () => Boolean(phone()?.launched);

export const opensOnItsOwn = () => Boolean(phone()?.opens);
