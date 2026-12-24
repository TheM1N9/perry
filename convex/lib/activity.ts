/**
 * What Perry is doing, in a few words, for the desktop pet: each step of a
 * turn's trace (runSpans) as a phrase and a pose, and a finished turn as a
 * line saying what it did. Pure functions with no server imports.
 *
 * Only what the trace already keeps is used, and the trace hides saved login
 * values (vault.ts), so nothing here can show one.
 */

/** How the platypus holds himself for a step: the prop he shows. */
export type Pose = "thinking" | "reading" | "typing" | "searching" | "running" | "drawing" | "remembering" | "waiting";
export type Step = { label: string; pose: Pose };

type Span = { kind: string; name: string; input?: string };

/** "gmail" from GMAIL_FETCH_EMAILS, "Google Calendar" from GOOGLECALENDAR_…; for "Using Gmail". */
const APP_NAMES: Record<string, string> = {
  GMAIL: "Gmail", GOOGLECALENDAR: "Google Calendar", GOOGLEDRIVE: "Google Drive", GOOGLEDOCS: "Google Docs", GOOGLESHEETS: "Google Sheets",
  OUTLOOK: "Outlook", GITHUB: "GitHub", SLACK: "Slack", NOTION: "Notion", LINEAR: "Linear", TWITTER: "X", YOUTUBE: "YouTube",
};
function appOf(slug: string): string {
  const prefix = slug.split("_")[0] ?? slug;
  return APP_NAMES[prefix.toUpperCase()] ?? prefix.charAt(0).toUpperCase() + prefix.slice(1).toLowerCase();
}

const short = (text: string, max = 44) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** A tool call's arguments, as the trace kept them (JSON, maybe cut short). */
function args(span: Span): Record<string, unknown> {
  try { return JSON.parse(span.input ?? "") as Record<string, unknown>; } catch { return {}; }
}

