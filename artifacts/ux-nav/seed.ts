/**
 * Seeds a throwaway Perry home with N chats before its server starts: bun artifacts/ux-nav/seed.ts <home> <count>.
 * Run as its own process, so its SQLite handle is closed before the server opens the file. The newest 40 chats
 * get a thread of 30 messages each, so opening one shows a transcript; the rest are titles only, as old chats are
 * in the list. Every 400th is pinned.
 */
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const [home, countArg = "5000"] = process.argv.slice(2);
if (!home) throw new Error("usage: seed.ts <home> <count>");
const count = Number(countArg);
mkdirSync(home, { recursive: true });
const [{ Runtime }, { default: schema }, { modules }, { prepareCredentialKey }] = await Promise.all([
  import("../../server/runtime"), import("../../convex/schema"), import("../../server/modules"), import("../../server/credential-encryption"),
]);
const sql = new DatabaseSync(join(home, "perry.sqlite"));
// The key the server would make for a new home, written where it reads it (credential-key).
prepareCredentialKey(sql, home);
const rt = new Runtime(sql, schema as never, modules, { storageDir: join(home, "storage") });
await rt.stop();
const db = rt.store;
const now = Date.now();
await rt.exclusive(() => {
  sql.exec("BEGIN");
  try {
    db.insert("installation", { defaultEngine: "codex", onboarding: "skipped", createdAt: now });
    for (let i = 0; i < count; i++) {
      const talked = i < 40;
      const threadId = talked ? db.insert("agentThreads", { userId: "web:dashboard", title: `Chat ${i}` }) : `seed-thread-${i}`;
      db.insert("conversations", {
        channel: "web", externalId: `session:${threadId}`, threadId, title: `Seeded chat ${String(i).padStart(4, "0")}`,
        lastMessageAt: now - i * 60_000, seenAt: now - i * 60_000, pendingTurns: 0, access: "supervised",
        ...(i % 400 === 3 ? { pinnedAt: now - i } : {}),
      });
      if (talked) {
        for (let m = 0; m < 30; m++) {
          const role = m % 2 ? "assistant" : "user";
          const text = role === "user" ? `Question ${m} in chat ${i}` : `Answer ${m} in chat ${i}: ${"some words of a reply ".repeat(12)}`;
          db.insert("agentMessages", { threadId, userId: "web:dashboard", order: m, message: { role, content: text }, text });
        }
      }
    }
    sql.exec("COMMIT");
  } catch (error) { sql.exec("ROLLBACK"); throw error; }
});
sql.close();
console.log(`seeded ${count} chats`);
