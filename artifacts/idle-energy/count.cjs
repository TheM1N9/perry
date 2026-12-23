// Loaded into next-server by attribute.ts (NODE_OPTIONS=--require): what runs in it while Perry is idle. SIGUSR2 starts a
// window; the next SIGUSR2 writes it to COUNT_OUT. Per window: the process's CPU time; backend calls by name, with the CPU
// used until each settled (approximate: anything else running meanwhile counts too, which at rest is little); change
// events by table; and timers fired by where they were set, with the CPU their callbacks used. Never in a release.
const { writeFileSync } = require("node:fs");
const fires = new Map(), calls = new Map(), changes = new Map(), timerCpu = new Map(), callCpu = new Map();
const add = (map, key, value = 1) => map.set(key, (map.get(key) ?? 0) + value);
const cpuUs = () => { const used = process.cpuUsage(); return used.user + used.system; };
// The first frames outside Node and this file: enough to find the timer in the bundle (paths are cut at .next/).
const site = () => (new Error().stack ?? "").split("\n").slice(3).filter((line) => !/node:internal|count\.cjs/.test(line)).slice(0, 3)
  .map((line) => line.trim().replace(/\/\S*?\/(\.next|node_modules)\//g, "$1/")).join(" | ");
for (const name of ["setTimeout", "setInterval"]) {
  const original = globalThis[name];
  globalThis[name] = function (callback, ...rest) {
    if (typeof callback !== "function") return original.call(this, callback, ...rest);
    const where = `${name} ${rest[0] ?? 0}ms ${site()}`;
    return original.call(this, function (...args) {
      add(fires, where);
      const start = cpuUs();
      try { return callback.apply(this, args); } finally { add(timerCpu, where, cpuUs() - start); }
    }, ...rest);
  };
}
const promises = require("node:timers/promises");
const delay = promises.setTimeout;
// Promise timers are counted when set (a loop sets one each turn), not timed: their callers are async.
promises.setTimeout = function (ms, ...rest) { add(fires, `delay ${ms}ms ${site()}`); return delay.call(this, ms, ...rest); };

let hooked = false;
const hook = () => {
  const runtime = globalThis.__perry?.runtime;
  if (!runtime || hooked) return;
  hooked = true;
  for (const method of ["runMutation", "runQuery", "runAction"]) {
    const original = runtime[method];
    runtime[method] = function (name, ...rest) {
      const key = `${method} ${name}`;
      add(calls, key);
      const start = cpuUs();
      const result = original.call(this, name, ...rest);
      const settled = () => add(callCpu, key, cpuUs() - start);
      Promise.resolve(result).then(settled, settled);
      return result;
    };
  }
  runtime.events.on("change", (tables) => { for (const table of tables) add(changes, table); });
};
let open = false, openedAt = 0, cpuAtOpen = 0;
process.on("SIGUSR2", () => {
  hook();
  if (!open) {
    for (const map of [fires, calls, changes, timerCpu, callCpu]) map.clear();
    open = true; openedAt = Date.now(); cpuAtOpen = cpuUs();
    return;
  }
  open = false;
  const sorted = (map, scale = 1) => Object.fromEntries([...map].sort((a, b) => b[1] - a[1]).map(([key, value]) => [key, Math.round(value / scale * 10) / 10]));
  writeFileSync(process.env.COUNT_OUT, JSON.stringify({
    seconds: (Date.now() - openedAt) / 1000, processCpuMs: Math.round((cpuUs() - cpuAtOpen) / 100) / 10,
    calls: sorted(calls), callCpuMs: sorted(callCpu, 1000), changes: sorted(changes), timers: sorted(fires), timerCpuMs: sorted(timerCpu, 1000),
  }, null, 1));
});
