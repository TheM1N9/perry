import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { makeZip } from "client-zip";
import { decryptCredential } from "../convex/lib/credential-encryption";
import { scrub, type SavedValue } from "../convex/lib/secrets";

// Only owner data. Never walk the schema or dump the installation, provider
// sessions, vault, pairing state, vectors, raw tool traces or files on disk.
const sections = [
  ["chats", "conversations", "title channel threadId engine model effort access jobId taskId projectId contactId parentConversationId lastMessageAt pinnedAt settledAt"],
  ["messages", "agentMessages", "threadId order message ownerReaction perryReaction provider model"],
  ["attachments", "chatAttachments", "conversationId messageKey fileName contentType size createdAt removedAt"],
  ["meetings", "meetings", "title status noteId startedAt endedAt attendees attendeeEmails speakers typed typedMarks template actions followUp speech droppedMs"],
  ["transcripts", "meetingSegments", "meetingId seq source speaker startMs endMs text"],
  ["notes", "notes", "title content revision kind day person aliases projectId conversationId pinned pinnedSections by createdAt updatedAt"],
  ["todos", "todos", "title dueAt repeat doneAt by createdAt updatedAt"],
  ["memories", "memories", "text tags source kind day origin createdAt editedAt confirmedAt archivedAt supersededBy projectId conversationId pageId section about eventAt expiresAt type"],
  ["people", "contacts", "name person channel kind handle status brief mergedInto linkedTo createdAt updatedAt"],
  ["jobs", "jobs", "name routine schedule runAt trigger prompt enabled builtin engine model noteId conversationId nextRunAt lastRunAt lastResult createdAt"],
  ["projects", "projects", "name instructions createdAt updatedAt"],
  ["goals", "goals", "title milestones status createdAt updatedAt archivedAt"],
  ["persona", "persona", "kind text name personality by createdAt"],
  ["approvals", "approvalRules", "kind command prefix cwd pathPrefix learnable paused approvals uses lastUsedAt createdAt"],
  ["settings", "installation", "ownerName timezone ownerChannel homeChannel defaultAccess defaultEngine guestEngine askEngine telegramApprovals autoSettleDays deleteSettledDays archiveAfterDays quietHours dailyLimit briefAt notices quietImportant screenLook meetingHeadsUp meetingNotice meetingSpeech meetingEngine meetingVoiceMemory learnPeople meetingTemplates autoUpdate wake shortcuts"],
  ["writing", "writing", "learnAnswers learnWords style words learned"],
  ["rhythm", "rhythm", "disabled days tastes start stop offer"],
] as const;

type Row = Record<string, unknown>;

function redactor(db: DatabaseSync) {
  const values: SavedValue[] = [];
  function remember(value?: string) {
    if (value && value.length >= 6) values.push({ value, label: "" });
  }
  for (const table of ["vault", "secrets"] as const) {
    for (const row of db.prepare(`SELECT doc FROM doc_${table}`).iterate()) remember(decryptCredential(table, JSON.parse(String(row.doc)).value));
  }
  for (const row of db.prepare("SELECT json_extract(doc, '$.token') AS token FROM doc_runners").iterate()) remember(row.token as string);
  for (const [name, value] of Object.entries(process.env)) if (/(?:_KEY|_SECRET|_TOKEN|_PASSWORD)$/i.test(name)) remember(value);

  values.sort((a, b) => b.value.length - a.value.length);
  function clean(value: unknown): unknown {
    if (typeof value === "string") {
      let text = value;
      // The vault's six-character minimum avoids blanking every occurrence
      // of a year or short PIN. Scrub shorter values in credential context.
      for (const item of values) if (text.includes(item.value)) text = text.replaceAll(item.value, "[redacted]");
      text = text.replace(/\b(?:dev_|pet_|sk[-_]|rk[-_]|gh[pousr]_|github_pat_)[a-zA-Z0-9_-]{12,}/g, "[redacted]");
      text = text.replace(/\b(?:[\w-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization|cookie)|pwd)\b["']?\s*[:=]\s*(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, "[redacted]");
      text = text.replace(/\bBearer\s+[a-z0-9._~+/-]{6,}=*/gi, "[redacted]");
      return scrub(text, values).text;
    }
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !/(?:key|token|password|secret|authorization|cookie|credential|signature|pairing|config|instanceId)$/i.test(key))
      .map(([key, item]) => [clean(key), clean(item)]));
  }
  return clean;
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
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    signal.removeEventListener("abort", abort);
    try { db.close(); } finally { release(); }
  }
  function* files() {
    db.exec("BEGIN");
    const clean = redactor(db);
    yield { name: "README.md", input: "# Your Perry\n\nEach section has JSON records and a readable Markdown copy. Match chats to messages by threadId and meetings to transcripts by meetingId. JSON times are milliseconds since 1970. Attachments list file names only. Saved credentials and recognized secrets are withheld. Keep this personal archive private.\n" };
    for (const [name, table, fields] of sections) {
      if ((table === "rhythm" || table === "writing") && !db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get("doc_" + table)) continue;
      const columns = fields.split(" ");
      const order = table === "agentMessages" ? "json_extract(doc, '$.threadId'), json_extract(doc, '$.order')" : "_creationTime";
      async function* records(json: boolean) {
        let buffer = json ? "[\n" : `# ${label(name)}\n\n`;
        let first = true;
        let slice = performance.now();
        for (const row of db.prepare(`SELECT _id, _creationTime, doc FROM doc_${table} ORDER BY ${order}`).iterate()) {
          if (closed) return;
          const doc = JSON.parse(String(row.doc));
          const record: Row = {};
          for (const field of columns) if (field in doc) record[field] = clean(doc[field]);
          record.id = row._id;
          record.createdAt ??= row._creationTime;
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
  // CompressionStream("deflate-raw") is unavailable on some older Nodes.
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try { reader = makeZip(files(), { compress: true }).getReader(); }
  catch (error) { close(); throw error; }
  function abort() {
    void reader.cancel().catch(() => {});
    close();
  }
  signal.addEventListener("abort", abort, { once: true });
  return new ReadableStream<Uint8Array>({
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
