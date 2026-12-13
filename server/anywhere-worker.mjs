/**
 * "Reach Perry from anywhere", its own process (server/anywhere.ts starts and watches it): an iroh endpoint that
 * paired phones dial by Perry's public key, from any network, directly or through a relay. Traffic is encrypted
 * between the phone and this process; a relay can't read it.
 *
 * Each stream a phone opens is one HTTP/1.1 connection, read by Node's own HTTP server. What the phone app uses
 * (ROUTES) is passed to Perry's port on this computer with only the headers in PASS, and marked with the phone it came
 * from, which Perry checks the request's key against (server/devices.ts keyIsTheirs). Everything else is a 404 here.
 *
 * A process apart, because it runs native code on what strangers send: a crash leaves Perry running, and it is given
 * none of Perry's secrets but its own key. Plain JavaScript run by Node as it is, never bundled. It ends when the
 * server does, and writes nothing anywhere: no address, no key, no log.
 *
 * Messages in: { type: "start", key, relays, host, port, header, mark, phones }, then { type: "phones", phones } with
 * the phones let in now, as [endpoint id, device id], and { type: "stop" }. Out: { type: "endpoint", endpoint },
 * { type: "relay", connected } as a relay is reached or lost, { type: "failed", why }.
 */
import { createServer, request } from "node:http";
import { Duplex } from "node:stream";

/** What both ends say they speak; the phone app's is the same. */
const ALPN = [...Buffer.from("perry/phone/1")];
const CHUNK = 64 * 1024;
/** Requests one phone has open at once, and requests and connections it may start in a minute. */
const STREAMS = 32;
const PER_MINUTE = 1500;
/** Change streams of those: Perry has 32 for everyone, the dashboard among them. */
const CHANGE_STREAMS = 4;
const CONNECTIONS_PER_MINUTE = 60;
/** Connections one phone may have half made. */
const HANDSHAKES = 4;
/** Direct addresses remembered for one phone: those its last few networks gave it. */
const ADDRESSES = 8;

const ID = "[A-Za-z0-9_-]{1,128}";
/** What the phone app asks Perry for (mobile/src), and nothing else. */
const ROUTES = [
  ["GET", /^\/api\/export$/],
  ["GET", /^\/api\/version$/],
  ["POST", /^\/api\/backend\/call$/],
  ["GET", /^\/api\/backend\/events$/],
  ["POST", /^\/api\/backend\/storage\/upload$/],
  ["GET", new RegExp(`^/api/backend/storage/${ID}$`)],
  ["GET", new RegExp(`^/api/media/(library/|workspace/)?${ID}$`)],
  // The app's own updates: signed code, public, asked for by Expo's library before any of the app's runs.
  ["GET", /^\/api\/phone-app(\/(?!\.)[A-Za-z0-9._-]{1,200}){0,6}$/],
];
/** Headers Expo's library chooses an update by, passed on for those alone. */
const UPDATES = /^\/api\/phone-app(\/|$)/;
/** The only headers passed on, so nothing a phone sends can pose as the dashboard or as this computer. */
const PASS = ["accept", "accept-encoding", "authorization", "content-type", "content-length", "range", "if-none-match"];
/** Headers of Perry's answer that stay here: a session is never given out, and Node frames the answer itself. */
const KEEP = new Set(["set-cookie", "connection", "keep-alive", "transfer-encoding"]);

const reason = (text) => [...Buffer.from(text)];
const say = (message) => { if (process.connected) process.send(message, () => { /* the server is going: "disconnect" follows */ }); };

/** The phones let in, by endpoint id: { device, connection, addresses, changes, handshakes, window, requests, connections }. Replaced whole with each list. */
let phones = new Map();
let perry = null;
let endpoint = null;
let relayWatch = null;

function letIn(list) {
  const next = new Map();
  for (const [id, device] of list) {
    const known = phones.get(id);
    // The same phone keeps its connection and its counts; as another device, it connects again.
    next.set(id, known?.device === device ? known : { device, connection: null, addresses: known?.addresses ?? new Set(), changes: 0, handshakes: 0, window: 0, requests: 0, connections: 0 });
  }
  const before = phones;
  phones = next;
  for (const [id, phone] of before) if (next.get(id) !== phone) phone.connection?.close(3n, reason("removed"));
}

/** One more request or connection by this phone, if it has any left this minute. */
function spend(phone, what, most) {
  const now = Date.now();
  if (now < phone.window || now - phone.window >= 60_000) { phone.window = now; phone.requests = 0; phone.connections = 0; }
  return phone[what] < most && Boolean(++phone[what]);
}

