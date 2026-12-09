/**
 * Keyboard shortcuts the owner can change, in the dashboard's Settings → Desktop pet.
 * Pure functions with no server imports: the dashboard, the desktop pet's page
 * and the backend all use them.
 *
 * A shortcut is written as an Electron accelerator ("CommandOrControl+Shift+Space"),
 * the one form both the browser and the pet's global hotkey (pet/voice.js)
 * understand. CommandOrControl is ⌘ on a Mac and Ctrl elsewhere.
 */

export const SHORTCUTS = {
  listen: {
    label: "Start or stop Notetaker",
    description: "Start or stop meeting notes from the Perry desktop app, with or without the pet.",
    default: "CommandOrControl+Shift+L",
    global: true,
  },
  talk: {
    label: "Talk to Perry",
    description: "Anywhere, with the desktop pet on: hold, speak, let go.",
    default: "CommandOrControl+Shift+Space",
    global: true,
  },
  desktopTalk: {
    label: "Hold to talk (desktop app)",
    description: "Anywhere, with the Perry desktop app open: hold, speak, let go. What you said goes to the chat open in its window, or a new one. Its tray menu says if the keys don't work there.",
    default: "Control+Alt+Space",
    global: true,
  },
  paste: {
    label: "Paste what you last said",
    description: "Anywhere, with the desktop pet on: what you last said to him goes into the app you're in.",
    default: "CommandOrControl+Alt+Shift+V",
    global: true,
  },
  look: {
    label: "Show Perry the screen",
    description: "Anywhere, with the desktop pet on: the window you're in goes to his chat.",
    default: "CommandOrControl+Alt+Shift+Space",
    global: true,
  },
  riffTalk: {
    label: "Dictate in Riff",
    description: "In a Riff document: hold, speak, let go. Tap to keep listening.",
    default: "Alt+M",
    global: false,
  },
  palette: {
    label: "Search and commands",
    description: "Chats, pages and actions.",
    default: "CommandOrControl+K",
    global: false,
  },
  newChat: {
    label: "New chat",
    description: "",
    default: "CommandOrControl+Shift+O",
    global: false,
  },
  // T3 Code's thread.settle key: settle the open chat and go to the next one, or bring a settled one back.
  settle: {
    label: "Settle chat",
    description: "Settle the open chat and go to the next, or unsettle a settled one.",
    default: "CommandOrControl+Shift+S",
    global: false,
  },
  // T3 Code's panel keys, less the ones a browser keeps for itself (⌘T, ⌘W, ⌘⇧B).
  chatPanel: {
    label: "Chat panel",
    description: "Show or hide the panel beside a chat.",
    default: "CommandOrControl+Alt+B",
    global: false,
  },
  panelSurface: {
    label: "Open in the chat panel",
    description: "Details, Files, Browser or Work: press its letter next.",
    default: "CommandOrControl+Alt+N",
    global: false,
  },
} as const;

export type ShortcutId = keyof typeof SHORTCUTS;
export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[];
export type Shortcuts = Record<ShortcutId, string>;

const MODIFIERS = ["CommandOrControl", "Control", "Alt", "Shift", "Super"] as const;
type Modifier = (typeof MODIFIERS)[number];

/** Keys by KeyboardEvent.code, which is where the key is rather than what the layout prints on it. */
const KEYS: Record<string, string> = {
  Space: "Space", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Enter: "Enter",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  Semicolon: ";", Equal: "=", Comma: ",", Minus: "-", Period: ".", Slash: "/", Backquote: "`",
  BracketLeft: "[", Backslash: "\\", BracketRight: "]", Quote: "'",
};
const FUNCTION_KEY = /^F([1-9]|1[0-9]|2[0-4])$/;

function keyOf(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (FUNCTION_KEY.test(code)) return code;
  return KEYS[code] ?? null;
}

type Parsed = { modifiers: Set<Modifier>; key: string };

