const { chmodSync, statSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { createInterface } = require("node:readline");
// pnpm unpacks node-pty's prebuilt spawn-helper without its execute bit, and on a Mac every terminal then fails with
// "posix_spawnp failed". Set here, where node-pty is loaded, so installs made before this line are put right too.
if (process.platform === "darwin") {
  try {
    const helper = join(dirname(require.resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    if ((statSync(helper).mode & 0o111) === 0) chmodSync(helper, 0o755);
  } catch {
    // No prebuilt one (built from source) or not this user's to change: node-pty says why if a terminal fails.
  }
}
const { spawn } = require("node-pty");
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let terminal;
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
lines.on("line", line => {
  try {
    const request = JSON.parse(line);
    if (request.kind === "open" && !terminal) {
      terminal = spawn(request.file, request.args, request.options);
      terminal.onData(data => send({ kind: "data", data }));
      terminal.onExit(({ exitCode }) => { send({ kind: "exit", exitCode }); lines.close(); process.stdin.destroy(); });
      send({ kind: "ready" });
    } else if (request.kind === "write") terminal?.write(request.text);
    else if (request.kind === "resize") terminal?.resize(request.cols, request.rows);
    else if (request.kind === "close") terminal?.kill();
  } catch (error) { send({ kind: "error", message: error.message }); terminal?.kill(); process.exitCode = 1; lines.close(); process.stdin.destroy(); }
});
lines.on("close", () => { terminal?.kill(); });
process.on("exit", () => { terminal?.kill(); });
