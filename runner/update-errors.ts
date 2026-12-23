/**
 * Why an engine's update or install failed, from what its command printed (versions.ts, runUpdate), said in
 * one sentence with what to do. The runner writes the sentence as the update's error, which Settings shows;
 * what it printed stays under Technical details.
 */

export type UpdateFailure = { kind: "permission" | "offline" | "missing" | "busy" | "space"; program?: string };

/** The programs updates run (versions.ts, OWN and perryInstall), for "not found" said by a shell or by Windows. */
const PROGRAMS = "npm|pnpm|bun|brew|winget|curl|bash|powershell";
const MISSING = new RegExp(`(?:^|[\\s:'"])(${PROGRAMS})(?::|'?\\s)\\s*(?:command )?not found|'(${PROGRAMS})' is not recognized|spawn (${PROGRAMS}) ENOENT`, "im");

/** What it printed, read in order of how certain each mark is; `platform` is the computer's. */
export function updateFailure(output: string, platform: NodeJS.Platform = process.platform): UpdateFailure | undefined {
  if (/\bENOSPC\b|no space left on device|not enough space on the disk/i.test(output)) return { kind: "space" };
  if (/\bEBUSY\b|resource busy or locked|being used by another process/i.test(output)) return { kind: "busy" };
  // On Windows an open file can cause EPERM. Elsewhere EPERM alone doesn't tell us sudo will help.
  if (platform === "win32" && /\bEPERM\b|operation not permitted/i.test(output)) return { kind: "busy" };
  if (/\bEACCES\b|permission denied|access is denied/i.test(output)) return { kind: "permission" };
  if (/\bENOTFOUND\b|\bEAI_AGAIN\b|\bETIMEDOUT\b|\bECONNREFUSED\b|\bECONNRESET\b|\bENETUNREACH\b|getaddrinfo|could not resolve (?:host|proxy)|connection timed out|failed to connect to|network is unreachable/i.test(output)) return { kind: "offline" };
  const missing = MISSING.exec(output);
  if (missing) return { kind: "missing", program: (missing[1] ?? missing[2] ?? missing[3]).toLowerCase() };
  return undefined;
}

/** The sentence for a failure, for `engine` ("Claude Code"); `install` when it was being installed. */
export function failureText(failure: UpdateFailure, engine: string, install = false): string {
  const doing = install ? "install" : "update";
  switch (failure.kind) {
    case "permission": return `${engine}'s ${doing} was denied access. Check the file permissions and try again.`;
    case "offline": return `The ${doing} couldn't reach the internet. Check this computer's connection, then try again.`;
    case "missing": return `${failure.program === "npm" ? "npm (it comes with Node.js)" : failure.program}, which ${install ? "installs" : "updates"} ${engine}, isn't on this computer. Install it, then try again.`;
    case "busy": return `${engine}'s files are in use. Quit ${engine} wherever it is open on this computer, then try again.`;
    case "space": return `This computer is out of disk space. Free some up, then try again.`;
  }
}
