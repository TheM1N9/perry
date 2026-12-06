/**
 * A phone, for run.ts: an iroh endpoint with a key of its own, and a listener on this computer's loopback whose every
 * connection is one stream to Perry, as the phone app's native module is. Bytes go through as they are, so a request
 * can be as odd as the check needs.
 *
 *   node phone.mjs '{"key":"<hex>","perry":"<endpoint id>"}'                 found as a phone finds Perry, by its key
 *   node phone.mjs '{"key":"…","perry":"…","direct":"127.0.0.1:1234"}'      knocking on that port, with no relay
 *
 * Says one JSON line for each thing that happens. "dial", "open <n>" and "end" on its input do those.
 */
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { Endpoint, EndpointAddr, EndpointId, presetMinimal, RelayMode } from "@number0/iroh";

const { key, perry, direct } = JSON.parse(process.argv[2]);
const ALPN = [...Buffer.from("perry/phone/1")];
const say = (event, more = {}) => console.log(JSON.stringify({ event, ...more }));

let endpoint;
if (direct) {
  const builder = Endpoint.builder();
  presetMinimal(builder);
  builder.secretKey([...Buffer.from(key, "hex")]);
  builder.relayMode(RelayMode.disabled());
  endpoint = await builder.bind();
} else {
  endpoint = await Endpoint.bind({ secretKey: [...Buffer.from(key, "hex")] });
  await endpoint.online();
}
let connection = null;

async function dial() {
  const started = performance.now();
  try {
    const made = await endpoint.connect(new EndpointAddr(EndpointId.fromString(perry), null, direct ? [direct] : null), ALPN);
    connection = made;
    say("connected", { ms: Math.round(performance.now() - started) });
    made.closed().then((why) => { if (connection === made) connection = null; say("closed", { why: String(why).slice(0, 120) }); });
    // Which way it goes, and whether at Perry's own port; never an address.
    for (let n = 0; n < 20 && connection === made; n++) {
      const used = made.paths().find((path) => path.isSelected);
      if (used?.isIp) { say("direct", { ms: Math.round(performance.now() - started) }); break; }
      await new Promise((done) => setTimeout(done, 250));
    }
  } catch { say("no answer", { ms: Math.round(performance.now() - started) }); }
}

const proxy = createServer({ allowHalfOpen: true }, async (socket) => {
  socket.on("error", () => {});
  let stream;
  try { if (!connection) throw new Error("not connected"); stream = await connection.openBi(); } catch { socket.destroy(); return; }
  socket.on("data", (chunk) => { socket.pause(); stream.send.writeAll(Array.from(chunk)).then(() => socket.resume(), () => socket.destroy()); });
  socket.on("end", () => stream.send.finish().catch(() => {}));
  socket.on("close", () => { void Promise.allSettled([stream.send.reset(0n), stream.recv.stop(0n)]); });
  try {
    for (let bytes; (bytes = await stream.recv.read(65536))?.length;) if (!socket.write(Buffer.from(bytes))) await new Promise((done) => { socket.once("drain", done); socket.once("close", done); });
    socket.end();
  } catch { socket.destroy(); }
}).listen(0, "127.0.0.1", () => say("ready", { port: proxy.address().port, id: endpoint.id().toString() }));

createInterface({ input: process.stdin }).on("line", async (line) => {
  const [what, count] = line.split(" ");
  if (what === "dial") void dial();
  else if (what === "end") process.exit(0);
  else if (what === "open") {
    // Streams opened and never finished: how many Perry lets this phone have.
    let opened = 0;
    for (let n = 0; n < Number(count); n++) connection?.openBi().then((stream) => stream.send.writeAll([71])).then(() => { opened++; }, () => {});
    setTimeout(() => say("opened", { opened }), 3000);
  }
}).on("close", () => process.exit(0));
