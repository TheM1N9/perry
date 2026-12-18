// A throwaway Perry with chats full of media, for the phone's media viewer (see README.md). It starts a production Perry
// (its own PERRY_HOME, a free port) and its runner with the fake Grok agent (no model is called), makes the files with
// ffmpeg, sends the owner's as the phone would (generateUploadUrl, attachStorage, sendChat), has Perry reply with media
// it "made" (files in its home, named in its words with the agent's SAY, or attached), prints a pairing code and the
// address, and runs until stopped.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "../..");
const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "phone-media-viewer"));
const { perry, sleep, FAKE_AGENT } = await import(join(REPO, "artifacts", "engine-acp", "harness.ts"));

const files = mkdtempSync(join(tmpdir(), "pmv-files-"));
const ff = (...args: string[]) => {
  const ran = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`ffmpeg ${args.join(" ")}: ${ran.stderr}`);
};
const photos = ["harbour", "meadow", "dunes", "forest", "glacier", "sunset"].map((name, index) => {
  const path = join(files, `${name}.jpg`);
  // Landscape and portrait both, so the collage crops and the viewer fits each.
  const size = index % 3 === 1 ? "900x1200" : "1600x1200";
  ff("-f", "lavfi", "-i", `gradients=s=${size}:seed=${index * 7 + 3}:n=4:speed=0`, "-frames:v", "1", "-q:v", "3", path);
  return { path, name: `${name}.jpg`, mime: "image/jpeg" };
});
const videos = [["boat-ride", 6, "720x1280"], ["city-walk", 12, "1280x720"]].map(([name, seconds, size]) => {
  const path = join(files, `${name}.mp4`);
  ff("-f", "lavfi", "-i", `testsrc2=s=${size}:r=30:d=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=330:duration=${seconds}`,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-c:a", "aac", "-shortest", "-movflags", "+faststart", path);
  return { path, name: `${name}.mp4`, mime: "video/mp4" };
});
const audio = join(files, "standup-notes.m4a");
ff("-f", "lavfi", "-i", "sine=frequency=440:duration=9", "-c:a", "aac", audio);
// A one-page PDF, written by hand.
const pdf = join(files, "itinerary.pdf");
{
  const stream = "BT /F1 28 Tf 72 720 Td (Itinerary) Tj 0 -40 Td /F1 16 Tf (Day 1: harbour, Day 2: dunes) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  writeFileSync(pdf, body);
}
writeFileSync(join(files, "readme.txt"), "Photos from the trip.\n");
const zip = join(files, "trip-photos.zip");
if (spawnSync("zip", ["-j", "-q", zip, join(files, "readme.txt"), photos[0].path]).status !== 0) throw new Error("zip failed");

// The runner's world: only the fake Grok, a home of its own.
const world = mkdtempSync(join(tmpdir(), "pmv-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");
const runnerEnv = () => ({
  PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
});
const app = await perry({ name: "pmv", outDir: OUT, engine: "grok", runnerEnv, env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" }, host: "127.0.0.1" });
const { BASE, KEY, until } = app;
const call = app.call as <T = unknown>(path: string, args: Record<string, unknown>) => Promise<T>;
const server = app.start("server");
const stop = () => { server.kill("SIGTERM"); runner?.kill("SIGTERM"); rmSync(files, { recursive: true, force: true }); rmSync(world, { recursive: true, force: true }); rmSync(app.home, { recursive: true, force: true }); };
let runner: ReturnType<typeof app.start> | undefined;
process.on("SIGINT", () => { stop(); process.exit(0); });
process.on("SIGTERM", () => { stop(); process.exit(0); });
await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
runner = app.start("runner");
await until(async () => (await app.computers()).some((c: { online: boolean; engines: Array<{ kind: string; signedIn: boolean }> }) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok", 120);

const chat = await call<string>("dashboard:createChat", { key: KEY });
await call("dashboard:renameChat", { key: KEY, id: chat, title: "Weekend trip" });
async function send(text: string, list: Array<{ path: string; name: string; mime: string }>) {
  const messageKey = `pmv${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const attachmentIds: string[] = [];
  for (const file of list) {
    const url = await call<string>("dashboard:generateUploadUrl", { key: KEY });
    const uploaded = await fetch(url.startsWith("/") ? `${BASE}${url}` : url, { method: "POST", headers: { "content-type": file.mime }, body: readFileSync(file.path) });
    const { storageId } = await uploaded.json() as { storageId: string };
    attachmentIds.push(await call<string>("dashboard:attachStorage", { key: KEY, conversationId: chat, messageKey, storageId, name: file.name, mime: file.mime }));
  }
  await call("dashboard:sendChat", { key: KEY, id: chat, text, attachmentIds, messageKey, mode: "queue" });
  await sleep(300);
}
await send("Photos and videos from the weekend", [...photos.slice(0, 5), ...videos]);
await send("The view from the hotel", [photos[5]]);
await send("Notes from this morning", [{ path: audio, name: "standup-notes.m4a", mime: "audio/mp4" }]);
await send("The plan and the originals", [{ path: pdf, name: "itinerary.pdf", mime: "application/pdf" }, { path: zip, name: "trip-photos.zip", mime: "application/zip" }]);
const idle = async (id: string) => until(async () => !(await app.getChat(id)).isRunning, "the reply", 90);
await idle(chat);

// --- Perry's own media: files it made on the computer, named in its reply or attached to it ---------------------------
const made = join(home, "perry-made");
mkdirSync(made, { recursive: true });
const slides = Array.from({ length: 7 }, (_, index) => {
  const path = join(made, `slide-${index + 1}.png`);
  ff("-f", "lavfi", "-i", `gradients=s=1080x1350:seed=${index * 11 + 5}:n=3:speed=0`, "-frames:v", "1", path);
  return path;
});
const teaser = join(made, "teaser.mp4");
copyFileSync(videos[0].path, teaser);
const voiceover = join(made, "voiceover.m4a");
copyFileSync(audio, voiceover);
const brief = join(made, "brief.pdf");
copyFileSync(pdf, brief);
const cover = join(made, "cover.jpg");
copyFileSync(photos[2].path, cover);
const studio = await call<string>("dashboard:createChat", { key: KEY });
await call("dashboard:renameChat", { key: KEY, id: studio, title: "Launch carousel" });
const register = (path: string, messageKey: string, contentType: string) => call("dashboard:registerAttachment", {
  key: KEY, conversationId: studio, messageKey, localPath: path, fileName: path.split("/").pop(), contentType, size: statSync(path).size,
});
for (const path of slides) await register(path, "perry-made", "image/png");
await register(teaser, "perry-made", "video/mp4");
await register(voiceover, "perry-made", "audio/mp4");
await register(brief, "perry-made", "application/pdf");
await register(cover, "perryatt1", "image/jpeg");
await register(brief, "perryatt1", "application/pdf");
const say = async (markdown: string) => {
  await call("dashboard:sendChat", { key: KEY, id: studio, text: `SAY ${JSON.stringify(markdown)}` });
  await sleep(500);
  await idle(studio);
};
await say(`Here are the seven slides for the launch carousel:\n\n${slides.map((path, index) => `![Slide ${index + 1}](${path})`).join("\n")}\n\nSlide 3 has the most text; want me to tighten it?`);
await say(`I cut a ten-second teaser from the boat ride:\n\n[teaser.mp4](${teaser})\n\nThe voiceover is [voiceover.m4a](${voiceover}), and the shot list is in [brief.pdf](${brief}).`);
await say("The cover and the print-ready brief are attached.\n\n<!-- attachments: perryatt1 -->");
const { code } = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
const messages = (await app.messagesOf(chat)).filter((message: { role: string }) => message.role === "user");
const replies = (await app.messagesOf(studio)).filter((message: { role: string }) => message.role === "assistant");
writeFileSync(join(OUT, "seed.json"), JSON.stringify({ address: BASE, code, chat, studio, replies: replies.map((message: { text: string; attachments?: unknown[] }) => ({ text: message.text.slice(0, 120), files: message.attachments?.length ?? 0 })), messages: messages.map((message: { text: string; attachments?: unknown[] }) => ({ text: message.text, files: message.attachments?.length ?? 0 })) }, null, 2));
console.log(JSON.stringify({ address: BASE, code, chat, studio, messages: messages.length, replies: replies.length }));
// Until stopped: the phone reads from it.
await new Promise(() => {});
