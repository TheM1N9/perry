/** The phone's side of push, through expo-notifications. */
import { isRunningInExpoGo } from "expo";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { APPROVAL_CATEGORY, APPROVE, CHANNELS, DENY, DONE, SNOOZE, SNOOZE_MINUTES, TODO_CATEGORY } from "./payload";
import { PushUnavailable, type Permission, type Presented, type Tap } from "./types";

/** On a simulator iOS may never answer the request for a token. */
const TOKEN_TIMEOUT_MS = 30_000;

/** Expo Go on Android has had no remote push since SDK 53, and the library throws when asked for it. */
const expoGoAndroid = () => Platform.OS === "android" && isRunningInExpoGo();

const IMPORTANCE = {
  high: Notifications.AndroidImportance.HIGH,
  default: Notifications.AndroidImportance.DEFAULT,
  low: Notifications.AndroidImportance.LOW,
} as const;

// Set as this module loads, not when the provider mounts: a push in that gap would be dropped while the app is in front.
const showBanner = async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false });
Notifications.setNotificationHandler({ handleNotification: showBanner });

/**
 * Android's push is Perry's own data-only FCM message (server/fcm.ts), shown by expo-notifications' service itself while the app is
 * in the background, and never while it is in front: its handler is not asked about a data-only message, "for consistency with iOS"
 * (NotificationsHandler.kt), where it is a silent push. So an approval, a question or a due to-do arriving with Perry open was dropped.
 * The iPhone shows a banner for them (the handler above); this shows the same here, as a local notification of the same channel, tag
 * (so a newer one replaces it), buttons and data. Call the returned function to stop.
 */
export function showInForeground(): () => void {
  if (Platform.OS !== "android" || expoGoAndroid()) return () => {};
  const subscription = Notifications.addNotificationReceivedListener((notification) => {
    const { trigger, content, identifier } = notification.request;
    // A local notification (this one, once shown) comes back here: only a push from Firebase, with no notification of its own, is meant.
    const message = trigger && "type" in trigger && trigger.type === "push" ? (trigger as { remoteMessage?: { notification?: unknown; data?: Record<string, string> } }).remoteMessage : undefined;
    if (!message || message.notification) return;
    const raw = message.data ?? {};
    // An activity update for the chat's own notification has no words: it is not one to show.
    if (!content.title && !content.body) return;
    void Notifications.scheduleNotificationAsync({
      identifier: raw.tag || identifier,
      content: {
        title: content.title ?? undefined,
        body: content.body ?? undefined,
        data: content.data,
        ...(raw.categoryId ? { categoryIdentifier: raw.categoryId } : {}),
        sound: false,
      },
      trigger: { channelId: raw.channelId || "default" },
    }).catch(() => {});
  });
  return () => subscription.remove();
}

/** The channels Android needs before it will ask (one for each kind of notification), and the buttons an approval's notification gets. */
export async function setup(): Promise<void> {
  Notifications.setNotificationHandler({ handleNotification: showBanner });
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("default", { name: "Perry", importance: Notifications.AndroidImportance.HIGH });
    // Set again each start, which changes nothing the owner chose in the phone's settings (Android keeps those).
    await Promise.all(CHANNELS.map(({ id, name, importance }) => Notifications.setNotificationChannelAsync(id, { name, importance: IMPORTANCE[importance] })));
  }
  // The buttons open the app, which is what can answer: it holds the key and knows the server.
  await Notifications.setNotificationCategoryAsync(APPROVAL_CATEGORY, [
    { identifier: APPROVE, buttonTitle: "Approve", options: { opensAppToForeground: true, isAuthenticationRequired: true } },
    { identifier: DENY, buttonTitle: "Deny", options: { opensAppToForeground: true, isDestructive: true } },
  ]);
  // A due to-do's too: the same, the app doing the asking of Perry once it is open.
  await Notifications.setNotificationCategoryAsync(TODO_CATEGORY, [
    { identifier: DONE, buttonTitle: "Done", options: { opensAppToForeground: true } },
    { identifier: SNOOZE, buttonTitle: `Snooze ${SNOOZE_MINUTES === 60 ? "1 hour" : `${SNOOZE_MINUTES} min`}`, options: { opensAppToForeground: true } },
  ]);
}

function permissionOf(status: Notifications.NotificationPermissionsStatus): Permission {
  if (status.granted || status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL) return "granted";
  return status.canAskAgain && status.status === "undetermined" ? "undetermined" : "denied";
}

