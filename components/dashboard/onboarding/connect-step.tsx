"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { ConnectedAccount } from "@/convex/composio";
import { connectCallback } from "@/lib/connect-return";
import { errorText } from "@/lib/format";
import type { BrandKey } from "@/lib/onboarding-brands";
import { useSession } from "@/lib/session";
import { Brand, Foot, Icon, inDesktopApp, Lead, R, Sheet, Spin, Tick, useCopied } from "./kit";
import type { StepProps } from "./types";

type App = { id: string; name: string; text: string; brand: BrandKey; says: string; slug?: string };
const MESSAGING: App[] = [
  { id: "whatsapp", name: "WhatsApp", text: "Chat and approve.", brand: "whatsapp", says: "I'll message you on WhatsApp." },
  { id: "telegram", name: "Telegram", text: "Your own bot.", brand: "telegram", says: "Telegram's set. Say hi any time." },
];
const APPS: App[] = [
  { id: "googlecalendar", slug: "googlecalendar", name: "Google Calendar", text: "Meetings and notes.", brand: "googlecalendar", says: "I'll keep an eye on your calendar." },
  { id: "gmail", slug: "gmail", name: "Gmail", text: "Sort and draft.", brand: "gmail", says: "Inbox zero, here we come." },
  { id: "notion", slug: "notion", name: "Notion", text: "Your pages.", brand: "notion", says: "Notion's connected." },
  { id: "github", slug: "github", name: "GitHub", text: "Issues and PRs.", brand: "github", says: "GitHub's connected." },
];
/** How often Composio is asked whether a sign-in finished, and how long a sign-in may take before the button gives up. */
const POLL_MS = 3000;
const GIVE_UP_MS = 5 * 60_000;

type SheetName = "whatsapp" | "telegram" | "composio" | null;

/**
 * Connect: WhatsApp and Telegram so Perry can be messaged from a phone, and apps through Composio so he can help in
 * them. Each Connect shows a spinner on its button, then pops to Connected, and Perry says something. Everything here
 * is the Settings screens' own actions: WhatsApp links like a device, Telegram needs a bot token and a code, and apps
 * sign in on their own page. Without a Composio key the apps say so plainly, with one action.
 */
