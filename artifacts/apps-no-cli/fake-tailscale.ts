/**
 * A stand-in for the `tailscale` command, first on PATH while the check runs, so nothing reaches the real tailnet
 * of whoever runs it. It answers `status --json` as a signed-in computer with HTTPS certificates, keeps what
 * `serve` sets in a file, and logs every call. FAKE_TAILSCALE_DIR names its folder.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_TAILSCALE_DIR!;
const args = process.argv.slice(2);
appendFileSync(join(dir, "calls.log"), `${args.join(" ")}\n`);
const NAME = "perry-e2e.tail-e2e.ts.net";
const file = join(dir, "serve.json");
const serve = () => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};

if (args[0] === "status") {
  console.log(JSON.stringify({ BackendState: "Running", Self: { DNSName: `${NAME}.`, TailscaleIPs: [] }, CertDomains: [NAME] }));
} else if (args[0] === "serve" && args[1] === "status") {
  console.log(JSON.stringify(serve()));
} else if (args[0] === "serve" && args.at(-1) === "off") {
  writeFileSync(file, "{}");
} else if (args[0] === "serve" && args.includes("--bg")) {
  const target = args.at(-1);
  writeFileSync(file, JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: target } } } } }));
  console.log(`Available within your tailnet:\n\nhttps://${NAME}/\n|-- proxy ${target}`);
} else {
  console.error(`fake tailscale: ${args.join(" ")} is not faked`);
  process.exit(1);
}
