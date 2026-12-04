/**
 * `perry desktop` — Perry's desktop app: the dashboard in its own window, a
 * tray and notifications. The same Electron app as the pet (pet/main.js,
 * pet/desktop), so it installs what `perry pet` does, and one already running
 * opens its window instead of starting another.
 */

import { bold, dim, done, red, run, spinner, tail } from "../../scripts/lib";
import { REPO, tool } from "../../scripts/perry";
import { electron, HOME, installed, launch, openInstalled } from "../../scripts/pet";
import { holderOf, installedApp } from "../holder.js";

const say = (text = "") => console.log(text);

export async function desktop(args: string[]): Promise<boolean> {
  if (args.length) {
    say(`\n  ${bold("perry desktop")}   open Perry's desktop app (its tray menu has the pet, and opening at login)\n`);
    return args[0] === "help" || args[0] === "--help";
  }
  // The installed app, when there is one and nothing runs yet: one app, not a second Electron from the checkout.
  const app = holderOf(HOME) ? null : installedApp(HOME);
  if (app) {
    openInstalled(app, ["--desktop"]);
    await done("desktop app opened");
    return true;
  }
  if (!installed()) {
    const installing = await spinner("Installing the desktop app (Electron and ONNX Runtime, under 1 GB), once…");
    const [command, ...rest] = tool("pnpm", ["install", "--dir", "pet", "--frozen-lockfile"]);
    const result = await run(command, rest, { cwd: REPO });
    if (result.code !== 0) {
      installing.fail(red("pnpm could not install it:"));
      say(dim(tail(result.output)));
      return false;
    }
    installing.succeed("installed");
  }
  const program = await electron();
  if (!program.path) {
    say(red(`  Could not get Electron: ${program.error}`));
    return false;
  }
  // The app's "Start Perry" runs this same Bun when there is no `perry` launcher.
  process.env.PERRY_BUN = process.execPath;
  launch(program.path, ["--desktop"]);
  await done("desktop app opened");
  return true;
}