export function ConnectStep({ say, next, back, heading, onApp }: StepProps & { onApp: () => void }) {
  const { dashboardKey } = useSession();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const wa = useQuery(api.whatsapp.status, { key: dashboardKey });
  const keys = useQuery(api.dashboard.getKeys, { key: dashboardKey });
  const getAccounts = useAction(api.dashboard.getConnectedAccounts, { refresh: false });
  const connectToolkit = useAction(api.dashboard.connectToolkit);
  const [accounts, setAccounts] = useState<ConnectedAccount[] | null>(null);
  const [sheet, setSheet] = useState<SheetName>(null);
  /** Apps whose sign-in is open in the browser, and since when. */
  const [pending, setPending] = useState<Record<string, number>>({});
  const [problem, setProblem] = useState("");
  const [popped, setPopped] = useState<Set<string>>(new Set());
  const known = useRef<Set<string> | null>(null);

  const composio = keys?.find((item) => item.name === "COMPOSIO_API_KEY")?.set ?? false;
  const refresh = useCallback(() => getAccounts({ key: dashboardKey }).then((result) => { setAccounts(result.accounts); return result.accounts; }, () => null), [getAccounts, dashboardKey]);
  useEffect(() => { if (composio) void refresh(); }, [composio, refresh]);

  const on = new Set<string>();
  if (wa?.paired) on.add("whatsapp");
  if (status?.telegramPaired) on.add("telegram");
  for (const account of accounts ?? []) if (account.status === "ACTIVE") on.add(account.toolkit);
  const loaded = Boolean(wa && status && keys && (!composio || accounts));

  // What was connected before this step opened stays quiet; what connects while it is open pops, and Perry says so.
  useEffect(() => {
    if (!loaded) return;
    if (!known.current) { known.current = new Set(on); return; }
    const fresh = [...on].filter((id) => !known.current!.has(id));
    known.current = new Set(on);
    if (!fresh.length) return;
    setPopped((current) => new Set([...current, ...fresh]));
    setPending((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !fresh.includes(id))));
    const app = [...MESSAGING, ...APPS].find((item) => item.id === fresh[0]);
    if (app) say(app.says);
    if (fresh.some((id) => APPS.some((item) => item.id === id))) onApp();
    // `on` is rebuilt every render; its contents are what this follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, [...on].sort().join()]);

  // A sign-in open in the browser is looked for until it lands, with an end, and stops with the step.
  const waiting = Object.keys(pending).length > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      void refresh();
      setPending((current) => Object.fromEntries(Object.entries(current).filter(([, since]) => Date.now() - since < GIVE_UP_MS)));
    }, POLL_MS);
    const focus = () => { void refresh(); };
    window.addEventListener("focus", focus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", focus); };
  }, [waiting, refresh]);

  const connect = async (app: App) => {
    setProblem("");
    if (app.id === "whatsapp") return setSheet("whatsapp");
    if (app.id === "telegram") return setSheet("telegram");
    if (!composio) return setSheet("composio");
    setPending((current) => ({ ...current, [app.id]: Date.now() }));
    try {
      const inApp = inDesktopApp();
      const result = await connectToolkit({ key: dashboardKey, toolkit: app.slug!, callbackUrl: connectCallback(window.location.origin, "/apps/connectors", app.slug!, undefined, inApp) });
      if (result.redirectUrl) window.open(result.redirectUrl, "_blank", "noopener,noreferrer");
      else if (result.status === "ACTIVE" && !result.error) void refresh();
      else throw new Error(result.error ?? `Couldn't start a connection to ${app.name}.`);
    } catch (cause) {
      setProblem(errorText(cause));
      setPending((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== app.id)));
    }
  };

  const slot = (app: App) => {
    const done = on.has(app.id);
    const spinning = !done && (app.id in pending || (app.id === "whatsapp" && Boolean(wa?.wanted)) );
    return (
      <div key={app.id} className="conn">
        <span className="brand"><Brand name={app.brand} /></span>
        <div><p style={{ fontWeight: 600, fontSize: 13 }}>{app.name}</p><p className="small">{app.text}</p></div>
        {done
          ? <span className={`pill ok${popped.has(app.id) ? " pop" : ""}`}><Tick />{popped.has(app.id) ? "Connected" : ""}<span className="sr-only">{popped.has(app.id) ? "" : "Connected"}</span></span>
          : <button type="button" className="btn sm" disabled={!loaded} aria-busy={spinning || undefined} onClick={() => void connect(app)} aria-label={`Connect ${app.name}`}>{spinning ? <Spin /> : "Connect"}</button>}
      </div>
    );
  };

  return (
    <>
      <Lead ref={heading} sub="He asks before he sends anything as you.">Bring Perry where <i>you are</i></Lead>
      <R d={120} y={8} as="p" className="label" style={{ marginTop: 16 }}>Message Perry from your phone</R>
      <R d={140} y={10} className="grid2">{MESSAGING.map(slot)}</R>
      <R d={190} y={8} as="p" className="label" style={{ marginTop: 14 }}>Let Perry help with</R>
      {loaded && !composio ? (
        <R d={210} y={10} className="conn" style={{ alignItems: "center" } as CSSProperties}>
          <span className="tile"><Icon name="shield" size={16} /></span>
          <div><p style={{ fontWeight: 600, fontSize: 13 }}>Apps need a Composio key</p><p className="small" style={{ whiteSpace: "normal" }}>Composio holds the sign-ins, so Perry never sees a password. Gmail, Calendar, Notion and GitHub work once it is added.</p></div>
          <button type="button" className="btn sm pri" onClick={() => setSheet("composio")}>Add key</button>
        </R>
      ) : <R d={210} y={10} className="grid2">{APPS.map(slot)}</R>}
      {problem && <p className="small" role="alert" style={{ color: "var(--danger)", marginTop: 10 }}>{problem}</p>}
      <div className="gap" />
      <Foot>
        <button type="button" className="btn link" onClick={back}>Back</button>
        <span className="grow" />
        {on.size === 0 && <button type="button" className="btn link" onClick={next}>Skip for now</button>}
        <button type="button" className="btn pri" onClick={next}>Continue</button>
      </Foot>
      <Sheet open={sheet === "whatsapp"} onClose={() => setSheet(null)} label="Link WhatsApp"><WhatsAppSheet open={sheet === "whatsapp"} onClose={() => setSheet(null)} /></Sheet>
      <Sheet open={sheet === "telegram"} onClose={() => setSheet(null)} label="Connect Telegram"><TelegramSheet open={sheet === "telegram"} onClose={() => setSheet(null)} /></Sheet>
      <Sheet open={sheet === "composio"} onClose={() => setSheet(null)} label="Add a Composio key"><ComposioSheet onClose={() => setSheet(null)} onSaved={() => { setSheet(null); say("Apps are on. Pick one."); }} /></Sheet>
    </>
  );
}