function parse(accelerator: string): Parsed | null {
  const parts = accelerator.split("+");
  // "+" itself is not offered, so a trailing empty part is a malformed string.
  const key = parts.pop();
  if (!key) return null;
  const modifiers = new Set<Modifier>();
  for (const part of parts) {
    if (!(MODIFIERS as readonly string[]).includes(part) || modifiers.has(part as Modifier)) return null;
    modifiers.add(part as Modifier);
  }
  const known = FUNCTION_KEY.test(key) || /^[A-Z0-9]$/.test(key) || Object.values(KEYS).includes(key);
  return known ? { modifiers, key } : null;
}

/**
 * Why a shortcut cannot be used, or null when it can. A key needs a modifier
 * with it, except the function keys, or typing would set it off; and Shift
 * alone is still typing.
 */
export function problemWith(accelerator: string): string | null {
  const parsed = parse(accelerator);
  if (!parsed) return "That is not a key combination Perry knows.";
  if (FUNCTION_KEY.test(parsed.key)) return null;
  const others = [...parsed.modifiers].filter((modifier) => modifier !== "Shift");
  if (!others.length) return "Hold Ctrl, Alt or ⌘ with it, so it doesn't go off while you type.";
  return null;
}

/** What a key press makes, or null while only modifiers are down. */
export function fromEvent(event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, mac: boolean): string | null {
  const key = keyOf(event.code);
  if (!key) return null;
  const parts: string[] = [];
  // The platform's own command key is CommandOrControl, so a shortcut set on one computer means the same on the other.
  if (mac ? event.metaKey : event.ctrlKey) parts.push("CommandOrControl");
  if (mac && event.ctrlKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (!mac && event.metaKey) parts.push("Super");
  return [...parts, key].join("+");
}

/** Whether a key press is this shortcut. */
export function matches(event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, accelerator: string, mac: boolean): boolean {
  return fromEvent(event, mac) === accelerator;
}

const MAC_SYMBOL: Record<string, string> = { CommandOrControl: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧", Super: "⌘" };
const MAC_ORDER = ["Control", "Alt", "Shift", "CommandOrControl", "Super"];
const NAME: Record<string, string> = { CommandOrControl: "Ctrl", Control: "Ctrl", Alt: "Alt", Shift: "Shift", Super: "Win" };

/** How a shortcut reads on this computer: "⇧⌘Space" on a Mac, ["Ctrl", "Shift", "Space"] elsewhere. */
export function keysOf(accelerator: string, mac: boolean): string[] {
  const parsed = parse(accelerator);
  if (!parsed) return [accelerator];
  const key = parsed.key === "Up" ? "↑" : parsed.key === "Down" ? "↓" : parsed.key === "Left" ? "←" : parsed.key === "Right" ? "→" : parsed.key;
  if (mac) return [...MAC_ORDER.filter((modifier) => parsed.modifiers.has(modifier as Modifier)).map((modifier) => MAC_SYMBOL[modifier]), key];
  return [...[...parsed.modifiers].map((modifier) => NAME[modifier]), key];
}

export function describe(accelerator: string, mac: boolean): string {
  return keysOf(accelerator, mac).join(mac ? "" : "+");
}

/**
 * Why the Talk keys can only be tapped, as the desktop pet reports it
 * (pet/voice.js, hold()): holding needs his window to hear the keys come up.
 * Null while holding works, or from a pet that does not say.
 */
export function holdProblem(hold: string | null | undefined): string | null {
  if (hold === "access") return "Holding them needs Accessibility for Perry: in System Settings → Privacy & Security → Accessibility, turn on Electron (his window).";
  if (hold) return "Holding them doesn't work on this computer: his window can't hear keys come up here.";
  return null;
}

/** The shortcuts in force: the owner's, where set, over the defaults. */
export function resolve(saved: Partial<Record<string, string>> | undefined): Shortcuts {
  return Object.fromEntries(SHORTCUT_IDS.map((id) => [id, saved?.[id] ?? SHORTCUTS[id].default])) as Shortcuts;
}
