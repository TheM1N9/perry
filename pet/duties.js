/**
 * What the desktop app does for the owner whether or not the pet's window is
 * on screen. These used to live in the pet's page (components/pet/meetings.tsx
 * and pet.tsx), so with the pet turned off nothing answered the dashboard's
 * Start Notetaker, no calendar heads-up came, and Perry saw no computer to
 * listen on ("The desktop pet does the listening, and it isn't running").
 *
 * Run by pet/main.js while the desktop app is on. Fed by the desktop app's
 * one event stream (desktop/live.js reads meetings:pet and the shortcuts with
 * the tray's other queries), so nothing here polls Perry:
 *
 *   - a listening request from the dashboard (or the phone) starts the
 *     Notetaker here; Stop there stops it;
 *   - the calendar heads-up and "On a call?" settings go to the recording card
 *     (meeting-notice.js), which the pet's page used to keep fresh;
 *   - "Notes ready" is said for a meeting recorded here;
 *   - the Notetaker shortcut follows Settings;
 *   - while no page of the pet's is up, this computer checks in once a minute
 *     (todos:presence), so Perry knows someone is at it and that it can listen;
 *   - it says when the owner is on a call or recording one (todos:calling, again
 *     every half minute while it lasts), so Perry holds what can wait.
 *
 * Its one timer, and everything else, ends with dispose().
 */

/** The recording card drops the calendar settings it was given after 90 seconds; they are sent again well before. */
const RESEND_MS = 30_000;
/** As the pet's page does: Perry counts a computer gone after a few minutes without hearing from it. */
const PRESENCE_MS = 60_000;

/**
 * `call(path, args)` asks Perry (the key is added there). `meetings` is the
 * listener (listen.js), `notice` the recording card, `start(ask)` starts
 * listening as the menu does. `pageUp()` says whether the pet's page is up,
 * which then checks in itself, with whether the owner is talking to him.
 * `presence()` is what a check-in says besides: idle seconds and the hotkeys held.
 * `callActive()` says whether the call detector sees a call now.
 */
export function appDuties({ call, meetings, notice, start, listenKeys, saveListenHotkey, pageUp, presence, callActive, onError }) {
  let data = null;
  let paused = false;
  let connected = false;
  let disposed = false;
  /** The listening request already answered, so a refetch does not start it twice. */
  let answered = null;
  let stopAsked = null;
  let lastPresence = 0;
  let presenceBusy = false;
  /** What Perry was last told about a call (the detector's word is `callActive()`, notice-calls.js). */
  let callTold = false;
  let callToldAt = 0;
  let callBusy = false;

  const configure = () => {
    if (disposed || !data) return;
    notice.configure({ paused: paused || !connected, headsUp: data.headsUp === true, notice: data.notice === true, upcoming: data.upcoming ?? [] });
  };

  const checkIn = async () => {
    if (disposed || !connected || pageUp() || presenceBusy) return;
    presenceBusy = true;
    lastPresence = Date.now();
    try {
      await call("todos:presence", await presence());
    } catch (error) {
      // An older Perry, or one that went away: the next minute tries again; nothing to show the owner.
      if (!disposed) onError("Could not check in with Perry", error);
    } finally {
      presenceBusy = false;
    }
  };

  /** Whether the owner is on a call or recording one, told when it changes and renewed while it lasts. */
  const reportCall = () => {
    if (disposed || !connected || callBusy) return;
    const active = callActive() || ["starting", "listening"].includes(meetings.state().phase);
    if (active === callTold && (!active || Date.now() - callToldAt < RESEND_MS - 1000)) return;
    callBusy = true;
    let told = false;
    Promise.resolve(call("todos:calling", { active })).then(() => { callTold = active; callToldAt = Date.now(); told = true; }, (error) => {
      if (!disposed) onError("Could not tell Perry about the call", error);
    }).finally(() => {
      callBusy = false;
      // A call began or ended while that was in flight; a failed report waits for the next tick instead.
      if (told && !disposed) reportCall();
    });
  };

  const tick = () => {
    configure();
    reportCall();
    if (Date.now() - lastPresence >= PRESENCE_MS - 1000) void checkIn();
  };
  const timer = setInterval(tick, RESEND_MS);

  function update(next) {
    if (disposed) return;
    const wasConnected = connected;
    connected = next.connected === true;
    paused = next.paused === true;
    // The stream came back: say this computer is here now, rather than at the next minute.
    if (connected && !wasConnected) void checkIn();
    if (next.meetings !== undefined) data = next.meetings;
    configure();
    if (!data) return;
    const state = meetings.state();
    if (data.asked && data.asked.id !== answered && state.phase === "off") {
      answered = data.asked.id;
      void Promise.resolve(start({ askedId: data.asked.id })).catch((error) => onError("Could not start the Notetaker", error));
    }
    if (data.listening?.stopAsked && data.listening.id === state.id && state.phase === "listening" && stopAsked !== data.listening.id) {
      stopAsked = data.listening.id;
      void Promise.resolve(meetings.stop()).catch((error) => onError("Could not stop the Notetaker", error));
    }
    if (data.written) notice.written(data.written);
    const keys = next.shortcuts?.shortcuts?.listen;
    if (typeof keys === "string" && keys !== listenKeys.current()) {
      const result = listenKeys.change(keys);
      if (result.hotkey) saveListenHotkey(result.hotkey);
    }
  }

  return {
    update,
    /** The call detector saw a call begin or end. */
    calling: reportCall,
    /** For the end-to-end check (artifacts/one-app). */
    inspect: () => ({ data, connected, paused, answered, lastPresence }),
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      data = null;
      // Perry would hold things for three minutes more for a call that is over.
      if (callTold) Promise.resolve(call("todos:calling", { active: false })).catch(() => {});
      // The card stops offering to listen: nothing here would keep its settings fresh.
      notice.configure({ paused: true, headsUp: false, notice: false, upcoming: [] });
    },
  };
}