/** WhatsApp as a linked device: pick whose number, scan the QR, and for a separate number claim it with a code. */
function WhatsAppSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const state = useQuery(api.whatsapp.status, { key: dashboardKey });
  const startLinking = useMutation(api.whatsapp.startLinking);
  const unlink = useMutation(api.whatsapp.unlink);
  const [mode, setMode] = useState<"separate" | "self">("separate");
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const linking = state?.wanted && state.status !== "off" && !state.paired;
  const waiting = linking && (["starting", "qr", "code"].includes(state.status) || (state.status === "disconnected" && !state.number));
  const claim = state?.wanted && state.status === "connected" && !state.paired && state.mode === "separate";
  // Paired, the sheet's job is done.
  useEffect(() => { if (open && state?.paired) onClose(); }, [open, state?.paired, onClose]);
  const start = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setStarting(true);
    try { await startLinking({ key: dashboardKey, mode }); } catch (cause) { setError(errorText(cause)); } finally { setStarting(false); }
  };
  const cancel = () => { if (state?.wanted && !state.paired) void unlink({ key: dashboardKey }).catch(() => {}); onClose(); };
  return (
    <>
      <div className="row"><span className="brand"><Brand name="whatsapp" /></span><p style={{ fontWeight: 600, fontSize: 16, flex: 1 }}>Link WhatsApp</p><button type="button" className="btn link" onClick={cancel}>Cancel</button></div>
      {!state?.wanted && (
        <form onSubmit={(event) => void start(event)}>
          <p className="small" style={{ marginTop: 12 }}>Whose number should Perry use?</p>
          <div role="radiogroup" aria-label="Which number Perry uses" style={{ display: "flex", flexWrap: "wrap", gap: 7, marginTop: 8 }}>
            <button type="button" role="radio" aria-checked={mode === "separate"} className="chip" aria-pressed={mode === "separate"} onClick={() => setMode("separate")}>A separate number</button>
            <button type="button" role="radio" aria-checked={mode === "self"} className="chip" aria-pressed={mode === "self"} onClick={() => setMode("self")}>My own number</button>
          </div>
          <p className="small" style={{ marginTop: 8 }}>{mode === "separate" ? "A spare SIM. If WhatsApp ever limits it, only that number is affected." : "You talk to Perry in “Message yourself”. If WhatsApp limits the account, it is yours."}</p>
          <div className="alert">WhatsApp doesn&apos;t officially support assistants like this, and could limit the account.</div>
          {(error || state?.error) && <p className="err" role="alert">{error || state?.error}</p>}
          <div className="row" style={{ marginTop: 14 }}><button type="submit" className="btn pri" disabled={starting}>{starting && <Spin />}Show QR code</button></div>
        </form>
      )}
      {waiting && (
        <div className="row" style={{ marginTop: 14, gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
          <div className="qr" style={{ width: 150, height: 150 }}>
            {state?.qr ? /* eslint-disable-next-line @next/next/no-img-element -- a QR made on this computer */ <img src={state.qr} alt="WhatsApp link QR code" /> : <Spin />}
            {state?.qr && <div className="scanline" aria-hidden />}
          </div>
          <div style={{ flex: 1, minWidth: 200 }}>
            <ol style={{ fontSize: 13, lineHeight: 1.85 }}><li>Open WhatsApp on {state?.mode === "self" ? "your" : "Perry's"} phone</li><li>Settings › <b>Linked devices</b></li><li>Point the phone at this code</li></ol>
            <p className="small row" style={{ marginTop: 8, gap: 6 }}><Spin />{state?.status === "starting" ? "Starting WhatsApp…" : "Waiting for the phone…"}</p>
          </div>
        </div>
      )}
      {claim && (
        <div style={{ marginTop: 14 }}>
          <p style={{ fontWeight: 600, fontSize: 14 }}>Linked. One more step.</p>
          <p className="small" style={{ marginTop: 4 }}>From your own WhatsApp, send this code to {state?.number ?? "Perry's number"}:</p>
          {state?.pairingCode ? <p className="code" style={{ marginTop: 10, display: "inline-block" }}>{state.pairingCode}</p> : <p className="small" style={{ marginTop: 10 }}>That code ran out. Close this and connect again for a new one.</p>}
          <p className="small row" style={{ marginTop: 10, gap: 6 }}><Spin />Waiting for your message…</p>
        </div>
      )}
    </>
  );
}

/** Telegram: a bot's token, then a code to send it, as in Settings. */
function TelegramSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const setKey = useMutation(api.dashboard.setKey);
  const startPairing = useMutation(api.dashboard.startPairing);
  const checkBot = useAction(api.dashboard.checkBot);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [bot, setBot] = useState("");
  const [copied, copy] = useCopied();
  const asked = useRef(false);
  const configured = status?.telegramConfigured ?? false;
  const live = Boolean(status?.pairingCode) && (status?.pairingExpiresAt === undefined || status.pairingExpiresAt > Date.now());
  useEffect(() => { if (open && status?.telegramPaired) onClose(); }, [open, status?.telegramPaired, onClose]);
  // A code is made once the bot exists, if there is none that still works.
  useEffect(() => {
    if (!open || !configured || status?.telegramPaired || live || asked.current) return;
    asked.current = true;
    void startPairing({ key: dashboardKey }).catch((cause) => setError(errorText(cause)));
  }, [open, configured, status?.telegramPaired, live, startPairing, dashboardKey]);
  useEffect(() => {
    if (!open || !configured || bot) return;
    void checkBot({ key: dashboardKey }).then((result) => { if (result.ok) setBot(result.bot ?? ""); }, () => {});
  }, [open, configured, bot, checkBot, dashboardKey]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!token.trim() || saving) return;
    setSaving(true);
    setError("");
    try { await setKey({ key: dashboardKey, name: "TELEGRAM_BOT_TOKEN", value: token.trim() }); setToken(""); } catch (cause) { setError(errorText(cause)); } finally { setSaving(false); }
  };
  return (
    <>
      <div className="row"><span className="brand"><Brand name="telegram" /></span><p style={{ fontWeight: 600, fontSize: 16, flex: 1 }}>Connect Telegram</p><button type="button" className="btn link" onClick={onClose}>Close</button></div>
      {!configured ? (
        <form onSubmit={(event) => void save(event)}>
          <p className="small" style={{ marginTop: 12 }}>Perry answers from your own bot. In Telegram, message <a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer" style={{ color: "var(--ink)" }}>@BotFather</a>, send /newbot, and paste the token it gives you.</p>
          <div className="row" style={{ marginTop: 10 }}>
            <input className="field mono" type="password" aria-label="Bot token" placeholder="Paste the bot token" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" spellCheck={false} />
            <button type="submit" className="btn pri" disabled={!token.trim() || saving}>{saving && <Spin />}Save</button>
          </div>
        </form>
      ) : (
        <div style={{ marginTop: 12 }}>
          <p className="small">Send this code to {bot ? <b style={{ color: "var(--ink)" }}>@{bot}</b> : "your bot"} in Telegram. Whoever sends it first owns this Perry.</p>
          {live ? (
            <div className="row" style={{ marginTop: 10, flexWrap: "wrap" }}>
              <span className="code" aria-label={`Pairing code ${status!.pairingCode!.split("").join(" ")}`}>{status!.pairingCode}</span>
              <button type="button" className="btn" onClick={() => copy(status!.pairingCode!)}><Icon name={copied ? "check" : "copy"} size={15} />{copied ? "Copied" : "Copy"}</button>
            </div>
          ) : <p className="small row" style={{ marginTop: 10 }}><Spin />Making a code…</p>}
          <p className="small row" style={{ marginTop: 12, gap: 6 }}><Spin />Waiting for your message…</p>
        </div>
      )}
      {error && <p className="err" role="alert">{error}</p>}
    </>
  );
}

