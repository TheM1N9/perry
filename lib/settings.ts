/**
 * Settings' sections, each at /settings/<slug>, in the groups its nav shows
 * them in. Read on the server for the routes and their titles, and in the
 * browser for the nav and the phone's switcher.
 */
export const SETTINGS_GROUPS = [
  { label: "General", sections: [
    { slug: "general", label: "General" },
    { slug: "privacy", label: "Privacy" },
    { slug: "engines", label: "Engines" },
    { slug: "devices", label: "Devices" },
  ] },
  { label: "You", sections: [
    { slug: "knowledge", label: "What Perry knows about you" },
    { slug: "people", label: "People" },
    { slug: "writing", label: "How you write & like answers" },
    { slug: "rhythm", label: "Your rhythm" },
  ] },
  { label: "Perry", sections: [
    { slug: "chats", label: "Chats" },
    { slug: "meetings", label: "Meetings" },
    { slug: "notifications", label: "Notifications" },
    { slug: "desktop-pet", label: "Desktop pet" },
  ] },
  { label: "Connections", sections: [
    { slug: "composio", label: "Connected apps" },
    { slug: "telegram", label: "Telegram" },
    { slug: "whatsapp", label: "WhatsApp" },
  ] },
  { label: "Security", sections: [
    { slug: "access", label: "Approvals" },
    { slug: "logins", label: "Logins & secrets" },
    { slug: "security", label: "Dashboard key" },
  ] },
  { label: "System", sections: [{ slug: "internet", label: "Internet" }, { slug: "activity", label: "Activity log" }] },
] as const;

export type SettingsSection = (typeof SETTINGS_GROUPS)[number]["sections"][number]["slug"];

export const SETTINGS_SECTIONS: ReadonlyArray<{ slug: SettingsSection; label: string; group: string }> =
  SETTINGS_GROUPS.flatMap((group) => group.sections.map((section) => ({ ...section, group: group.label })));

/**
 * The sections the nav folds under Advanced (Hick's law: the everyday ones first). Search, the palette and a
 * link still reach them, and the fold opens by itself on one of them.
 */
export const ADVANCED_SECTIONS: ReadonlySet<SettingsSection> = new Set(["security", "internet", "activity"]);

/**
 * What each section holds, by the title its block shows (a section's, or one setting's name), with the words someone might look for it by, for
 * Settings' search and the ⌘K palette. `find` is that title: /settings/<section>?find=<title> scrolls to it. `label` names
 * something inside the block that people look for by a name of its own.
 */
export const SETTINGS_ITEMS: ReadonlyArray<{ section: SettingsSection; find: string; label?: string; words: string }> = [
  { section: "general", find: "Export your data", words: "download archive backup zip json markdown" },
  { section: "knowledge", find: "Memories", words: "personalization profile forget people rhythm preferences vocabulary style rules" },
  { section: "knowledge", find: "Outside reports", label: "File progress updates", words: "brain checkpoints journal journey uploads approve rules unverified imported references" },
  { section: "general", find: "Assistant", words: "name persona personality voice who perry is" },
  { section: "general", find: "Theme", words: "appearance theme dark light mode colours font text size" },
  { section: "privacy", find: "Keep computer-use screenshots", words: "desktop privacy screen capture retention pin images 24 hours" },
  { section: "privacy", find: "Share usage diagnostics", words: "privacy analytics usage data tracking" },
  { section: "general", find: "Archive unused memories", words: "memory archive forget old memories brain" },
  { section: "general", find: "Updates", words: "update version upgrade reload" },
  { section: "engines", find: "Default engine", words: "model claude codex grok gemini antigravity default" },
  { section: "engines", find: "Engines", words: "sign in log in subscription chatgpt claude codex grok gemini install update" },
  { section: "engines", find: "Engines", label: "Usage and limits", words: "your plans quota spend reset left percent engines" },
  { section: "engines", find: "What Perry used this week", words: "perry's share usage tokens replies spend what used the most" },
  { section: "devices", find: "Paired devices", words: "pair phone qr code desktop app iphone android remove" },
  { section: "devices", find: "Connected computers", words: "computers runner machine connect revoke" },
  { section: "devices", find: "Sync", words: "sync computers copy main computer" },
  { section: "access", find: "Access for new chats", words: "permissions full access ask approve" },
  { section: "access", find: "Desktop countdown", words: "approval rules pet sensitive send delete cancel pause delay seconds" },
  { section: "access", find: "Always allowed", words: "rules approvals learned manual revoke always allow telegram" },
  { section: "access", find: "Recent requests", words: "approvals history answered declined" },
  { section: "chats", find: "Prompt suggestions", words: "suggest my next message follow-up autocomplete tab" },
  { section: "chats", find: "Settled chats", words: "settle auto-settle archive done tidy delete old chats retention keep clean up" },
  { section: "rhythm", find: "Work hours", words: "learn personalization schedule start stop brief reset" },
  { section: "writing", find: "Answer preferences", words: "tone format language length units engine model bullets" },
  { section: "writing", find: "Writing style", words: "email sent mail drafts replies follow-ups" },
  { section: "writing", find: "Vocabulary", words: "speech whisper names jargon dictation" },
  { section: "notifications", find: "Weekly recap", words: "last week summary time saved brief notifications" },
  { section: "notifications", find: "Quiet hours", words: "notifications proactive reminders messages do not disturb" },
  { section: "notifications", find: "Daily limit", words: "notifications proactive messages how many per day" },
  { section: "notifications", find: "Deliver to", words: "delivery app telegram whatsapp phone push where messages go" },
  { section: "telegram", find: "Bot", words: "telegram bot token pair" },
  { section: "whatsapp", find: "WhatsApp", words: "whatsapp link qr number" },
  { section: "people", find: "On WhatsApp and Telegram", words: "people contacts guests block allow share whatsapp telegram" },
  { section: "people", find: "People you know", words: "people contacts learn mail calendar meetings merge forget" },
  { section: "meetings", find: "Meetings", words: "heads-ups notice calls microphone notes engine" },
  { section: "meetings", find: "Who said what", words: "speakers voices remember names" },
  { section: "meetings", find: "Note templates", words: "meeting notes layout template" },
  { section: "desktop-pet", find: "Desktop pet", words: "pet platypus theme power on off" },
  { section: "desktop-pet", find: "Screen position", words: "corner place drag move where perry sits" },
  { section: "desktop-pet", find: "Seasonal outfits", words: "look scarf hat accessories holidays new year" },
  { section: "desktop-pet", find: "Reactions", words: "cheer tasks to-dos meetings hat tip sleep" },
  { section: "desktop-pet", find: "Voice", words: "talk microphone sounds listening dictation send" },
  { section: "meetings", find: "Transcription", words: "voice speech language talk" },
  { section: "desktop-pet", find: "Keyboard shortcuts", words: "shortcuts hotkeys keys talk dictate search new chat" },
  { section: "logins", find: "Saved logins", words: "passwords secrets api keys logins credentials" },
  { section: "security", find: "Dashboard key", words: "key password unlock" },
  { section: "security", find: "Rotate key", words: "rotate change key sign out everywhere" },
  { section: "security", find: "This browser", words: "browser session sign out lock" },
  { section: "composio", find: "Composio", words: "composio api key connectors connected apps accounts gmail slack calendar" },
  { section: "internet", find: "Sources", words: "internet web search browse proxy" },
  { section: "activity", find: "Activity log", words: "log history audit events" },
];

