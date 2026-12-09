/**
 * Plain words for what the owner reads on the Board, Needs you and the phone: a text cut on a word with an ellipsis
 * (never mid-word), a question pulled out of a status report, a connector's tool name as the owner would say it, and
 * the tells of text the owner should not have to read (internal ids, paths, JSON, agent jargon, words run together).
 * Pure functions with no server imports, shared by convex/, the dashboard and the phone.
 */

/** A text no longer than `max`, cut at the last word that fits, with an ellipsis; whole when it fits. */
export function clip(text: string | undefined, max: number): string {
  const flat = (text ?? "").trim();
  if (flat.length <= max) return flat;
  const room = flat.slice(0, Math.max(1, max - 1));
  // The last space far enough in to keep most of it; a single unbroken run is cut where it must be.
  const space = room.search(/\s\S*$/);
  const cut = space > max * 0.5 ? room.slice(0, space) : room;
  return `${cut.replace(/[\s,;:.\-–—]+$/, "")}…`;
}

/**
 * The chat's hidden notes (`<!-- … -->`) out, each replaced by `gap`; an unclosed one takes the rest. The search
 * resumes just before each cut, so pieces that join into a new note are taken out too, and none is left.
 */
export function withoutNotes(text: string, gap = ""): string {
  let out = text;
  for (let open = out.indexOf("<!--"); open >= 0; open = out.indexOf("<!--", Math.max(0, open - 3))) {
    const close = out.indexOf("-->", open + 4);
    out = out.slice(0, open) + gap + (close < 0 ? "" : out.slice(close + 3));
  }
  return out;
}

