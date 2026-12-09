/**
 * What the dashboard passes where a backend function takes the dashboard key.
 * The browser never holds the key: it holds an HttpOnly session cookie
 * (server/session.ts), and the server puts the real key in place of this word
 * for a request that carries a valid session. It is shorter than any key
 * `perry setup` makes, so it can never be mistaken for one.
 */
export const SESSION_KEY = "session";

/** What a paired phone or desktop app is told for what it may not do (server/devices.ts, E12, E58), on the server and in its dashboard view alike. */
export const DEVICE_REFUSAL = "Not available on this device. Do this in the dashboard on Perry's computer.";
/** What a removed phone or desktop app is told (E6, E77). */
export const DEVICE_REMOVED = "This device was removed from Perry. Pair it again from Settings → Devices on Perry's computer.";