/** An iroh stream as a Node one. The binding takes and gives plain arrays of numbers, not Buffers. */
function duplexOf({ send, recv }) {
  const stream = new Duplex({
    allowHalfOpen: true,
    read() {
      recv.read(CHUNK).then((bytes) => this.push(bytes?.length ? Buffer.from(bytes) : null), (error) => this.destroy(error));
    },
    write(chunk, _encoding, done) { send.writeAll(Array.from(chunk)).then(() => done(), done); },
    final(done) { send.finish().then(() => done(), () => done()); },
    destroy(error, done) {
      // Both halves are told, so the phone sees the end at once. Not waited for: the binding holds the receiving half
      // while a read is pending, and that ends with the reset.
      void Promise.allSettled([this.writableFinished ? null : send.reset(0n), recv.stop(0n)]);
      done(error);
    },
  });
  // What Node's HTTP server calls after a last answer, as a net.Socket has it. Without it only the sending half ends, and
  // the rest of an upload refused early would hold the stream open, neither read nor stopped.
  stream.destroySoon = () => stream.end(() => stream.destroy());
  // Also as a net.Socket has it: Node sets it between two requests, for as long as it keeps a connection that waits for the
  // next one. Without it the phone's unused http connections would hold its iroh connection, and a relay, for minutes.
  let timer;
  stream.setTimeout = (ms) => { clearTimeout(timer); if (ms && !stream.destroyed) timer = setTimeout(stream.destroySoon, ms); return stream; };
  stream.once("close", () => clearTimeout(timer));
  return stream;
}

const http = createServer((incoming, outgoing) => {
  const { socket, socket: { phone } } = incoming;
  // One at a time down a stream, so that counting streams counts requests: Node would start every one sent ahead, and
  // never say that those still waiting their turn had closed.
  if (socket.answering) { socket.destroy(); return; }
  socket.answering = true;
  outgoing.once("close", () => { socket.answering = false; });
  const refuse = (status, error, headers) => {
    if (outgoing.headersSent) { outgoing.destroy(); return; }
    outgoing.writeHead(status, { "content-type": "application/json", connection: "close", ...headers });
    outgoing.end(JSON.stringify({ error }));
  };
  // As Perry says it himself (server/request-limits.ts), so the app waits as it does for him.
  const tooMany = (seconds, limit) => refuse(429, "Perry is handling too many requests. Try again shortly.", { "retry-after": String(seconds), "x-perry-admission": limit });
  if (!spend(phone, "requests", PER_MINUTE)) return tooMany(Math.max(1, Math.ceil((phone.window + 60_000 - Date.now()) / 1000)), "minute");
  // Matched as it was sent: an address written any other way (.., %2e, a whole URL) matches nothing.
  const path = incoming.url.split("?", 1)[0];
  if (!ROUTES.some(([method, route]) => method === incoming.method && route.test(path))) return refuse(404, "Not found.");
  if (path === "/api/backend/events") {
    if (phone.changes >= CHANGE_STREAMS) return tooMany(5, "concurrent");
    phone.changes++;
    outgoing.once("close", () => { phone.changes--; });
  }
  // Named and forwarded as no address of this computer, beside the mark (server/session.ts cameFromAnywhere).
  const headers = { host: "phone.perry.invalid", "x-forwarded-for": "0.0.0.0", [perry.header]: `${perry.mark}.${phone.device}` };
  for (const name of PASS) if (incoming.headers[name] !== undefined && !(incoming.method === "GET" && name === "content-length")) headers[name] = incoming.headers[name];
  if (UPDATES.test(path)) for (const [name, value] of Object.entries(incoming.headers)) if (name.startsWith("expo-")) headers[name] = value;
  // Asked to close, Perry would reset an upload he refuses early, and his answer could be lost with it. It is closed here.
  if (incoming.method === "POST") headers.connection = "keep-alive";
  let answered = false;
  // A connection of its own each time: one kept open can be closed by Perry just as a request is written to it.
  const on = request({ host: perry.host, port: perry.port, method: incoming.method, path: incoming.url, headers, agent: false }, (reply) => {
    answered = true;
    // Refused before all of it was sent: the rest is stopped once the answer is out (destroySoon).
    if (!incoming.complete) outgoing.setHeader("connection", "close");
    outgoing.writeHead(reply.statusCode, Object.fromEntries(Object.entries(reply.headers).filter(([name]) => !KEEP.has(name))));
    outgoing.flushHeaders(); // The change stream's first bytes may be a while.
    reply.on("error", () => outgoing.destroy());
    reply.pipe(outgoing);
  });
  // Once he has answered, the answer's own end is what counts: he may refuse an upload before all of it was sent.
  on.on("error", () => { if (!answered) refuse(502, "Perry didn't answer. Try again."); });
  outgoing.on("close", () => on.destroy());
  incoming.on("error", () => on.destroy());
  // A read has no body: Node would pass one on unframed, for Perry to take for another request, without the mark.
  if (incoming.method === "GET") { incoming.resume(); on.end(); } else incoming.pipe(on);
});