/** The one action when apps are not set up: Composio's key, which Perry keeps for sign-ins to those apps. */
function ComposioSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { dashboardKey } = useSession();
  const setKey = useMutation(api.dashboard.setKey);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim() || saving) return;
    setSaving(true);
    setError("");
    try { await setKey({ key: dashboardKey, name: "COMPOSIO_API_KEY", value: value.trim() }); setValue(""); onSaved(); } catch (cause) { setError(errorText(cause)); setSaving(false); }
  };
  return (
    <>
      <div className="row"><span className="tile"><Icon name="shield" size={16} /></span><p style={{ fontWeight: 600, fontSize: 16, flex: 1 }}>Add a Composio key</p><button type="button" className="btn link" onClick={onClose}>Cancel</button></div>
      <form onSubmit={(event) => void save(event)}>
        <p className="small" style={{ marginTop: 12 }}>Composio keeps the sign-ins to your apps, so Perry never holds a password or token. Create an account and copy an API key from <a href="https://composio.dev" target="_blank" rel="noopener noreferrer" style={{ color: "var(--ink)" }}>composio.dev</a>.</p>
        <div className="row" style={{ marginTop: 10 }}>
          <input className="field mono" type="password" aria-label="Composio API key" placeholder="Paste the key" value={value} onChange={(event) => setValue(event.target.value)} autoComplete="off" spellCheck={false} />
          <button type="submit" className="btn pri" disabled={!value.trim() || saving}>{saving && <Spin />}Save</button>
        </div>
        {error && <p className="err" role="alert">{error}</p>}
      </form>
    </>
  );
}
