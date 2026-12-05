/**
 * What the dashboard page's web view loads, where its links go, and the script
 * put into the page so downloads reach the share sheet. No React Native here:
 * it is the part a browser can check.
 */

/** A paired file bigger than this is not shared from the phone: it crosses to the app as text, in memory. */
const MAX_SHARE_BYTES = 50 * 1024 * 1024;

/**
 * The dashboard, signed in as this phone (E55): the key goes in the link's
 * fragment, which never reaches a server; the page trades it for a device
 * session cookie (POST /api/session) and scrubs it from the address, as it does
 * for `perry open`. Never log what this returns.
 */
export function signInUrl(server: string, key: string, path = "/"): string {
  return `${server}${path}#key=${encodeURIComponent(key)}`;
}

/** A meeting's page, for `/dashboard?meeting=<id>` (a "meeting notes ready" notification); null for anything else. */
export function meetingPath(id: string): string | null {
  // The id goes into an address: nothing that could name another page.
  return /^[\w-]{1,100}$/.test(id) ? `/meetings/${id}` : null;
}

/** The path and query of a dashboard address, to come back to; null for anywhere else. */
export function dashboardPath(address: string, server: string): string | null {
  try {
    const url = new URL(address);
    return url.origin === new URL(server).origin ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

/**
 * Where a link goes. `stay`: in the web view. `file`: a stored file of Perry's,
 * for the share sheet (E57). `inline`: blob:, data: and about: pages of the
 * dashboard's own. `browser`: another site, for the system browser (E56).
 * `block`: anything else.
 */
export function destination(address: string, server: string): "stay" | "file" | "inline" | "browser" | "block" {
  if (/^(about|blob|data):/i.test(address)) return "inline";
  const path = dashboardPath(address, server);
  if (path !== null) return /^\/api\/(media|backend\/storage)\//.test(path) ? "file" : "stay";
  return /^(https?|mailto|tel|sms):/i.test(address) ? "browser" : "block";
}

/**
 * Run in the dashboard after it loads. A web view cannot download, so the page
 * reads the file itself (its session cookie goes along) and hands it to the
 * app. `token` goes back with each message: the answer's sandboxed frames can
 * post to the app too on Android, but cannot read it.
 */
export function pageScript(token: string): string {
  return `(function () {
  if (window.__perrySave) return;
  var token = ${JSON.stringify(token)};
  var post = function (message) { message.token = token; window.ReactNativeWebView.postMessage(JSON.stringify(message)); };
  var failed = function (reason) { post({ type: "perry-file-failed", reason: reason }); };
  var tooBig = "This file is too big to share from the phone. Open it on your computer.";
  var send = function (blob, name) {
    if (blob.size > ${MAX_SHARE_BYTES}) return failed(tooBig);
    var reader = new FileReader();
    reader.onerror = function () { failed("The file could not be read."); };
    reader.onload = function () { post({ type: "perry-file", name: name, mime: blob.type, data: String(reader.result).split(",")[1] || "" }); };
    reader.readAsDataURL(blob);
  };
  // The dashboard's policy refuses fetching a blob: address, so the blobs it makes are kept until it lets them go.
  var blobs = new Map();
  var create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = function (value) { var url = create(value); if (value instanceof Blob) blobs.set(url, value); return url; };
  URL.revokeObjectURL = function (url) { blobs.delete(url); revoke(url); };
  var ours = function (href) { return /^(blob|data):/.test(href) || href.indexOf(location.origin + "/") === 0; };
  window.__perrySave = function (href, name) {
    if (blobs.has(href)) return send(blobs.get(href), name || "file");
    if (/^data:/.test(href)) {
      var comma = href.indexOf(",");
      var head = href.slice(5, comma);
      if (/;base64$/i.test(head)) {
        var data = href.slice(comma + 1);
        if (Math.floor(data.length * 3 / 4) - (/=*$/.exec(data)[0].length) > ${MAX_SHARE_BYTES}) return failed(tooBig);
        return post({ type: "perry-file", name: name || "file", mime: head.split(";")[0], data: data });
      }
      return send(new Blob([decodeURIComponent(href.slice(comma + 1))], { type: head.split(";")[0] }), name || "file");
    }
    fetch(href, { credentials: "same-origin" }).then(function (response) {
      if (!response.ok) throw new Error("Perry answered " + response.status + " for this file.");
      if (Number(response.headers.get("content-length")) > ${MAX_SHARE_BYTES}) throw new Error(tooBig);
      var named = /filename\\*=UTF-8''([^;]+)/i.exec(response.headers.get("content-disposition") || "");
      var fallback = named ? decodeURIComponent(named[1]) : new URL(href).pathname.split("/").pop();
      return response.blob().then(function (blob) { send(blob, name || fallback); });
    }).catch(function (error) { failed(error.message); });
  };
  var download = function (link) {
    if (!link.hasAttribute("download") || !ours(link.href)) return false;
    window.__perrySave(link.href, link.getAttribute("download"));
    return true;
  };
  document.addEventListener("click", function (event) {
    var link = event.target.closest && event.target.closest("a[download]");
    if (link && download(link)) event.preventDefault();
  }, true);
  // A download started from a link that is not on the page (exports) never reaches the listener above.
  var click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.isConnected || !download(this)) click.call(this); };
})(); true;`;
}

/**
 * Run on a blank page at Perry's address before unpairing: ends the dashboard's
 * sign-in in the web view's cookies, then says so. Nothing of the phone's key goes.
 */
export const SIGN_OUT_SCRIPT = `(function () {
  var done = function () { window.ReactNativeWebView.postMessage("signed-out"); };
  fetch("/api/session", { method: "DELETE", credentials: "same-origin" }).then(done, done);
})(); true;`;

export type PageMessage =
  | { type: "perry-file"; name: string; mime: string; data: string }
  | { type: "perry-file-failed"; reason: string };

/** A message from the script above, or null for anything else. */
export function pageMessage(text: string, token: string): PageMessage | null {
  try {
    const message = JSON.parse(text) as Partial<Record<"type" | "token" | "name" | "mime" | "data" | "reason", unknown>>;
    if (message.token !== token) return null;
    if (message.type === "perry-file-failed") return { type: "perry-file-failed", reason: String(message.reason) };
    if (message.type !== "perry-file" || typeof message.data !== "string") return null;
    return { type: "perry-file", name: fileName(String(message.name ?? "")), mime: String(message.mime ?? ""), data: message.data };
  } catch {
    return null;
  }
}

/** One safe file name: no folders, no leading dots, not too long for the phone. */
export function fileName(name: string): string {
  const plain = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/^[.\s]+/, "").trim();
  return plain.length > 120 ? `${plain.slice(0, 100)}${plain.slice(-20)}` : plain || "file";
}