export const permission = async () => permissionOf(await Notifications.getPermissionsAsync());

export const requestPermission = async () => permissionOf(await Notifications.requestPermissionsAsync());

const APPLE = "This build of the app can't receive them: on iPhone, push needs a paid Apple Developer account.";

const NO_FIREBASE = "This build of the app was made without Firebase, which Android needs for push notifications.";

const projectId = (): unknown => Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;

/**
 * Why this build or phone can never have a push token, known without asking: then the app neither asks for
 * permission nor registers, and Settings says why (E43). Null when it may have one.
 */
export function unavailable(): string | null {
  if (expoGoAndroid()) return "Expo Go on Android can't receive push notifications. A development build of the app can.";
  // Built with PERRY_IOS_PUSH=off (app.config.ts), for an Apple account that isn't paid. Android is unaffected.
  if (Platform.OS === "ios" && Constants.expoConfig?.extra?.iosPush === false) return APPLE;
  // Android is sent to by Perry through Firebase itself (server/fcm.ts): no Expo project, only the Firebase config the build was made with (app.config.ts).
  if (Platform.OS === "android") return Constants.expoConfig?.extra?.androidPush === false ? NO_FIREBASE : null;
  const id = projectId();
  // A build made without an Expo project id (mobile/README.md says how to give it one): said plainly, never the how.
  if (typeof id !== "string" || !id) return "This build of the app can't receive them.";
  return null;
}

/** This phone's push token: Firebase's own on Android, which Perry sends to directly, else Expo's. PushUnavailable when this build or phone cannot have one. */
export async function pushToken(): Promise<string> {
  const reason = unavailable();
  if (reason) throw new PushUnavailable(reason);
  const id = projectId() as string;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const token = await Promise.race([
      Platform.OS === "android" ? Notifications.getDevicePushTokenAsync() : Notifications.getExpoPushTokenAsync({ projectId: id }),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("The phone did not answer with a push token.")), TOKEN_TIMEOUT_MS); }),
    ]);
    if (typeof token.data !== "string") throw new Error("The phone gave a push token in a form Perry doesn't know.");
    return token.data;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // An iPhone build signed without a paid Apple Developer account has no push entitlement.
    if (/aps-environment/i.test(message)) throw new PushUnavailable(APPLE);
    // An Android build made without Firebase (mobile/README.md says how to add it).
    if (/FirebaseApp|FCM|google-services/i.test(message)) throw new PushUnavailable(NO_FIREBASE);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The response last passed on, so the one that opened the app is not handled twice. */
let handled = "";

function tapOf({ actionIdentifier, notification }: Notifications.NotificationResponse): Tap {
  const action = actionIdentifier === APPROVE ? "approve" : actionIdentifier === DENY ? "deny" : actionIdentifier === DONE ? "done" : actionIdentifier === SNOOZE ? "snooze" : "open";
  return { id: notification.request.identifier, action, data: notification.request.content.data };
}

/** Every tap on a notification or its buttons, starting with the one that opened the app. */
export function onTap(listener: (tap: Tap) => void): () => void {
  const deliver = (response: Notifications.NotificationResponse) => {
    const seen = `${response.notification.request.identifier}\n${response.actionIdentifier}\n${response.notification.date}`;
    if (seen === handled) return;
    handled = seen;
    Notifications.clearLastNotificationResponse();
    listener(tapOf(response));
  };
  const subscription = Notifications.addNotificationResponseReceivedListener(deliver);
  const launched = Notifications.getLastNotificationResponse();
  if (launched) deliver(launched);
  return () => subscription.remove();
}

/** The phone's push service may replace its token while the app runs. */
export function onTokenChange(listener: () => void): () => void {
  if (expoGoAndroid()) return () => {};
  const subscription = Notifications.addPushTokenListener(listener);
  return () => subscription.remove();
}

/** What is in the notification list now. */
export async function presented(): Promise<Presented[]> {
  return (await Notifications.getPresentedNotificationsAsync()).map((notification) => ({ id: notification.request.identifier, data: notification.request.content.data }));
}

export const dismiss = (id: string) => Notifications.dismissNotificationAsync(id);

/** The app has no address bar: it opens where it was, or on New chat (perry/place.tsx). */
export const opensOnItsOwn = () => true;

/** The app was opened by a tap that onTap has yet to pass on. */
export const tapPending = () => Notifications.getLastNotificationResponse() !== null;
