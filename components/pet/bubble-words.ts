/** The words in the pet's bubbles, made readable: a command or a chat named after one is said as a sentence, and cut cleanly. */

/** `text` on one line, cut at a word (never mid-word) to at most `max` letters, with an ellipsis. */
export function oneLine(text: string, max = 48): string {
  const plain = text.replace(/\s+/g, " ").trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, "")}…`;
}

/** The program and its first word: "RUN git push origin main --force" is "git push". Names the command, not its arguments. */
export function commandHead(command: string): string {
  const words = command.replace(/^\s*RUN\s+/, "").trim().split(/\s+/)
    // An environment assignment before the program (CI=1 pnpm test) is not what runs.
    .filter((word, index, all) => !(/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) && all.slice(0, index + 1).every((before) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(before))));
  const [program, next] = words;
  if (!program) return "a command";
  const program1 = program.split("/").pop() ?? program;
  return next && !next.startsWith("-") ? `${program1} ${next}` : program1;
}

/** A chat's name as the bubble says it: a name that is a command ("RUN git push origin main") is the program and what it does ("git push"), the rest is cut. */
export function chatName(title: string): string {
  return /^\s*RUN\s+\S/.test(title) ? commandHead(title) : oneLine(title);
}

/** A notice's words, as one line: a command spelled out in it ("New in RUN git push origin main") is cut to its program and what it does, and the line is cut at a word. */
export function noticeWords(text: string, max = 90): string {
  return oneLine(text.replace(/\bRUN\s+(\S[^\n]*)/g, (_, command: string) => commandHead(command)), max);
}

/** "Studio Mac wants to run git push": who asks, and what for. A command names its program; the rest says its kind. */
export function askTitle(runner: string, kind: string, what: string, title: string): string {
  // Only a plain command is named: with a pipe, a second command, a substitution or a redirect, the program is not all there is, and the headline says only what the full text below it spells out.
  const plain = kind === "command" && !/[;&|<>$`()\n\\]/.test(title);
  return `${oneLine(runner, 28)} wants to ${plain ? `run ${commandHead(title)}` : what}`;
}