/** Sections and blocks matching `query`, best first: a title starting with it, then one holding it, then its words. */
export function searchSettings(query: string): Array<{ section: SettingsSection; label: string; find?: string; group: string }> {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const terms = needle.split(/\s+/);
  const scored: Array<{ score: number; hit: { section: SettingsSection; label: string; find?: string; group: string } }> = [];
  for (const section of SETTINGS_SECTIONS) {
    const label = section.label.toLocaleLowerCase();
    if (label.startsWith(needle)) scored.push({ score: 0, hit: { section: section.slug, label: section.label, group: section.group } });
    else if (label.includes(needle)) scored.push({ score: 1, hit: { section: section.slug, label: section.label, group: section.group } });
  }
  for (const item of SETTINGS_ITEMS) {
    const sectionLabel = SETTINGS_SECTIONS.find((section) => section.slug === item.section)!.label;
    const name = item.label ?? item.find;
    const title = name.toLocaleLowerCase();
    const text = `${title} ${item.words}`;
    const score = title.startsWith(needle) ? 0.5 : title.includes(needle) ? 1.5 : terms.every((term) => text.includes(term)) ? 2 : -1;
    if (score < 0 || (name === sectionLabel && scored.some((entry) => entry.hit.section === item.section && !entry.hit.find))) continue;
    scored.push({ score, hit: { section: item.section, label: name, find: item.find, group: sectionLabel } });
  }
  return scored.sort((a, b) => a.score - b.score).map((entry) => entry.hit);
}

/** Where a hit opens: its section, scrolled to its block. */
export const settingsHref = (hit: { section: SettingsSection; find?: string }) =>
  `/settings/${hit.section}${hit.find ? `?find=${encodeURIComponent(hit.find)}` : ""}`;

export const isSettingsSection = (value: string): value is SettingsSection => SETTINGS_SECTIONS.some((section) => section.slug === value);

/** Where each service key is entered now: beside the thing it unlocks. */
export const KEY_HOMES: Record<string, string> = {
  TELEGRAM_BOT_TOKEN: "/settings/telegram",
  COMPOSIO_API_KEY: "/settings/composio",
  GEMINI_API_KEY: "/settings/engines",
};

/**
 * Where each of the old Settings tabs (/settings?tab=…) went, for proxy.ts.
 * Keys has no one home: a link naming its key (&key=) goes to that key, and
 * the rest to Logins & secrets, the most of what that tab held.
 */
export function oldSettingsTab(tab?: string, key?: string): string {
  if (tab === "keys" && key && KEY_HOMES[key]) return KEY_HOMES[key];
  const moved: Record<string, string> = {
    general: "/settings/general",
    usage: "/settings/engines?find=Engines",
    keys: "/settings/logins",
    people: "/settings/people",
    shortcuts: "/settings/desktop-pet?find=Keyboard%20shortcuts",
    telegram: "/settings/telegram",
    whatsapp: "/settings/whatsapp",
  };
  return (tab && moved[tab]) || "/settings/general";
}
