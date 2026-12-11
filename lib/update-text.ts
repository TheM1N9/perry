/** Why Perry can't be updated, or couldn't look (convex/lib/checkout.ts), as its owner needs it: the dashboard and the phone app say the same. */
export function updateProblem(problem: string): string {
  if (/changes.*committed|commit or stash/i.test(problem)) return "Save your local changes before updating Perry.";
  if (/commits of its own|following a branch|git checkout|git isn't working|doesn't say which version/i.test(problem)) return "This copy of Perry needs a manual update.";
  return "Perry couldn’t reach the update service. Try again.";
}

/**
 * Where an update stands, for the owner: the sidebar's button, Settings and the pet each show one of these and say it
 * with `updateWords`, so the same moment is never worded three ways.
 */
export type UpdateKind =
  | "loading"
  | "current"
  | "available"
  | "checking"
  | "downloading"
  | "waiting"
  | "installing"
  | "reloading"
  | "reload"
  | "failed"
  | "problem"
  | "manual";

/** What the owner is told at each step: a headline, and a line under it. */
export function updateWords(kind: UpdateKind, { busy, title, message, checked }: { busy?: string; title?: string; message?: string; checked?: string } = {}): { title: string; detail: string } {
  switch (kind) {
    case "loading": return { title: "Checking for updates…", detail: "" };
    case "current": return { title: "Perry is up to date", detail: checked ? `Checked ${checked}.` : "" };
    case "available": return { title: "Update available", detail: title ? `${title}. One click installs it.` : "One click installs it." };
    case "checking": return { title: "Checking for updates…", detail: "If there is one, Perry installs it." };
    case "downloading": return { title: "Downloading the update…", detail: "You can keep working." };
    case "waiting": return { title: "Waiting for Perry to finish", detail: busy ? `Perry is busy with ${busy}. He updates when it’s done.` : "He updates as soon as his current work is done." };
    case "installing": return { title: "Updating Perry…", detail: "Perry restarts, then this page reloads by itself." };
    case "reloading": return { title: "Reloading…", detail: "Perry is on the new version." };
    case "reload": return { title: "Reload to use the new version", detail: "Perry has been updated since this page opened." };
    case "failed": return { title: "The update didn’t finish", detail: message ?? "Try again." };
    case "problem": return { title: "Couldn’t update Perry", detail: message ?? "Try again." };
    case "manual": return { title: "Update from the Perry app", detail: "To update, choose Update Perry in the Perry app’s menu." };
  }
}

/** The kinds in which an update is going on: the button is busy, and Perry restarting is expected, not an outage. */
export const UPDATING: ReadonlySet<UpdateKind> = new Set(["checking", "downloading", "waiting", "installing", "reloading"]);
