/**
 * Whether this computer can be reached from anywhere (server/anywhere.ts): where iroh's library comes ready-made.
 * Intel Macs have none yet.
 */
const READY = new Set(["darwin-arm64", "linux-x64", "linux-arm64", "linux-arm", "win32-x64", "win32-arm64"]);
export const anywhereAvailable = () => READY.has(`${process.platform}-${process.arch}`);

/** An iroh public key, as a phone's is kept and shown. */
export const isEndpointId = (text: string) => /^[0-9a-f]{64}$/.test(text);

const RELAYS = 8;

/** The relays asked for, as they are kept; or what is wrong with them. */
export function relayList(urls: string[]): { relays: string[] } | { problem: string } {
  if (!urls.length || urls.length > RELAYS) return { problem: `Give 1 to ${RELAYS} relays.` };
  const relays = new Set<string>();
  for (const text of urls) {
    let url: URL;
    try { url = new URL(text.trim()); } catch { return { problem: "A relay is an address such as https://relay.example.com." }; }
    // Plain http only for a relay on this computer, as its makers' test one is.
    const local = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !local) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return { problem: "A relay is an https address with nothing after its name, such as https://relay.example.com." };
    }
    relays.add(url.href);
  }
  return { relays: [...relays] };
}
