import { lstatSync, opendirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { makeZip } from "client-zip";
import { PATHS } from "../runner/home";
import { decryptCredential } from "../convex/lib/credential-encryption";
import { scrub, type SavedValue } from "../convex/lib/secrets";

// Only owner data. Never walk the schema or dump the installation, provider
// sessions, vault, pairing state, vectors, raw tool traces or arbitrary files.
const sections = [
  ["chats", "conversations", "title channel threadId engine model effort access jobId taskId projectId contactId parentConversationId lastMessageAt pinnedAt settledAt"],
  ["messages", "agentMessages", "threadId order message ownerReaction perryReaction provider model"],
  ["questions", "userQuestions", "conversationId questions answers status createdAt"],
  ["interactiveAnswers", "interactiveAnswers", "conversationId revision definition values answeredAt createdAt updatedAt"],
  ["interactiveSources", "interactiveSources", "conversationId label url fetchedAt"],
  ["library", "library", "name contentType kind size by from how conversationId messageKey projectId jobId taskId createdAt versionOf versionRoot versionLabel role"],
  ["attachments", "chatAttachments", "conversationId messageKey libraryId fileName contentType size createdAt removedAt"],
  ["meetings", "meetings", "title status noteId startedAt endedAt attendees attendeeEmails peopleIds speakers typed typedMarks template actions followUp speech droppedMs"],
  ["transcripts", "meetingSegments", "meetingId seq source speaker startMs endMs text"],
  ["notes", "notes", "title content revision kind day person aliases contactId projectId conversationId pinned pinnedSections by createdAt updatedAt"],
  ["noteVersions", "riffVersions", "noteId title content kind label at"],
  ["todos", "todos", "title dueAt repeat doneAt by createdAt updatedAt"],
  ["memories", "memories", "text tags source kind day origin createdAt editedAt confirmedAt archivedAt supersededBy projectId conversationId pageId section about eventAt expiresAt type order answerSlot relation basedOn todoId"],
  ["people", "contacts", "name person channel kind handle status brief mergedInto linkedTo createdAt updatedAt"],
  ["jobs", "jobs", "name routine schedule runAt trigger prompt enabled builtin engine model noteId conversationId nextRunAt lastRunAt lastResult createdAt"],
  ["projects", "projects", "name instructions createdAt updatedAt"],
  ["tasks", "tasks", "title prompt projectId dependsOn status goalId origin conversationId answer steering plan question result createdAt updatedAt"],
  ["monitors", "monitors", "title origin url condition value intervalMinutes active lastCheckedAt nextCheckAt lastObservation firedAt createdAt"],
  ["goals", "goals", "title description milestones status createdAt updatedAt archivedAt"],
  ["persona", "persona", "kind text name personality by createdAt"],
  ["approvals", "approvalRules", "runnerId kind command prefix cwd pathPrefix learnable paused approvals uses lastUsedAt createdAt"],
  ["settings", "installation", "ownerName timezone ownerChannel homeChannel defaultAccess defaultEngine guestEngine askEngine telegramApprovals autoSettleDays deleteSettledDays archiveAfterDays quietHours dailyLimit briefAt notices quietImportant screenshotRetention screenLook meetingHeadsUp meetingNotice meetingSpeech meetingEngine meetingVoiceMemory learnPeople meetingTemplates autoUpdate wake shortcuts"],
  ["writing", "writing", "learnAnswers learnWords style words learned"],
  ["rhythm", "rhythm", "disabled days tastes start stop offer"],
  ["skills", "skills", "folder instructions"],
] as const;

type Row = Record<string, unknown>;

function redactor(db: DatabaseSync) {
  const values: SavedValue[] = [];
  const short = new Set<string>();
  function remember(value?: string) {
    if (!value) return;
    if (/^\d{6,11}$/.test(value)) short.add(value);
    else if (value.length >= 6) values.push({ value, label: "" });
    else if (value.length >= 4 && /\d/.test(value) && /[a-z]/i.test(value)) short.add(value);
  }
  for (const table of ["vault", "secrets"] as const) {
    for (const row of db.prepare(`SELECT doc FROM doc_${table}`).iterate()) remember(decryptCredential(table, JSON.parse(String(row.doc)).value));
  }
  for (const row of db.prepare("SELECT json_extract(doc, '$.token') AS token FROM doc_runners").iterate()) remember(row.token as string);
  for (const row of db.prepare("SELECT json_extract(doc, '$.pairingCode') AS code FROM doc_installation").iterate()) remember(row.code as string);
  for (const [name, value] of Object.entries(process.env)) if (/(?:_KEY|_SECRET|_TOKEN|_PASSWORD)$/i.test(name)) remember(value);

  values.sort((a, b) => b.value.length - a.value.length);
  // Short PINs and ordinary words only count in credential context (scrub).
  // Distinctive short codes must be whole tokens, never fragments of IDs or dates.
  function clean(value: unknown): unknown {
    if (typeof value === "string") {
      let text = value;
      for (const item of values) if (text.includes(item.value)) text = text.replaceAll(item.value, "[redacted]");
      text = text.replace(/\b(?:v1|d1\.[\w-]+)\.\d{1,12}\.[\w-]{43}/g, "[redacted]");
      text = text.replace(/\b(?:dev_|pet_|sk[-_]|rk[-_]|gh[pousr]_|github_pat_)[a-zA-Z0-9_-]{12,}/g, "[redacted]");
      text = text.replace(/\b(?:authorization\s*:\s*(?:basic|bearer|digest)\s+|(?:set-)?cookie\s*:\s*[\w.-]+=)[^\r\n]+/gi, "[redacted]");
      text = text.replace(/\b(?:[\w-]*(?:password|passwd|secret|token|api[ _-]?key|private[ _-]?key|access[ _-]?key|authorization)|pwd|passphrase)\b["']?\s*[:=]\s*(?:(?:bearer|basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, "[redacted]");
      text = text.replace(/\b(?:key|signature|cookie)\b["']?\s*[:=]\s*["']?[\w.~+/-]{12,}=*/gi, "[redacted]");
      text = text.replace(/\bBearer\s+[a-z0-9._~+/-]{6,}=*/gi, "[redacted]");
      const safe = scrub(text, values).text;
      return short.size ? safe.replace(/[\p{L}\p{N}_-]+/gu, word => short.has(word) ? "[redacted]" : word) : safe;
    }
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !/(?:key|token|password|secret|authorization|cookie|credential|signature|pairing|config|instanceId|claim)$/i.test(key))
      .map(([key, item]) => [clean(key), clean(item)]));
  }
  return clean;
}

// Read only the top-level skill instructions, skipping links and supporting files.
function* skillDocuments(): Generator<Row> {
  if (!lstatSync(PATHS.skills, { throwIfNoEntry: false })?.isDirectory()) return;
  const dir = opendirSync(/*turbopackIgnore: true*/ PATHS.skills);
  try {
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const path = join(PATHS.skills, entry.name, "SKILL.md");
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info?.isFile() || info.nlink !== 1) continue;
      // Same ceiling as Perry's skill importer, even for files added by hand.
      if (info.size > 2 * 1024 * 1024) {
        yield { folder: entry.name, instructions: "Omitted because SKILL.md exceeds 2 MB." };
        continue;
      }
      yield { folder: entry.name, instructions: readFileSync(path, "utf8") };
    }
  } finally { dir.closeSync(); }
}

function* documents(db: DatabaseSync, table: string): Generator<Row> {
  if (table === "skills") return yield* skillDocuments();
  const order = table === "agentMessages" ? "json_extract(doc, '$.threadId'), json_extract(doc, '$.order')" : "_creationTime";
  for (const row of db.prepare(`SELECT _id, _creationTime, doc FROM doc_${table} ORDER BY ${order}`).iterate()) {
    const doc = JSON.parse(String(row.doc));
    if (table === "agentMessages" && !["user", "assistant"].includes(doc.message.role)) continue;
    if (table === "chatAttachments" && doc.screenshot && (!doc.screenshot.kept || doc.removedAt)) continue;
    doc.id = row._id;
    doc.createdAt ??= row._creationTime;
    yield doc;
  }
}

const label = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase());
// Quote the owner's text, including Markdown and HTML from outside, literally.
// A mail or chat message must not load remote images when the export opens.
const literal = (text: string) => text.replace(/[\\`*_{}[\]()<>#!|~]/g, "\\$&").replace(/\r?\n/g, "  \n");
function markdown(row: Row, depth = 0): string {
  return Object.entries(row).map(([field, value]) => {
    const prefix = "  ".repeat(depth) + "- **" + literal(label(field)) + "** ";
    if (value && typeof value === "object") return prefix + "\n" + markdown(value as Row, depth + 1);
    const text = field.endsWith("At") && typeof value === "number" && Number.isFinite(new Date(value).getTime())
      ? new Date(value).toISOString() : String(value ?? "");
    return prefix + literal(text).replaceAll("\n", "\n" + "  ".repeat(depth + 1)) + "\n";
  }).join("");
}

/** A separate read transaction keeps both formats consistent and never
 * holds the runtime's writer lock while a slow client reads the download. */
export function exportStream(path: string, signal: AbortSignal, release: () => void) {
  const db = new DatabaseSync(path, { readOnly: true });
  let closed = false;
  let idle: NodeJS.Timeout | undefined;
  let rows: Generator<Row> | undefined;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    signal.removeEventListener("abort", onAbort);
    try { rows?.return(undefined); } finally {
      try { db.close(); } finally { release(); }
    }
  }
  function* files() {
    db.exec("BEGIN");
    const clean = redactor(db);
    yield { name: "README.md", input: "# Your Perry\n\nEach section has JSON records and a readable Markdown copy. Match chats to messages by threadId and meetings to transcripts by meetingId. JSON times are milliseconds since 1970. Library and attachment records describe files without copying their contents. Skills include SKILL.md only. Internal logs, tool calls and sessions are excluded. Saved credentials and recognized secrets are withheld. Keep this personal archive private.\n" };
    for (const [name, table, fields] of sections) {
      if ((table === "rhythm" || table === "writing") && !db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get("doc_" + table)) continue;
      const columns = [...new Set([...fields.split(" "), "id", "createdAt"])];
      async function* records(json: boolean) {
        let buffer = json ? "[\n" : `# ${label(name)}\n\n`;
        let first = true;
        let slice = performance.now();
        if (closed) return;
        rows = documents(db, table);
        for (const doc of rows) {
          if (closed) return;
          const record: Row = {};
          for (const field of columns) if (field in doc) record[field] = clean(doc[field]);
          buffer += json ? (first ? "" : ",\n") + JSON.stringify(record) : markdown(record) + "\n---\n\n";
          first = false;
          if (buffer.length >= 32768) { yield buffer; buffer = ""; }
          if (performance.now() - slice >= 8) {
            await setImmediate();
            if (closed) return;
            slice = performance.now();
          }
        }
        yield buffer + (json ? "\n]\n" : first ? "No entries.\n" : "\n");
      }
      yield { name: name + ".json", input: records(true) };
      yield { name: name + ".md", input: records(false) };
    }
  }
  // client-zip reads each async iterable on demand, including during compression.
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try { reader = makeZip(files(), { compress: true }).getReader(); }
  catch (error) { close(); throw error; }
  function abort() {
    void reader.cancel().catch(() => {});
    close();
  }
  let output: ReadableStreamDefaultController<Uint8Array>;
  function onAbort() {
    abort();
    output.error(signal.reason);
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      output = controller;
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    async pull(controller) {
      clearTimeout(idle);
      try {
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (closed) return;
        if (chunk.done) { close(); controller.close(); return; }
        controller.enqueue(chunk.value);
        // Bound a stalled client's snapshot without timing out slow queries.
        idle = setTimeout(() => {
          abort();
          controller.error(new Error("Export stalled"));
        }, 120_000).unref();
      } catch (error) { close(); controller.error(error); }
    },
    cancel: abort,
  });
}
