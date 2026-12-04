/**
 * Dashboard access control.
 *
 * Assistant is single-owner, so this is a bearer key rather than a login system:
 * every call carries the one secret, and every public function checks it before
 * touching anything. That is proportionate for one user and honest about what
 * it is. A browser never holds it: its HttpOnly session cookie has the server
 * put the key in the call (server/session.ts).
 *
 * What it is not: per-user accounts, or revoking one session but not the rest
 * (rotating the key ends them all). If Assistant ever
 * serves more than one person, this is the piece that gets replaced by Convex
 * Auth, and every function already has the check in the right place.
 */

/** Expected authentication failures do not become server errors or stack-trace logs. */
export class AuthenticationError extends Error {
  constructor(message: string, readonly status: 401 | 503 = 401) {
    super(message);
    this.name = "AuthenticationError";
  }
}

/** Constant time, so the key cannot be recovered a character at a time. */
function matches(provided: string, expected: string): boolean {
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export function assertDashboardKey(key: string): void {
  const expected = process.env.DASHBOARD_KEY;

  if (!expected) {
    throw new AuthenticationError(
      "DASHBOARD_KEY is not set on this deployment, so the dashboard is " +
        "closed. Finish setting Perry up with its installer, then open the Perry app.", 503,
    );
  }

  if (!matches(key, expected)) {
    throw new AuthenticationError("Wrong dashboard key.");
  }
}