/** The command inside a shell wrapper: `powershell.exe -Command "git status"` is `git status`. */
export function innerCommand(command: string): string {
  const inner = /(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-\w+\s+)*?-Command\s+([\s\S]+)$/i.exec(command)?.[1]
    ?? /(?:^|\/)(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/.exec(command)?.[1];
  return (inner ?? command).trim().replace(/^(["'])([\s\S]*)\1$/, "$2");
}

function host(url: unknown): string {
  try { return new URL(String(url)).hostname.replace(/^www\./, ""); } catch { return "a page"; }
}

const DESKTOP: Record<string, () => Step> = {
  screenshot: () => ({ label: "Taking a screenshot", pose: "reading" }),
  look_at_screen: () => ({ label: "Taking a screenshot", pose: "reading" }),
  point: () => ({ label: "Pointing on screen", pose: "drawing" }),
  read_ui: () => ({ label: "Reading app controls", pose: "reading" }),
  act: () => ({ label: "Working in an app", pose: "running" }),
  click: () => ({ label: "Clicking in an app", pose: "running" }),
  type: () => ({ label: "Typing in an app", pose: "typing" }),
  key: () => ({ label: "Using the keyboard", pose: "typing" }),
  scroll: () => ({ label: "Scrolling in an app", pose: "reading" }),
  open_app: () => ({ label: "Opening an app", pose: "running" }),
};

export const isDesktopTool = (name: string) => Object.prototype.hasOwnProperty.call(DESKTOP, name);

/** Perry's own tools (convex/tools.ts), as the owner would say what it is doing. */
const OWN_TOOLS: Record<string, (input: Record<string, unknown>) => Step> = {
  ...DESKTOP,
  phone_use: (input) => {
    switch (input.action) {
      case "read_ui": return { label: "Reading phone controls", pose: "reading" };
      case "screenshot": return { label: "Looking at the shared phone screen", pose: "reading" };
      case "tap": return { label: "Tapping a phone control", pose: "typing" };
      case "type": return { label: "Typing on the phone", pose: "typing" };
      case "scroll": return { label: "Scrolling on the phone", pose: "reading" };
      case "shortcut": return { label: "Opening a Shortcut", pose: "running" };
      default: return { label: "Navigating the phone", pose: "running" };
    }
  },
  brain_search: () => ({ label: "Checking what I remember", pose: "remembering" }),
  search_memory: () => ({ label: "Checking what I remember", pose: "remembering" }),
  brain_list: () => ({ label: "Looking through your pages", pose: "reading" }),
  brain_read: (input) => ({ label: typeof input.page === "string" && input.page.length < 40 ? `Reading “${short(input.page, 30)}”` : "Reading a page", pose: "reading" }),
  brain_write: () => ({ label: "Writing a page", pose: "typing" }),
  brain_append: () => ({ label: "Adding to a page", pose: "typing" }),
  brain_neighbors: () => ({ label: "Looking at what that ties to", pose: "reading" }),
  brain_link: () => ({ label: "Linking pages", pose: "typing" }),
  brain_pin: (input) => ({ label: input.pinned === false ? "Unpinning a page" : "Pinning a page", pose: "typing" }),
  brain_summarize: () => ({ label: "Summing up a section", pose: "typing" }),
  brain_lately: () => ({ label: "Writing Lately", pose: "typing" }),
  brain_review: () => ({ label: "Looking over your Brain", pose: "reading" }),
  brain_propose: () => ({ label: "Proposing a tidy-up", pose: "typing" }),
  recall: () => ({ label: "Checking what I remember", pose: "remembering" }),
  remember: () => ({ label: "Noting that down", pose: "remembering" }),
  read_memory: () => ({ label: "Reading my memory", pose: "remembering" }),
  forget: () => ({ label: "Forgetting that", pose: "remembering" }),
  update_user_md: () => ({ label: "Updating what I know about you", pose: "remembering" }),
  update_identity: () => ({ label: "Changing how I come across", pose: "remembering" }),
  save_secret: () => ({ label: "Putting that in Logins & secrets", pose: "typing" }),
  list_secrets: () => ({ label: "Looking through your logins", pose: "reading" }),
  use_secret: () => ({ label: "Getting a saved login", pose: "reading" }),
  search_chats: () => ({ label: "Looking through your chats", pose: "searching" }),
  read_chat: () => ({ label: "Reading an earlier chat", pose: "reading" }),
  create_job: () => ({ label: "Scheduling that", pose: "typing" }),
  update_job: () => ({ label: "Changing a schedule", pose: "typing" }),
  list_jobs: () => ({ label: "Looking at your schedules", pose: "reading" }),
  run_job: () => ({ label: "Starting a schedule", pose: "running" }),
  delete_job: () => ({ label: "Removing a schedule", pose: "typing" }),
  add_todo: () => ({ label: "Adding a to-do", pose: "typing" }),
  list_todos: () => ({ label: "Looking at your to-dos", pose: "reading" }),
  update_todo: () => ({ label: "Updating a to-do", pose: "typing" }),
  delete_todo: () => ({ label: "Removing a to-do", pose: "typing" }),
  list_notes: () => ({ label: "Looking through your notes", pose: "reading" }),
  read_note: () => ({ label: "Reading a note", pose: "reading" }),
  list_meetings: () => ({ label: "Looking through your meetings", pose: "reading" }),
  read_meeting_transcript: () => ({ label: "Reading a meeting's transcript", pose: "reading" }),
  search_notes: () => ({ label: "Searching your notes", pose: "searching" }),
  create_note: (input) => ({ label: typeof input.title === "string" ? `Writing “${short(input.title, 30)}”` : "Writing a note", pose: "typing" }),
  update_note: () => ({ label: "Updating a note", pose: "typing" }),
  read_page: (input) => ({ label: `Reading ${host(input.url)}`, pose: "reading" }),
  internet_scroll: (input) => ({ label: typeof input.topic === "string" ? `Scrolling for “${short(input.topic, 30)}”` : "Scrolling for news", pose: "searching" }),
  visual_guide: () => ({ label: "Working out how to draw it", pose: "reading" }),
  interactive_create: () => ({ label: "Preparing an interactive answer", pose: "typing" }),
  interactive_read: () => ({ label: "Reading the selected inputs", pose: "reading" }),
  interactive_update: () => ({ label: "Revising the interactive answer", pose: "typing" }),
  browser: (input) => {
    switch (input.action) {
      case "open": return { label: `Opening ${host(input.url)}`, pose: "reading" };
      case "click": return { label: "Clicking on the page", pose: "typing" };
      case "type": return { label: "Typing on the page", pose: "typing" };
      case "choose": return { label: "Picking an option", pose: "typing" };
      case "sign_in": return { label: "Signing in", pose: "typing" };
      case "screenshot": return { label: "Taking a picture of the page", pose: "reading" };
      case "back": return { label: "Going back a page", pose: "reading" };
      case "close": return { label: "Closing the browser", pose: "running" };
      default: return { label: "Looking at the page", pose: "reading" };
    }
  },
  list_connectors: () => ({ label: "Checking your connected apps", pose: "reading" }),
  find_action: (input) => {
    const toolkit = Array.isArray(input.toolkits) && typeof input.toolkits[0] === "string" ? input.toolkits[0] : undefined;
    return { label: toolkit ? `Finding the way into ${appOf(toolkit)}` : "Finding the right app", pose: "searching" };
  },
  run_action: (input) => ({ label: typeof input.slug === "string" ? `Using ${appOf(input.slug)}` : "Using a connected app", pose: "running" }),
  status_report: () => ({ label: "Checking on your work", pose: "reading" }),
  start_task: () => ({ label: "Making a plan", pose: "typing" }),
  set_plan: () => ({ label: "Making a plan", pose: "typing" }),
  finish_task: () => ({ label: "Wrapping up the plan", pose: "typing" }),
  set_goal: () => ({ label: "Setting up your goal", pose: "typing" }),
  update_goal: () => ({ label: "Updating your goal", pose: "typing" }),
  watch_page: (input) => ({ label: `Setting up a watch on ${host(input.url)}`, pose: "typing" }),
  update_watch: () => ({ label: "Changing a watch", pose: "typing" }),
  delete_watch: () => ({ label: "Removing a watch", pose: "typing" }),
  check_watches: () => ({ label: "Checking your watches", pose: "reading" }),
  library_list: () => ({ label: "Looking through your Library", pose: "reading" }),
  library_find: (input) => ({ label: typeof input.query === "string" ? `Looking for “${short(input.query, 30)}” in your Library` : "Looking in your Library", pose: "reading" }),
  library_add: () => ({ label: "Putting a file in your Library", pose: "typing" }),
  share_file: (input) => ({ label: typeof input.path === "string" ? `Sending you ${short(baseName(input.path), 32)}` : "Sending you a file", pose: "running" }),
  upload_files: () => ({ label: "Checking your file transfer", pose: "running" }),
};

/** Each label's first word, said of a step that is over: "Running git status" is "Ran git status". */
const PAST: Record<string, string> = {
  Running: "Ran", Editing: "Edited", Searching: "Searched", Drawing: "Drew", Thinking: "Thought", Using: "Used", Checking: "Checked",
  Looking: "Looked", Reading: "Read", Writing: "Wrote", Adding: "Added", Linking: "Linked", Pinning: "Pinned", Unpinning: "Unpinned",
  Summing: "Summed", Proposing: "Proposed", Noting: "Noted", Forgetting: "Forgot", Updating: "Updated", Changing: "Changed",
  Putting: "Put", Getting: "Got", Scheduling: "Scheduled", Starting: "Started", Removing: "Removed", Opening: "Opened", Uploading: "Uploaded",
  Tapping: "Tapped", Scrolling: "Scrolled", Navigating: "Navigated",
  Clicking: "Clicked", Typing: "Typed", Picking: "Picked", Signing: "Signed", Taking: "Took", Going: "Went", Closing: "Closed",
  Finding: "Found", Making: "Made", Wrapping: "Wrapped", Setting: "Set", Sending: "Sent", Preparing: "Prepared", Revising: "Revised",
};

/**
 * One trace step, as the pet says it: what it is doing ("Running git status").
 * `done`: as the chat lists a step that is over ("Ran git status").
 */
export function describeStep(span: Span, { done = false }: { done?: boolean } = {}): Step {
  const step = presentStep(span);
  return done ? { ...step, label: step.label.replace(/^\p{L}+/u, (word) => PAST[word] ?? word) } : step;
}

function presentStep(span: Span): Step {
  switch (span.kind) {
    case "plan": return { label: "Updating the plan", pose: "thinking" };
    case "command": return { label: `Running ${short(innerCommand(span.name))}`, pose: "running" };
    case "fileChange": {
      const files = span.name.split(", ").filter(Boolean);
      return { label: files.length > 1 ? `Editing ${files.length} files` : `Editing ${short(baseName(files[0] ?? "a file"), 36)}`, pose: "typing" };
    }
    case "webSearch": return { label: span.name && span.name !== "web search" ? `Searching the web for “${short(span.name, 32)}”` : "Searching the web", pose: "searching" };
    case "imageGeneration": return { label: "Drawing an image", pose: "drawing" };
    case "reasoning": return { label: "Thinking it through", pose: "thinking" };
    case "commentary": return { label: "Writing the reply", pose: "typing" };
    case "mcpToolCall": {
      const own = OWN_TOOLS[span.name];
      if (own) return own(args(span));
      return { label: `Using ${short(span.name.split(".")[0] ?? span.name, 30)}`, pose: "running" };
    }
    default: return { label: `Using ${short(span.name, 30)}`, pose: "running" };
  }
}

export const WAITING: Step = { label: "Waiting for you to approve", pose: "waiting" };
export const WRITING: Step = { label: "Writing the reply", pose: "typing" };
export const STARTING: Step = { label: "Thinking", pose: "thinking" };

/** A step that finished between two reports is held up this long. */
const STEP_HOLD_MS = 2_500;

type Shown = { running: boolean; step?: Step & { since: number; live: boolean }; recent?: Step & { since: number; endedAt: number } };

/**
 * The step to show for a turn (dashboard.getActivity): the one it is on, or
 * between steps the one that just finished, held up a moment so a quick one
 * is seen at all. Nothing once the turn is over.
 */
export function shownStep(of: Shown | null | undefined, now: number) {
  return !of?.running || !of.step ? undefined
    : of.step.live || !of.recent || now - of.recent.endedAt > STEP_HOLD_MS ? of.step : of.recent;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What a finished turn did, for under its reply: "Ran 3 commands · read 2 pages". Empty when it only answered.
 * `sentence`: as the chat's fold says it, every step counted, "Ran 3 commands, read 2 pages and took 4 other steps".
 */
export function summarize(spans: Span[], { sentence = false }: { sentence?: boolean } = {}): string {
  const commands = spans.filter((span) => span.kind === "command").length;
  const files = new Set(spans.filter((span) => span.kind === "fileChange").flatMap((span) => span.name.split(", "))).size;
  const pages = spans.filter((span) => span.kind === "mcpToolCall" && span.name === "read_page").length;
  const searches = spans.filter((span) => span.kind === "webSearch").length;
  const apps = [...new Set(spans.filter((span) => span.kind === "mcpToolCall" && span.name === "run_action")
    .map((span) => args(span).slug).filter((slug): slug is string => typeof slug === "string").map(appOf))];
  const images = spans.filter((span) => span.kind === "imageGeneration").length;
  const parts = [
    commands && `ran ${count(commands, "command")}`,
    files && `changed ${count(files, "file")}`,
    pages && `read ${count(pages, "page")}`,
    searches && (searches === 1 ? "searched the web" : `searched the web ${searches} times`),
    apps.length && `used ${apps.join(" and ")}`,
    images && `drew ${count(images, "image")}`,
  ].filter((part): part is string => Boolean(part));
  if (sentence) {
    const counted = (span: Span) => span.kind === "reasoning" || span.kind === "commentary" || span.kind === "plan" || span.kind === "command" || span.kind === "fileChange" || span.kind === "webSearch"
      || span.kind === "imageGeneration" || (span.kind === "mcpToolCall" && (span.name === "read_page" || span.name === "run_action"));
    const other = spans.filter((span) => !counted(span)).length;
    if (other) parts.push(parts.length ? `took ${count(other, "other step")}` : `took ${count(other, "step")}`);
    if (parts.length > 1) parts.splice(-2, 2, `${parts.at(-2)} and ${parts.at(-1)}`);
  }
  const line = parts.join(sentence ? ", " : " · ");
  return line ? line.charAt(0).toUpperCase() + line.slice(1) : "";
}

/**
 * A run's steps as its trace's tool-call names keep them (runs.toolCalls, codex.ts toolName), for summarize
 * on a run that ended before it had a summary of its own: each file change counts as one file.
 */
export function spansOfCalls(calls: string[]): Span[] {
  const kinds: Record<string, string> = { shell: "command", apply_patch: "fileChange", web_search: "webSearch", image_generation: "imageGeneration" };
  return calls.map((name, index) => kinds[name] ? { kind: kinds[name], name: kinds[name] === "fileChange" ? `change ${index}` : name } : { kind: "mcpToolCall", name });
}