/** Markdown's marks, a link's address and the chat's hidden attachment notes, out of a line meant to be read. */
export function plainLine(text: string): string {
  return withoutNotes(text, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s*(?:(?:#+|[-*>]|\d+\.)\s+|[•▪◦]\s*)/, "")
    .replace(/\s+/g, " ")
    .trim();
}

const APPS: Record<string, string> = {
  GMAIL: "Gmail", GOOGLECALENDAR: "Google Calendar", GOOGLEDRIVE: "Google Drive", GOOGLEDOCS: "Google Docs", GOOGLESHEETS: "Google Sheets",
  GOOGLESUPER: "Google", GOOGLESLIDES: "Google Slides", OUTLOOK: "Outlook", GITHUB: "GitHub", SLACK: "Slack", NOTION: "Notion", LINEAR: "Linear",
  TWITTER: "X", YOUTUBE: "YouTube", INSTAGRAM: "Instagram", LINKEDIN: "LinkedIn", WHATSAPP: "WhatsApp", TELEGRAM: "Telegram", DISCORD: "Discord",
  DROPBOX: "Dropbox", TRELLO: "Trello", ASANA: "Asana", JIRA: "Jira", HUBSPOT: "HubSpot", STRIPE: "Stripe", SHOPIFY: "Shopify", CALENDLY: "Calendly",
  ZOOM: "Zoom", FIGMA: "Figma", AIRTABLE: "Airtable", SALESFORCE: "Salesforce", REDDIT: "Reddit", SPOTIFY: "Spotify",
};
/** What a Google or mail tool acts on, as the owner calls it. */
const THINGS: Record<string, string> = {
  DOCUMENT: "a Google Doc", DOC: "a Google Doc", SPREADSHEET: "a Google Sheet", SHEET: "a Google Sheet", PRESENTATION: "a Google Slides deck",
  EVENT: "a calendar event", EMAIL: "an email", MESSAGE: "a message", DRAFT: "a draft", FILE: "a file", FOLDER: "a folder", ISSUE: "an issue",
  PAGE: "a page", COMMENT: "a comment", CONTACT: "a contact", TASK: "a task", POST: "a post", VIDEO: "a video", REPLY: "a reply",
};
const VERBS = new Set(["CREATE", "UPDATE", "DELETE", "SEND", "ADD", "REMOVE", "MOVE", "COPY", "SHARE", "UPLOAD", "POST", "REPLY", "EDIT", "RENAME",
  "FETCH", "GET", "LIST", "SEARCH", "READ", "INSERT", "APPEND", "PUBLISH", "SCHEDULE", "CANCEL", "ARCHIVE", "INVITE", "BOOK", "BUY", "PAY", "RUN"]);
const FILLER = new Set(["EXISTING", "NEW", "A", "AN", "THE", "BY", "ID", "IDS", "V2", "V3", "WITH", "FROM", "TO", "IN", "FOR", "OF", "MANY", "ONE", "SINGLE"]);

/** A connector tool's name the way the owner says it: GOOGLESUPER_UPDATE_EXISTING_DOCUMENT is "update a Google Doc". */
export function plainAction(slug: string): string {
  const parts = slug.toUpperCase().split("_").filter(Boolean);
  const app = APPS[parts[0] ?? ""] ?? (parts[0] ? parts[0].charAt(0) + parts[0].slice(1).toLowerCase() : "an app");
  const rest = parts.slice(1);
  const verb = rest.find((part) => VERBS.has(part));
  const objects = rest.filter((part) => part !== verb && !FILLER.has(part));
  const thing = [...objects].reverse().map((part) => THINGS[part.replace(/S$/, "")] ?? THINGS[part]).find(Boolean);
  const words = (verb ?? "use").toLowerCase();
  if (thing && (thing.includes("Google") ? app.startsWith("Google") : true)) return `${words} ${thing}${thing.includes("Google") ? "" : ` in ${app}`}`;
  const object = objects.map((part) => part.toLowerCase()).join(" ");
  return object ? `${words} ${object} in ${app}` : `${words} ${app}`;
}

/** A connector tool's name anywhere in a text: two or more capitalised words joined by underscores. */
const SLUG = /\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+){1,}\b/g;
/** An internal id: a long run of lowercase letters and digits with digits in it (Convex ids, hashes, tokens). */
const ID = /\b(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{16,}\b/g;
/** A link, without the punctuation that ends its sentence ("…at https://x.test/a?" keeps its question mark). */
const URL_RE = /\bhttps?:\/\/\S+?(?=[.,;:!?)]*(?:\s|$))/g;
/**
 * A path: one that starts with a slash, `~/` or `./`, a relative one with two or more slashes, or one ending in a file
 * name. Words joined by a single slash ("YouTube/Instagram", "and/or", "24/7") and dates ("12/05/2026") are kept.
 */
const PATH = /(?<![\w.])(?:~|\.{1,2})?\/[^\s,;)]+|\b(?=[\w./-]*[A-Za-z])[\w.-]+(?:\/[\w.-]+){2,}\/?|\b[\w.-]+\/[\w.-]*\.[A-Za-z][A-Za-z0-9]{0,4}\b/g;

/** Text with ids, paths, links and JSON taken out, and tool names said in words: what a headline may show. */
export function readable(text: string): string {
  return plainLine(text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\{[\s\S]*\}/g, " ")
    .replace(/\[[^\]]*"[^\]]*\]/g, " "))
    .replace(/\bRun (?=[A-Z][A-Z0-9]+_)/g, "")
    .replace(SLUG, (slug) => plainAction(slug))
    .replace(URL_RE, "")
    // Ids first, so a path that began with one ("<id>/version") is still seen as a path.
    .replace(ID, "")
    .replace(PATH, "")
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/\s+([,.;:?!])/g, "$1")
    .replace(/([,;:])(?=[,.;:?!])/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,.;:–—-]+/, "")
    .trim();
}

/** Whether a text shows the owner something internal: an id, a path, JSON, or a tool's name. */
export function looksInternal(text: string): boolean {
  return new RegExp(SLUG.source).test(text) || new RegExp(ID.source).test(text) || /[{}]|"\w+":/.test(text) || /(?:^|\s)(?:~|\.{0,2})\/\w/.test(text);
}

