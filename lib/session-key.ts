/**
 * What the dashboard passes where a backend function takes the dashboard key.
 * The browser never holds the key: it holds an HttpOnly session cookie
 * (server/session.ts), and the server puts the real key in place of this word
 * for a request that carries a valid session. It is shorter than any key
 * `perry setup` makes, so it can never be mistaken for one.
 */
export const SESSION_KEY = "session";
