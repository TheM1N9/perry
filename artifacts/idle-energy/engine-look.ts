// What one look at the engines costs (the runner's heartbeat used to make one every 30 s; issue #736): every engine's
// status(), as the runner asks it, N times `gap` ms apart, on a temp PERRY_HOME with no engine signed in. Run under
// /usr/bin/time, whose user + sys include the CLIs each look starts and waits for (versions, sign-ins, model lists):
//
//   bash -c 'T=$(mktemp -d); for a in "1 0" "3 30000"; do PERRY_HOME=$T CODEX_HOME=$T/codex CLAUDE_CONFIG_DIR=$T/claude \
//     /usr/bin/time -l bun artifacts/idle-energy/engine-look.ts $a; done; rm -rf $T'
//
// The difference between the two runs' CPU, halved, is one more look once the engines are warm.
import { createEngines } from "../../runner/engines";

const engines = createEngines({ warn: () => {} });
const n = Number(process.argv[2] ?? 1), gap = Number(process.argv[3] ?? 0);
for (let i = 0; i < n; i++) {
  if (i) await new Promise((done) => setTimeout(done, gap));
  const started = performance.now();
  await Promise.all([...engines.values()].map((engine) => engine.status().catch(() => null)));
  console.log(`look ${i}: ${Math.round(performance.now() - started)} ms`);
}
for (const engine of engines.values()) (engine as { kill?: () => void }).kill?.();
process.exit(0);
