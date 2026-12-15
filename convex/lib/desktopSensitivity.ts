import { safetyControls } from "../../pet/computer/controls.js";
import type { Doc } from "../_generated/dataModel";

type UI = NonNullable<Doc<"petPresence">["desktopUI"]>;
type Target = UI["targets"][number];
type Input = { app?: string; sensitive?: boolean; key?: string; text?: string; x?: number; y?: number };

/** Replace the last reading with just sensitive hit boxes and a composer hint. No labels or field contents. */
export function desktopUI(result: string, turnId: UI["turnId"], revision: number): UI | undefined {
  const tree = JSON.parse(result);
  if (!Array.isArray(tree?.nodes)) return;
  const apps = [tree.app, tree.appName].filter((app): app is string => typeof app === "string" && app.length <= 150);
  const targets: Target[] = [];
  let composer = false;
  for (const node of safetyControls(tree)?.nodes ?? []) {
    if (node.focused) composer = true;
    if (node.bounds) targets.push({ ...node.bounds, verb: node.name });
  }
  return { apps, targets, composer, turnId, revision };
}

// On macOS the native helper returns bundle identifiers as well as localized app names.
const messages = /(?:^|\.)(slack|slackmacgap|messages|ichat|mobilesms|whatsapp|discord|signal|signal-desktop|telegram|telegram\.desktop|telegramdesktop|microsoft teams|ms-teams|teams2?|messenger|google chat)$/i;
const mail = /(?:^|\.)(mail|outlook|microsoft outlook)$/i;
const files = /^(finder|com\.apple\.finder|(?:file |windows )?explorer(?:\.exe)?)$/i;
const descriptions: Record<string, string> = {
  send: "Sending the message", post: "Publishing the post", reply: "Sending the reply", submit: "Submitting the form",
  pay: "Making a payment", buy: "Making a purchase", confirm: "Confirming the action", delete: "Deleting the selection",
  "empty trash": "Emptying the trash", "move to trash": "Moving the selection to the trash",
};

export function sensitiveAction(action: string, input: Input, why: string, reading?: UI): string | undefined {
  const { app = "", x, y } = input;
  const ui = reading?.apps.some(name => name.toLowerCase() === app.toLowerCase()) ? reading : undefined;
  let verb;
  if (action === "click" && x !== undefined && y !== undefined) {
    verb = ui?.targets.find(t => x >= t.x && x < t.x + t.width && y >= t.y && y < t.y + t.height)?.verb;
  }
  const names = ui?.apps ?? [app];
  const email = names.some(name => mail.test(name));
  const composer = !email && (ui?.composer || names.some(name => messages.test(name)));
  if (action === "type" && composer && /[\r\n]/.test(input.text ?? "")) verb = "send";
  if (action === "key") {
    const modifiers = input.key?.toLowerCase().split("+") ?? [];
    const key = modifiers.pop();
    if (key === "enter" && (composer || (email && modifiers.length > 0)) && modifiers.every(m => m === "cmd" || m === "ctrl")) verb = "send";
    if (email && key === "d" && modifiers.includes("cmd") && modifiers.includes("shift")) verb = "send";
    if (key === "delete" || (files.test(app) && key === "backspace" && modifiers.includes("cmd"))) {
      verb = files.test(app) && modifiers.includes("cmd") && modifiers.includes("shift") ? "empty trash" : "delete";
    }
  }
  if (verb) {
    const display = ui?.apps[1] ?? app.split(".").at(-1) ?? app;
    return descriptions[verb] + " in " + display;
  }
  if (input.sensitive) return why;
}