/**
 * The phone a call is from, before anything is said back; undefined for a stranger, who gets no answer at all and
 * can't tell that Perry is here. A phone's first call comes through a relay, which names its key: the public record of
 * Perry's key holds a relay, never this computer's address. Calling again while it still has a direct path, it comes
 * straight from the address and port it had there. Either way the handshake then has to prove the key.
 */
function callerOf(from) {
  if (from.kind === "relay") return phones.get(from.endpointId);
  if (from.kind === "ip") for (const phone of phones.values()) if (phone.addresses.has(from.addr)) return phone;
}

/** The direct addresses a phone's proven connection uses, newest last. Each is one phone's: a router gives it to another in time. */
function remember(phone, paths) {
  for (const path of paths) if (path.isIp) {
    for (const any of phones.values()) any.addresses.delete(path.remoteAddr);
    phone.addresses.add(path.remoteAddr);
  }
  for (const oldest of phone.addresses) if (phone.addresses.size > ADDRESSES) phone.addresses.delete(oldest); else break;
}

async function serve(incoming) {
  const phone = callerOf(await incoming.remoteAddr());
  if (!phone || phone.handshakes >= HANDSHAKES || !spend(phone, "connections", CONNECTIONS_PER_MINUTE)) return await incoming.ignore();
  phone.handshakes++;
  let connection;
  // The whole handshake, before anything is read: no early data (0-RTT), which could be replayed.
  try { connection = await (await incoming.accept()).connect(); } finally { phone.handshakes--; }
  // Now its key is proven, not only named; and the phone may have been removed meanwhile.
  if (phones.get(connection.remoteId().toString()) !== phone) { connection.close(1n, reason("not paired")); return; }
  connection.setMaxConcurrentBiStreams(BigInt(STREAMS));
  connection.setMaxConcurrentUniStreams(0n);
  phone.connection?.close(2n, reason("replaced"));
  phone.connection = connection;
  const pathWatch = connection.watchPaths((error, paths) => { if (!error) remember(phone, paths); });
  let streams = 0;
  try {
    for (;;) {
      const stream = duplexOf(await connection.acceptBi());
      stream.on("error", () => { /* the phone went, or left a request: its own end is enough */ });
      if (streams >= STREAMS) { stream.destroy(); continue; }
      streams++;
      stream.once("close", () => { streams--; });
      stream.phone = phone;
      http.emit("connection", stream);
    }
  } catch { /* closed, by either end */ } finally {
    void pathWatch.stop().catch(() => {});
    if (phone.connection === connection) phone.connection = null;
  }
}

async function start({ key, relays, host, port, header, mark, phones: list }) {
  perry = { host, port, header, mark };
  letIn(list);
  let iroh;
  try { iroh = await import("@number0/iroh"); } catch { say({ type: "failed", why: "load" }); return stop(1); }
  try {
    endpoint = await iroh.Endpoint.bind({ secretKey: [...Buffer.from(key, "hex")], alpns: [ALPN] }, relays ? iroh.RelayMode.customFromUrls(relays) : undefined);
  } catch { say({ type: "failed", why: "bind" }); return stop(1); }
  say({ type: "endpoint", endpoint: endpoint.id().toString() });
  let connected = false;
  // The relays it is connected to, after an error or null (the binding's types leave that out). Held: a watcher nobody holds stops.
  relayWatch = endpoint.watchHomeRelay((error, urls) => {
    if (error) return;
    if (connected === urls.length > 0) return;
    connected = urls.length > 0;
    say({ type: "relay", connected });
  });
  for (let incoming; (incoming = await endpoint.acceptNext());) serve(incoming).catch(() => { /* a handshake that failed */ });
  stop(1);
}

let stopping = false;
/** Phones are told, briefly, and the process ends whatever happens. */
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(code), 1000);
  void relayWatch?.stop().catch(() => {});
  Promise.resolve(endpoint?.close()).catch(() => {}).finally(() => process.exit(code));
}

process.on("message", (message) => {
  if (message.type === "start") void start(message);
  else if (message.type === "phones") letIn(message.phones);
  else if (message.type === "stop") stop();
});
// The server went away, however it went: nothing is left running for it.
process.on("disconnect", () => stop());
process.on("SIGTERM", () => stop());
process.on("SIGINT", () => stop());
