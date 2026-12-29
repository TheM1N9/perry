// Two editors, one production dashboard, no runner. Failure inventory in README.md.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { perry, REPO } from "../engine-acp/harness";

const app = await perry({
  name: "schedule-edits", host: "127.0.0.1", engine: "codex", runnerEnv: () => ({}),
  outDir: resolve(process.argv[2] ?? "node_modules/.cache/schedule-edits"),
  env: { PERRY_WAKE_DISABLED: "1", PERRY_EMBED_MODEL: "connector-fixture",
    NODE_OPTIONS: "--import=" + pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href },
});
const { call, KEY: key, check, rows } = app;
const save = (values: object) => call<string>("jobs:saveFromDashboard", { key, ...values });
const read = (id: string) => rows("jobs").find(row => row._id === id)!;
const base = { name: "Friday list", prompt: "Collect the saved articles.", schedule: "0 8 * * 5" };
const prompt = "Collect only unread articles with source links.";
const schedule = "0 9 * * 5";

app.start("server");
try {
  await app.until(() => fetch(app.BASE + "/api/backend/http/health").then(response => response.ok), "dashboard");
  await call("dashboard:skipOnboarding", { key });
  const id = await save(base);
  const edit = (patch: object) => save({ ...base, id, original: { ...base, enabled: true }, ...patch });
  // Settings changes only the prompt. Board saves an older form with only a time change.
  await edit({ prompt, schedule: undefined });
  await edit({ schedule });
  check("independentEditsBothSurvive", read(id).prompt === prompt && read(id).schedule === schedule);
  await edit({ schedule });
  check("equalRetryIsHarmless", read(id).prompt === prompt && read(id).schedule === schedule);
  const longId = await save({ ...base, name: "Long list" });
  const long = { id: longId, original: { ...base, name: "Long list" }, name: "Reading ".repeat(12), prompt: "Collect articles. ".repeat(230) };
  await save(long);
  await save(long);
  check("normalisedRetryIsHarmless", read(longId).name === long.name.slice(0, 80) && read(longId).prompt === long.prompt.slice(0, 4000));
  await assert.rejects(edit({ prompt: "A different instruction.", name: "Must not change" }), /instructions.*changed/i);
  await assert.rejects(edit({ schedule: "0 12 * * 5", name: "Must not change" }), /time.*changed/i);
  await assert.rejects(save({ id, ...base }), /reopen|reload/i);
  await assert.rejects(edit({ key: "wrong" }), /dashboard key/i);
  check("conflictIsAtomic", read(id).name === base.name && read(id).prompt === prompt && read(id).schedule === schedule);

  const second = await save({ ...base, name: "Weekend list" });
  const original = { ...base, name: "Weekend list", enabled: true };
  const earlier = { id: second, original, name: original.name, prompt: original.prompt };
  await save({ ...earlier, schedule });
  await call("jobs:setEnabled", { key, id: second, enabled: false });
  await save({ ...earlier, prompt });
  check("settingsKeepsNewTimeAndPause", read(second).prompt === prompt && read(second).schedule === schedule && !read(second).enabled);
  const paused = await save({ ...base, name: "Paused list" });
  await call("jobs:setEnabled", { key, id: paused, enabled: false });
  await save({ id: paused, ...base, name: "Paused list", schedule, original: { ...base, name: "Paused list", enabled: true } });
  check("rescheduleHonoursConcurrentPause", read(paused).schedule === schedule && !read(paused).enabled);
  const openedPaused = { ...base, name: "Paused list", schedule, enabled: false };
  const movePaused = { id: paused, name: openedPaused.name, prompt: openedPaused.prompt, original: openedPaused, schedule: base.schedule };
  await save(movePaused);
  check("rescheduleKeepsExistingPause", read(paused).schedule === base.schedule && !read(paused).enabled);
  await call("jobs:setEnabled", { key, id: paused, enabled: true });
  await save({ ...movePaused, original: { ...openedPaused, schedule: base.schedule }, schedule });
  check("rescheduleHonoursConcurrentResume", read(paused).schedule === schedule && read(paused).enabled);

  const time = Date.now() + 3_600_123;
  const once = { name: "Read once", prompt: base.prompt };
  const single = await save({ ...once, at: new Date(time).toISOString() });
  await save({ ...once, id: single, original: { ...once, runAt: time }, prompt });
  check("textEditPreservesExactTime", read(single).runAt === time && !read(single).schedule);
  await call("jobs:setEnabled", { key, id: single, enabled: false });
  const later = time + 60_000;
  await save({ ...once, prompt, id: single, original: { ...once, prompt, runAt: time, enabled: false }, at: new Date(later).toISOString() });
  check("rescheduleKeepsOneTimePause", read(single).runAt === later && !read(single).enabled);
  // Let the real tick consume the old time. A global pause or a pending engine wait prevents execution.
  const due = Date.now() - 60_000;
  for (const state of ["paused", "completed", "missed", "skipped", "waiting", "reopened", "pausedAfterTick"]) {
    const fields = { ...once, name: "Read once " + state };
    const id = await save({ ...fields, at: new Date(time).toISOString() });
    const globalPause = ["missed", "skipped", "reopened", "pausedAfterTick"].includes(state);
    if (globalPause) await call("pause:set", { key, paused: true });
    if (state === "paused") await call("jobs:setEnabled", { key, id, enabled: false });
    const patch = {
      runAt: due, nextRunAt: due, lastRunAt: due - 10,
      waiting: state === "waiting" || state === "completed" ? { until: time, why: "Busy" } : undefined,
    };
    app.sql(`UPDATE "doc_jobs" SET doc = json_patch(doc, ?) WHERE _id = ?`, [JSON.stringify(patch), id]);
    await call("jobs:tick", {});
    assert.equal(read(id).enabled, false);
    if (globalPause) {
      assert.ok(read(id).missed);
      await call("pause:resumeFrom", {});
    }
    if (globalPause && state !== "missed") assert.equal(await call("pause:skipMissedFrom", { id }), 1);
    if (state === "pausedAfterTick") await call("jobs:setEnabled", { key, id, enabled: false });
    if (state === "completed") app.sql(`UPDATE "doc_jobs" SET doc = json_set(json_remove(doc, '$.waiting'), '$.lastRunAt', ?) WHERE _id = ?`, [due + 10, id]);
    await save({ ...fields, id, original: { ...fields, runAt: due, enabled: state !== "reopened" }, at: new Date(time).toISOString() });
    const manuallyPaused = state === "paused" || state === "pausedAfterTick";
    check("rescheduleAfter_" + state, read(id).runAt === time && read(id).enabled === !manuallyPaused && !read(id).disabledByTick);
  }
  const folder = join(app.home, "inbox");
  const watch = { name: "Reading folder", prompt: base.prompt };
  const watcher = await save({ ...watch, folder });
  const watching = { id: watcher, ...watch, original: { ...watch, folder } };
  await save({ ...watching, folder: join(app.home, "new") });
  await save({ ...watching, prompt });
  await assert.rejects(save({ ...watching, folder: join(app.home, "other") }), /folder.*changed/i);
  check("watchKeepsIndependentChange", read(watcher).trigger.path === join(app.home, "new") && read(watcher).prompt === prompt);

  const noteId = await call<string>("notes:create", { key, title: "Reading", content: "My sources" });
  await edit({ noteId, schedule: undefined });
  await edit({ name: "Friday digest", noteId: null, schedule: undefined });
  check("untouchedNoteSurvives", read(id).noteId === noteId && read(id).name === "Friday digest");
  await call("jobs:removeFromDashboard", { key, id });
  await assert.rejects(edit({ prompt }), /no longer exists/i);
  check("noResurrectionOrExecution", !read(id) && !rows("codexTurns").length);
} catch (error) {
  check("completed", false, String(error));
  console.error(error);
} finally {
  if (!await app.finish()) process.exitCode = 1;
}
