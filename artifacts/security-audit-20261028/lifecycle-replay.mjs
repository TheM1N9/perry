// Real pollTelegram lifecycle, no provider traffic or database. Inventory: failure-cases.md.
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { writeFileSync } from 'node:fs';
import { pollTelegram } from '../../server/telegram.ts';
const nativeTimer = globalThis.setTimeout;
const NativeController = globalThis.AbortController;
let queries = 0; let stop; let finish; const controllers = [];
const complete = new Promise(done => { finish = done; });
globalThis.AbortController = class extends NativeController { constructor() { super(); controllers.push(this); } };
const result = { scope: 'Actual Telegram idle polling loop and native abortable delays with a synthetic no-token runtime' };
try {
  // With no token the loop waits for a saved one (runtime.whenChanged); here no token is ever saved, so each wait ends
  // at its timeout, made short, and its listener on the signal goes with it, as the real one's does.
  const whenChanged = (_tables, _ms, signal) => new Promise(done => {
    if (signal?.aborted) return done();
    const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', end); done(); };
    const timer = nativeTimer(end, 20);
    signal?.addEventListener('abort', end, { once: true });
  });
  stop = pollTelegram({ whenChanged, runQuery: async () => {
    if (++queries === 3) {
      result.idleCycles = queries - 1;
      // The stop controller is the first made; the cycle under way holds one listener on it, earlier cycles none.
      result.abortListenersRetainedBeforeStop = getEventListeners(controllers[0].signal, 'abort').length - 1;
      stop(); finish();
    }
    return { value: null };
  } });
  let watchdog;
  try { await Promise.race([complete, new Promise((_, reject) => { watchdog = nativeTimer(() => reject(Error('Lifecycle replay timed out')), 35000); })]); }
  finally { clearTimeout(watchdog); }
  // Let the loop finish its post-query continuation after the stop.
  await new Promise(done => nativeTimer(done, 20));
  result.abortListenersAfterStop = controllers.reduce((sum, one) => sum + getEventListeners(one.signal, 'abort').length, 0);
  assert.equal(result.abortListenersRetainedBeforeStop, 0);
  assert.equal(result.abortListenersAfterStop, 0);
  result.completed = true; result.protectionPassed = true;
} catch (error) { result.completed = false; result.error = String(error); }
finally {
  stop?.(); globalThis.setTimeout = nativeTimer; globalThis.AbortController = NativeController;
  writeFileSync(new URL('./lifecycle-result.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
}
console.log(JSON.stringify(result)); process.exitCode = result.completed ? 0 : 1;
