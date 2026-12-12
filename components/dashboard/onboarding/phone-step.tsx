"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { PairStart } from "@/convex/devices";
import { errorText, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Foot, Icon, Lead, R, Spin, Tick } from "./kit";
import type { StepProps } from "./types";

const PLATFORMS: Record<string, string> = { ios: "iPhone", android: "Android phone" };

/**
 * Your phone: a pairing QR with its code, from the same one-time code Settings → Devices makes, and where the phone
 * will work: at home on this network, and away from home through "Reach Perry from anywhere" (convex/anywhere.ts),
 * which needs no account. When a phone pairs, found by watching the devices list, a connected row pops in.
 */
export function PhoneStep({ say, next, back, heading }: StepProps) {
  const { dashboardKey } = useSession();
  const devices = useQuery(api.devices.list, { key: dashboardKey });
  const away = useQuery(api.anywhere.status, { key: dashboardKey });
  const setAway = useMutation(api.anywhere.set);
  const start = useAction(api.devices.pairStart);
  const cancel = useMutation(api.devices.cancelPairing);
  const now = useNow(1000);
  const [pairing, setPairing] = useState<(PairStart & { skew: number }) | null>(null);
  const [problem, setProblem] = useState("");
  const [turning, setTurning] = useState(false);
  /** The phones already paired as the step opened: only one that appears after counts as this step's. */
  const before = useRef<Set<string> | null>(null);
  const made = useRef(0);

  const make = useCallback(async () => {
    const mine = ++made.current;
    try {
      const code = await start({ key: dashboardKey, kind: "phone" });
      if (made.current === mine) setPairing({ ...code, skew: typeof code.now === "number" ? code.now - Date.now() : 0 });
    } catch (cause) {
      if (made.current === mine) setProblem(errorText(cause));
    }
  }, [start, dashboardKey]);
  // A code is made as the step opens and taken back as it closes, so a code nobody scans does not wait around.
  useEffect(() => {
    void make();
    return () => { made.current++; void cancel({ key: dashboardKey }).catch(() => {}); };
  }, [make, cancel, dashboardKey]);
  useEffect(() => { say("I'll be right there in your pocket.", 650); }, [say]);

  useEffect(() => { if (devices && !before.current) before.current = new Set(devices.devices.filter((item) => item.kind === "phone").map((item) => item.id)); }, [devices]);
  const phone = devices?.devices.find((item) => item.kind === "phone" && before.current && !before.current.has(item.id));
  const already = devices?.devices.filter((item) => item.kind === "phone" && before.current?.has(item.id)).length ?? 0;
  const found = useRef(false);
  useEffect(() => { if (phone && !found.current) { found.current = true; say(`Found your ${PLATFORMS[phone.platform ?? ""]?.replace(" phone", "") ?? "phone"}!`); } }, [phone, say]);

  // Away from home came on: a new code may now be reachable, and the old one is replaced.
  const wasOn = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (away === undefined) return;
    if (wasOn.current === false && away.on && away.state === "on") void make();
    wasOn.current = away.on;
  }, [away, make]);

  const expired = pairing ? pairing.expiresAt - (now + pairing.skew) <= 0 || devices?.pairing?.closed === true : false;
  const answered = pairing ? pairing.answered ?? (pairing.qrImage ? pairing.urls.map((item) => item.url) : []) : [];
  const reachable = answered.length > 0;
  const turnOn = async () => {
    setTurning(true);
    setProblem("");
    try { await setAway({ key: dashboardKey, on: true }); say("Now I work away from home too."); }
    catch (cause) { setProblem(errorText(cause)); }
    finally { setTurning(false); }
  };
  const awayText = !away ? "" : !away.available ? "Not available on Intel Macs yet." : away.state === "problem" ? away.problem ?? "Trying again…" : "Free, private, nothing to configure.";

  return (
    <>
      <Lead ref={heading} sub="Chats, approvals, reminders and meeting notes on your phone.">Take Perry <i>with you</i></Lead>
      <R d={130} y={10} style={{ display: "flex", gap: 22, marginTop: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ textAlign: "center", width: 150 }}>
          <div className="qr" style={{ opacity: phone || expired ? 0.45 : 1, transition: "opacity 200ms ease" }}>
            {pairing?.qrImage && reachable
              /* eslint-disable-next-line @next/next/no-img-element -- a data URL made on this computer */
              ? <img src={pairing.qrImage} alt="Pairing QR code" />
              : !pairing ? <Spin /> : <Icon name="wifi" size={34} />}
            {pairing && reachable && !phone && !expired && <div className="scanline" aria-hidden />}
          </div>
          <p style={{ fontWeight: 600, fontSize: 13, marginTop: 10 }}>{expired ? "That code ran out" : reachable ? "Point your camera here" : "Type the code in the app"}</p>
          {expired
            ? <button type="button" className="btn sm" style={{ marginTop: 6 }} onClick={() => void make()}>New code</button>
            : <p className="small">{reachable ? "Installs the app, then pairs it" : "Install the Perry app, then enter it"}</p>}
          {pairing && !expired && <p className="mono" style={{ marginTop: 6, fontSize: 15, fontWeight: 700, letterSpacing: ".08em" }} aria-label={`Pairing code ${pairing.code.split("").join(" ")}`}>{pairing.code}</p>}
        </div>
        <div style={{ flex: 1, minWidth: 220, display: "grid", gap: 9 }}>
          <div className="list">
            <div>
              <span className="tile" style={{ width: 30, height: 30 }}><Icon name="wifi" size={16} /></span>
              <div style={{ flex: 1 }}><h3>At home</h3><p className="small">Your phone reaches Perry on this Wi-Fi.</p></div>
              {pairing && !reachable ? <span className="pill warn">Not reachable</span> : <span className="pill ok"><Tick />Ready</span>}
            </div>
            <div>
              <span className="tile" style={{ width: 30, height: 30, ...(away?.on && away.state === "on" ? {} : { background: "var(--amber-soft)", color: "var(--amber)" }) }}><Icon name="globe" size={16} /></span>
              <div style={{ flex: 1, minWidth: 0 }}><h3>Away from home</h3><p className="small">{awayText}</p></div>
              {away === undefined ? null : away.on && away.state === "on" ? <span className="pill ok pop"><Tick />Ready</span>
                : away.on ? <span className="small row" style={{ gap: 6 }}><Spin />Connecting</span>
                : <button type="button" className="btn sm pri" disabled={turning || !away.available} onClick={() => void turnOn()}>{turning && <Spin />}Turn on</button>}
            </div>
          </div>
          {phone ? (
            <div className="pop row" style={{ gap: 10, padding: "10px 12px", borderRadius: 14, background: "#fff", boxShadow: "0 0 0 1px var(--hair)" }} role="status">
              <span className="tick" style={{ width: 26, height: 26 }}><Tick size={13} /></span>
              <div><p style={{ fontWeight: 600, fontSize: 13 }}>{phone.name} is connected</p><p className="small">Paired with Perry just now</p></div>
            </div>
          ) : (
            <p className="small row" style={{ gap: 7 }}><Spin />Waiting for your phone…{already > 0 && <span> ({already} already paired)</span>}</p>
          )}
          {problem && <p className="small" role="alert" style={{ color: "var(--danger)" }}>{problem}</p>}
        </div>
      </R>
      <div className="gap" />
      <Foot>
        <button type="button" className="btn link" onClick={back}>Back</button>
        <span className="grow" />
        {!phone && <button type="button" className="btn link" onClick={next}>Skip for now</button>}
        <button type="button" className="btn pri" onClick={next}>Continue</button>
      </Foot>
    </>
  );
}
