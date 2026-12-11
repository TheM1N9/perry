/**
 * Keeps Perry's background service up while the app is open, so that nobody has to know there is one: the app is
 * Perry. When Perry stops answering, a short outage is waited out, then whoever else is bringing him back (the service
 * manager after a crash, his supervisor, an update), and only then is he started, a few times with a growing wait.
 *
 *   up        he answers, as far as anyone knows
 *   starting  he is being brought back, by this or by another
 *   updating  an update has him stopped, and starts him itself
 *   stopped   the owner stopped him (`perry stop`): left so until he is asked for
 *   failed    he didn't come back: `onChange` hears the last start's result, and nothing more is tried until asked
 *
 * `down()` and `up()` are what the stream sees (live.js); `ask()` is the owner wanting Perry now (the app or its window
 * opened, Try again), which starts him even if they had stopped him; `rest()` gives up whatever runs. Nothing is timed or
 * polled while Perry answers.
 *
 * What it is given: `answers(signal)`, whether Perry does; `standing(signal)`, what `perry running` says; `busy()`,
 * whether the app itself is at something Perry is stopped for (an update, setup); `start(signal)`, one `perry start`;
 * `leaving()`, whether a Quit is still stopping him: asked for then, the Perry who answers is the one going, and he is
 * started (`perry start` waits for the Quit to finish first).
 */

/** An outage shorter than this (the dashboard restarting on a new address, a dropped stream) is nobody's business. */
const GRACE_MS = 5000;
/** How often Perry is looked at while another brings him back. */
const LOOK_MS = 2000;
/** How long another gets to: launchd and systemd wait 30 s before a restart, and a first start can take a minute. */
const OTHERS_MS = 120_000;
/** How long his supervisor may say he failed before it counts: it starts what died again by itself, within seconds at first. */
const FAILED_MS = 10_000;
/** The waits between starts: one more start than there are waits. */
const AGAIN_MS = [5000, 20_000];
/** How long starts are tried for: one who runs and doesn't answer, or dies each time, takes each its full time. */
const ENOUGH_MS = 60_000;

export function keepPerry({ answers, standing, busy, start, leaving = () => false, onChange, onError }) {
  let state = "up";
  /** The bringing back under way: { abort, asked, wake }. One that is no longer this one ends at its next step. */
  let run = null;
  /** The last one's end: the next waits for it, so there are never two `perry start`s. */
  let ended = Promise.resolve();
  /** Ends that last one, when it is no longer `run` but its `perry start` still finishes (up). */
  let last = null;

  const say = (next, result) => {
    if (next === state) return;
    state = next;
    onChange(next, result);
  };

  /** Waits, unless the run is given up or the owner asks meanwhile. */
  const pause = (mine, ms) => new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      mine.wake = null;
      mine.abort.signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    mine.wake = done;
    mine.abort.signal.addEventListener("abort", done, { once: true });
    if (mine.abort.signal.aborted) done();
  });

  /** Resolves how it ended, [state, result], or null when given up (or Perry came back meanwhile). */
  async function bringBack(mine) {
    const { signal } = mine.abort;
    const over = () => run !== mine || signal.aborted;
    if (!mine.asked) await pause(mine, GRACE_MS);
    let began = 0;
    let result;
    for (let tries = 0; ; tries++) {
      let until = began ? began + ENOUGH_MS : Date.now() + OTHERS_MS;
      let failedSince = 0;
      while (!over()) {
        if (mine.asked && leaving()) break;
        if (await answers(signal)) return ["up"];
        const now = await standing(signal);
        if (over()) return null;
        const atWork = busy() || now.updating;
        if (!atWork) {
          // Not "quit": the app was opened since, and found him still there.
          if (now.stopped === "stop" && !mine.asked) return ["stopped"];
          failedSince = now.failed ? failedSince || Date.now() : 0;
          // His supervisor, or, with none, the service manager about to start one.
          const another = now.supervisor ? !failedSince || Date.now() - failedSince < FAILED_MS : now.service;
          if (!another || Date.now() >= until) break;
        } else {
          until = Date.now() + OTHERS_MS;
          began = tries = 0;
        }
        say(now.updating ? "updating" : "starting");
        await pause(mine, LOOK_MS);
      }
      if (over()) return null;
      if (began && Date.now() >= until) return ["failed", result];
      say("starting");
      // This start is what was asked for: the owner stopping him during it counts again.
      mine.asked = false;
      began ||= Date.now();
      result = await start(signal);
      if (over()) return null;
      if (await answers(signal)) return ["up"];
      // What this computer lacks (Node, a free port) no second start brings.
      if (result.needs || tries >= AGAIN_MS.length || Date.now() - began >= ENOUGH_MS) return ["failed", result];
      await pause(mine, AGAIN_MS[tries]);
    }
  }

  function begin(asked) {
    const mine = run = { abort: new AbortController(), asked, wake: null };
    // A start left to finish (up) waits for a Perry who is gone again.
    last?.abort();
    last = mine.abort;
    ended = ended.then(() => run === mine ? bringBack(mine) : null).catch((error) => {
      if (mine.abort.signal.aborted) return null;
      onError("Could not bring Perry back", error);
      return ["failed", {}];
    }).then((end) => {
      if (run !== mine) return;
      run = null;
      if (end) say(...end);
    });
  }

  return {
    state: () => state,
    /** `seen`: his page is waited for, so it is said at once, before a short outage is waited out. */
    down(seen = false) {
      if (!run && state === "up") begin(false);
      if (seen && run && state === "up") say("starting");
    },
    up() {
      // A start still running is left to finish: it has Perry up, and is only tidying.
      const wake = run?.wake;
      run = null;
      wake?.();
      say("up");
    },
    ask() {
      if (run) {
        run.asked = true;
        run.wake?.();
      } else begin(true);
      if (state !== "updating") say("starting");
    },
    rest() {
      run = null;
      last?.abort();
      last = null;
      state = "up";
    },
  };
}
