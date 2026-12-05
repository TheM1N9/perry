import { BrowserWindow, ipcMain } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { meetingNotice } from "../../../pet/meeting-notice.js";
import { callTracker } from "../../../pet/notice-calls.js";
import { inPage } from "./in-page.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const card = () => BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.getTitle() === "Perry meeting");
const read = (window, selector) => inPage(window, (query) => document.querySelector(query)?.textContent ?? "", selector);
/** The call prompt on screen now, as { title, detail }, or null. */
const prompt = async () => {
  const window = card();
  if (!window?.isVisible() || window.webContents.isLoading()) return null;
  return { title: await read(window, "#title"), detail: await read(window, "#detail") };
};

/**
 * Recorded and recorded-shape probe answers (call-fixtures.json) through the production call tracker and meeting card.
 * Each scenario is one report.checks entry, with what the card showed after each step kept in report.callScenarios.
 */
export async function callScenarios({ root, report, save }) {
  const { probes, scenarios } = JSON.parse(readFileSync(join(root, "artifacts/meetings/probe/call-fixtures.json"), "utf8"));
  const count = ipcMain.listenerCount("meeting-notice:action");
  report.callScenarios = {};
  for (const scenario of scenarios) {
    const log = [];
    report.callScenarios[scenario.name] = log;
    const track = callTracker();
    const notice = meetingNotice({ here: join(root, "pet"), start: async () => ({ phase: "listening" }), stop: () => {}, keepGoing: () => {}, holdEnding: () => {},
      forget: () => {}, discard: async () => {}, dismiss: async () => {}, open: () => {} });
    let passed = true;
    try {
      notice.configure({ paused: false, headsUp: true, notice: true, upcoming: [] });
      for (const step of scenario.steps) {
        const entry = { at: step.at };
        if (step.probe) {
          if (!probes[step.probe]) throw new Error(`No probe answer named ${step.probe}`);
          entry.call = track(structuredClone(probes[step.probe]), step.at);
          notice.call(entry.call);
        }
        if (step.act === "dismiss") {
          const window = card();
          if (!window?.isVisible()) throw new Error("Nothing on screen to dismiss.");
          await window.webContents.executeJavaScript("document.querySelector('#close').click()");
          for (const until = Date.now() + 5_000; Date.now() < until && card()?.isVisible();) await sleep(50);
        } else if (step.act === "record") notice.listening({ phase: "listening", id: "fixture-call", title: "Fixture call", startedAt: Date.now(), mic: "live", system: "live" });
        else if (step.act === "stop") notice.listening({ phase: "off" });
        if (step.prompt !== undefined) {
          // The pill names the app that is on a call: "Zoom call".
          const expected = (shown) => step.prompt === false ? !shown : shown?.title === `${step.prompt} call`;
          let shown = null;
          if (step.prompt === false) {
            // Long enough for a card that is coming to have loaded and shown.
            await sleep(400);
            shown = await prompt();
          } else {
            // The page fills in its text just after it shows.
            for (const until = Date.now() + 10_000; Date.now() < until && !expected(shown); await sleep(50)) shown = await prompt();
          }
          entry.shown = shown;
          entry.ok = expected(shown);
          passed &&= entry.ok;
        }
        log.push(entry);
      }
    } catch (error) {
      passed = false;
      log.push({ error: String(error.stack ?? error) });
    } finally {
      notice.dispose();
    }
    report.checks[scenario.name] = passed;
    save();
  }
  report.checks.callScenariosReleaseCards = ipcMain.listenerCount("meeting-notice:action") === count && !card();
  save();
}