const SENTENCE = /(?<=[.?!])\s+(?=["“(]?[A-Z0-9])/;

/**
 * A question for the owner out of whatever an agent wrote: the first sentence that asks something (else the first
 * sentence), with ids, paths, JSON and tool names out, no longer than `max`; and the whole text as the details when
 * the headline leaves anything out.
 */
export function askOf(text: string, max = 180): { question: string; details?: string } {
  const whole = withoutNotes(text).trim();
  const paragraphs = whole.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  const sentences = paragraphs.flatMap((part) => plainLine(part.replace(/\n/g, " ")).split(SENTENCE));
  // An agent asked to lead with the question does; otherwise the first that asks, else the first thing it says.
  const asked = sentences.slice(0, 12).find((sentence) => /\?\s*$/.test(sentence) && readable(sentence).length >= 8);
  const first = sentences.find((sentence) => readable(sentence).length >= 8) ?? sentences[0] ?? whole;
  const question = clip(readable(asked ?? first) || plainLine(first), max) || clip(plainLine(whole), max);
  const details = whole && whole !== question ? whole : undefined;
  return { question, ...(details ? { details } : {}) };
}

/** A yes-or-no question, answered with a button each way. */
export function isYesNo(question: string): boolean {
  return /\?\s*$/.test(question) && /^(?:should|shall|can|could|may|do|does|did|is|are|was|were|will|would|want|ok|okay|approve|allow|go ahead|proceed|publish|send|retry|ask)\b/i.test(question.trim())
    && !/\bor\b[^?]*\?\s*$/i.test(question);
}

/** Perry's own status wording, as old records still hold it, and what it means to the owner. */
const MEANS: Array<[RegExp, string]> = [
  [/^\S+ \(\S+\) stopped with an error\b/i, "A piece of Perry's own work stopped with an error."],
  [/Inspect the existing task and server log/i, "Perry was interrupted here, and can't tell whether it finished."],
  [/^The turn tracking this plan stopped or failed\b/i, "Perry stopped before finishing the plan."],
  [/^The runner for this chat is offline\b/i, "The computer it runs on was offline."],
  [/^It went quiet for more than (\d+) minutes\b.*$/i, "Stopped after $1 minutes without progress."],
];

/** A failure's reason in a line: the first thing it says, without a stack trace, an "Error:" prefix or an internal id. */
export function plainReason(error: string | undefined, max = 200): string | undefined {
  const first = (error ?? "").split("\n").map((part) => part.trim())
    .find((part) => part && !/^at\s+\S+.*\(.*:\d+:\d+\)$/.test(part) && !/^at\s+[\w./]+:\d+/.test(part));
  const line = first?.replace(/^It could not run:\s*(?=\S)/i, "");
  if (!line) return undefined;
  for (const [said, means] of MEANS) {
    const found = said.exec(line);
    if (found) return means.replace("$1", found[1] ?? "");
  }
  const plain = readable(line.replace(/^(?:Uncaught\s+)?(?:\w*Error|Exception):\s*/i, "")) || plainLine(line);
  return clip(plain.charAt(0).toUpperCase() + plain.slice(1), max) || undefined;
}

/**
 * A title in an agent's shorthand rather than the owner's words: a tool's name, an id, a path, code, or a list of
 * short codes ("d5, d6, d7"). "Proposal v10" or "WhatsApp" are words; "updateTableColumnProperties" is not.
 */
export function isJargon(title: string): boolean {
  if (new RegExp(SLUG.source).test(title) || new RegExp(ID.source).test(title) || /[{}]|\b\w+_\w+\b/.test(title)) return true;
  if (/(?:^|\s)(?:~|\.{0,2})\/\w|\w\/\w+\.\w+/.test(title)) return true;
  if (/\b[a-z]+[A-Z][a-z]+[A-Z]\w*/.test(title)) return true;
  return (title.match(/\b[a-z]\d{1,2}\b/gi) ?? []).length >= 2;
}

/** What Ask again tells a task whose approval expired, from the Board or the phone: check it is still wanted, then ask afresh. */
export const ASK_AGAIN = "Recheck the current facts and whether this is still needed. Obtain a fresh execution approval before acting.";

/** Turn prompts Perry wrote for itself, rather than the owner's own words. */
export const SYSTEM_PROMPT = /^\s*(?:🧩|\[|<(?!!--)|A worker finished|Background task|Worker output|An execution approval|The owner's reply|Your last turn)/;

/**
 * Words run together: what a model writes when it squeezes text ("uploaded28files tocorrect", "processingdone,in_review").
 * Code, links, paths and ids are left out first, so a command or a hash is never mistaken for it. Returns a few of the
 * run-together words when the prose reads that way, else nothing.
 */
export function gluedWords(text: string): string[] {
  const { marks, chars, count } = glue(text);
  if (chars < 100 || count < 8) return [];
  return chars / count > 11 || marks.length >= 3 && marks.length / count > 0.06 ? marks.slice(0, 4) : [];
}

/** A question too garbled to answer: the same tells as gluedWords, weighed for a single sentence. */
export function isGarbled(question: string): boolean {
  // A name is a word of its own: from code (CustomerSubscriptionManager, parseJSONResponse), or text2video.
  const { marks, chars, count } = glue(question.replace(/(?<![\w-])(?:[A-Za-z][a-z]+(?:[A-Z][a-z]+){2,}|[a-z]+[A-Z]{2,}[a-z]+|[A-Za-z]{2,10}[24][A-Za-z]{2,10})(?![\w-])/g, " "));
  if (!marks.length) return false;
  return marks.length >= 2 || chars / count > 11;
}

/** A bare file name or domain is one word, however long it is. */
const NAMED = /\.(?:pdf|png|jpe?g|gif|svg|webp|heic|mp[34]|mov|wav|m4a|docx?|xlsx?|pptx?|csv|txt|md|zip|html?|json|tsx?|jsx?|py|com|org|net|io|dev|app|co|ai|in|uk)\W{0,3}$/i;

/** The words of a text's prose that read as several run together, with how much prose there is. */
function glue(text: string): { marks: string[]; chars: number; count: number } {
  const prose = text
    .replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ")
    .replace(/\{[\s\S]*?\}/g, " ")
    .replace(URL_RE, " ").replace(/\S+@\S+/g, " ").replace(PATH, " ").replace(/\S*_\S*/g, " ").replace(ID, " ");
  const tokens = prose.split(/\s+/).filter((token) => /[a-z]/i.test(token) && !NAMED.test(token));
  const chars = tokens.reduce((sum, token) => sum + token.length, 0);
  const marks = tokens.filter((token) =>
    /[a-z]{2,}\d+(?:\.\d+)?[a-z]{3,}/i.test(token) // uploaded28files, checked69.1s narratedmaster
    || /[a-z]{3,}[,;][a-z]{3,}/i.test(token) // processingdone,in_review
    || /^[a-z]+[A-Z]{2,}|[a-z]{4,}[A-Z][a-z]+[A-Z]/.test(token) && token.length > 12 // NOTliveonYouTube, existingRuhaanMix
    || /[a-z]{22,}/i.test(token)); // newmobileanswerreused
  return { marks, chars, count: tokens.length };
}

/** The updates a task has taken so far, as its prompts list them (tasks.promptFor). */
export const acceptedUpdates = (updates: ReadonlyArray<{ text: string }>) =>
  `\n\nAccepted updates from the owner (in order; keep completed work and revise the remaining plan):\n${updates.map((update) => `- ${update.text}`).join("\n")}`;
/** An owner's update to a running task, as the end of the prompt its agent gets (tasks.steerTask). */
const UPDATE_BEFORE = "New owner update for background task ";
const UPDATE_AFTER = "\n\nContinue this same task without restarting completed work. Update the remaining plan with set_plan.";
export const updatePrompt = (taskId: string, text: string) => `${UPDATE_BEFORE}${taskId}:\n${text}${UPDATE_AFTER}`;
/** The owner's own words in such a prompt, for the chat to show; undefined for any other. */
export function updateIn(prompt: string, taskId: string): string | undefined {
  const before = `${UPDATE_BEFORE}${taskId}:\n`;
  const at = prompt.indexOf(before);
  return at >= 0 && prompt.endsWith(UPDATE_AFTER) ? prompt.slice(at + before.length, -UPDATE_AFTER.length) : undefined;
}
