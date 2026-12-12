"use client";

import { KeyboardIcon, MicIcon, MicOffIcon, SlidersHorizontalIcon, SquareIcon, VideoIcon, VideoOffIcon, VolumeXIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@/client/react";
import { useLiveSpeech } from "@/components/notes/live-speech";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { ChatMessage } from "@/convex/dashboard";
import { modelKey, type Access, type ModelOption } from "@/convex/lib/commands";
import type { EngineKind } from "@/convex/lib/engines";
import { modelFor } from "@/convex/lib/routing";
import { LIVE_AUDIO_FILE, speechWav } from "@/lib/voice-note";
import { useSession } from "@/lib/session";
import { DictationNote } from "./dictation";
import { useChatEvent } from "./render-isolation";
import styles from "./perry-live.module.css";

type Props = {
  typing: boolean;
  onTyping: () => void;
  options: ReactNode;
  onStop?: () => void;
  chatId: string | null;
  messages: ChatMessage[];
  waiting: boolean;
  busy: boolean;
  access: Access;
  engine?: EngineKind;
  models?: ModelOption[];
  model?: ModelOption;
  onModel: (key: string) => void;
  onSend: (text: string, files: File[]) => string | undefined;
  onEnd: () => void;
};

/** Read finished sentences while the engine is still working. Only follow the reply to this voice session’s own message. */
function useSpokenReply(chatId: string | null, messages: ChatMessage[]) {
  const { dashboardKey: key } = useSession();
  const [request, setRequest] = useState<string>();
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState("");
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const read = useRef("");
  const prompt = request ? messages.find(row => row.role === "user" && row.attachmentKey === request) : undefined;
  // A queued message can sit beside a different running turn. A steer joins its parent's saved
  // answer, but playing the parent's stream would repeat audio the owner just interrupted.
  const runId = prompt?.runId;
  const answer = runId ? messages.find(row => row.role === "assistant" && row.runId === runId) : undefined;
  const stream = useQuery(api.turnStreams.getChatStream,
    chatId && runId && prompt && !prompt.steer && prompt.delivery?.stage === "sent" && !answer
      ? { key, id: chatId, runId } : "skip");
  const interrupt = useChatEvent(() => {
    const current = utterance.current;
    if (current) {
      current.onend = current.onerror = null;
      utterance.current = null;
      speechSynthesis.cancel();
    }
    setRequest(undefined);
    read.current = "";
    setSpeaking(false);
  });
  useLayoutEffect(() => interrupt, [interrupt]);

  useEffect(() => {
    if (!request || !prompt || speaking || utterance.current) return;
    if (prompt.failure || answer?.failure) { interrupt(); return; }
    const text = (answer?.text ?? stream ?? "").slice(0, 6000)
      .replace(/```[\s\S]*?(?:```|$)/g, "").replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/https?:\/\/\S+|[`*_#>]/g, "").replace(/\s+/g, " ").trim();
    if (!text) return;
    // Engines can replace their progress text with a new item. Don't repeat an unchanged prefix at finalization.
    if (!text.startsWith(read.current)) read.current = "";
    const rest = text.slice(read.current.length);
    if (!rest.trim()) return;
    const boundary = rest.search(/[.!?。！？](?=\s|$)/);
    if (boundary < 0 && !answer && rest.length < 220) return;
    const end = boundary >= 0 && boundary < 220 ? boundary + 1 : rest.length <= 220 ? rest.length : Math.max(100, rest.lastIndexOf(" ", 220));
    const line = rest.slice(0, end);
    read.current += line;
    const next = new SpeechSynthesisUtterance(line.trim());
    const voices = speechSynthesis.getVoices();
    const language = navigator.language.split("-")[0];
    next.voice = voices.find(v => v.localService && v.lang === navigator.language)
      ?? voices.find(v => v.localService && v.lang.split("-")[0] === language) ?? null;
    next.onend = () => { utterance.current = null; setSpeaking(false); };
    next.onerror = () => { interrupt(); setError("Couldn’t play the reply. Check your device’s speech voices."); };
    utterance.current = next;
    setSpeaking(true);
    try { speechSynthesis.speak(next); }
    catch { interrupt(); setError("Speech playback is unavailable on this device."); }
  }, [request, prompt, answer, stream, speaking, interrupt]);

  const follow = useChatEvent((id: string) => { interrupt(); setError(""); setRequest(id); });
  return { speaking, error, interrupt, follow };
}

function snapshot(video: HTMLVideoElement): Promise<File | undefined> {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1024 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) return Promise.resolve(undefined);
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob ? new File([blob], "Perry Live.jpg", { type: blob.type }) : undefined), "image/jpeg", 0.8));
}

function stopCamera(stream: MediaStream) {
  for (const track of stream.getTracks()) { track.onended = null; track.stop(); }
}

export default function PerryLive({ typing, onTyping, options, onStop, chatId, messages, busy, waiting, access, engine, models, model, onModel, onSend, onEnd }: Props) {
  const reply = useSpokenReply(chatId, messages);
  const meter = useRef<HTMLSpanElement>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [started, setStarted] = useState(false);
  const [direct, setDirect] = useState<string>();
  const [outgoing, setOutgoing] = useState<Array<{ text: string; audio?: File }>>([]);
  const [inputError, setInputError] = useState("");
  const message = outgoing[0];
  const audioModel = model?.audio ? modelKey(model.engine, model.id) : undefined;
  const enqueue = (text: string, audio?: File) => {
    setOutgoing(items => items.length < 4 ? [...items, { text, audio }] : items);
  };
  const speech = useLiveSpeech(text => enqueue(text), meter, reply.interrupt, direct ? pcm => {
    enqueue("", new File([speechWav(pcm)], LIVE_AUDIO_FILE, { type: "audio/wav" }));
  } : undefined);
  const mute = useChatEvent(() => {
    setOutgoing([]); speech.abandon(true); setCamera(false);
  });
  // Consent applies only to the selected engine and model. Keep the microphone off if the route changes.
  useLayoutEffect(() => {
    if (direct && !busy && direct !== audioModel) {
      mute();
      setDirect(undefined);
      setInputError("The voice model changed. Resume to use local transcription.");
    }
  }, [direct, busy, audioModel, mute]);
  useEffect(() => {
    if (outgoing.length < 4) return;
    speech.abandon();
    setInputError("Sending is slow. The microphone is paused while your messages finish sending.");
  }, [outgoing]);
  const listening = speech.phase === "listening" || speech.phase === "starting";
  const available = speech.supported && Boolean(window.speechSynthesis && window.SpeechSynthesisUtterance);
  const start = useChatEvent(() => {
    setStarted(true);
    setInputError("");
    void speech.start();
  });
  useEffect(() => {
    if (!started && available && engine && !busy && access !== "full" && !document.hidden) start();
  }, [started, available, engine, busy, access, start]);
  const recommended = engine && modelFor(models ?? [], engine, "quick");
  const end = useChatEvent(onEnd);
  useEffect(() => {
    const hide = () => { if (document.hidden) end(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", end);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", end);
    };
  }, [end]);

  useLayoutEffect(() => {
    if (!camera) return;
    const video = preview.current!;
    let closed = false;
    let stream: MediaStream | undefined;
    const failed = () => {
      if (closed) return;
      setCamera(false);
      setCameraError("Camera unavailable. Check camera permissions or continue with voice only.");
    };
    void navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1024 }, facingMode: "user" } }).then(next => {
      if (closed) { stopCamera(next); return; }
      stream = next;
      for (const track of stream.getVideoTracks()) track.onended = failed;
      video.srcObject = stream;
      return video.play();
    }).catch(failed);
    return () => {
      closed = true;
      if (stream) stopCamera(stream);
      video.srcObject = null;
    };
  }, [camera]);

  useEffect(() => {
    if (!listening || model?.images === false) setCamera(false);
  }, [listening, model?.images]);

  // Hold words during a file upload or the switch from /chat to its new id. Discard any pending frame on mute, camera off or exit.
  useLayoutEffect(() => {
    if (!message || busy || document.hidden || (message.audio && (!direct || direct !== audioModel))) return;
    let cancelled = false;
    const send = async () => {
      const frame = camera && model?.images && preview.current ? await snapshot(preview.current).catch(() => undefined) : undefined;
      if (cancelled || document.hidden) return;
      if (camera && !frame) setCameraError("The camera wasn’t ready. Sent voice only.");
      const request = onSend(message.text, [...(message.audio ? [message.audio] : []), ...(frame ? [frame] : [])]);
      if (request) { reply.follow(request); setOutgoing(items => items.slice(1)); }
    };
    void send();
    return () => { cancelled = true; };
  }, [message, direct, audioModel, busy, camera, model?.images, onSend, reply.follow]);

  const status = !started && available && engine && access === "full" ? "Tap the mic to start" : speech.phase === "starting" ? "Connecting…" : reply.speaking ? "Speaking" : !listening ? "Mic off"
    : speech.writing && !direct ? "Transcribing…" : message ? "Sending…" : waiting ? "Working" : "Listening";
  const keyboardLabel = typing ? "Hide keyboard" : "Show keyboard";
  const cameraLabel = camera ? "Turn camera off" : "Share a snapshot with each spoken message";
  const micLabel = listening ? "Mute microphone" : started ? "Resume microphone" : "Start talking";
  const compact = typing || !!chatId;
  const control = "size-10 rounded-full [&_svg]:size-[18px]";

  return <section aria-label="Perry Live" className="flex flex-col items-center gap-4 py-4">
    <div className="flex flex-col items-center gap-3">
      <div className="flex items-center gap-3">
        <div className={compact || camera ? "size-16" : "size-32"}>
          <span ref={meter} className={styles.orb} data-speaking={reply.speaking} data-muted={!listening && !reply.speaking} aria-hidden />
        </div>
        {camera && <video ref={preview} muted playsInline className="h-20 max-w-40 rounded-xl bg-black object-contain" />}
      </div>
      <div className="flex items-center gap-2 text-sm font-medium">
        <span role="status">{status}</span>
        {reply.speaking && <Button size="icon" className="rounded-full" variant="secondary" aria-label="Skip spoken reply" title="Skip spoken reply" onClick={reply.interrupt}><VolumeXIcon /></Button>}
        {waiting && onStop && !typing && <Button size="icon" className="rounded-full" variant="secondary" aria-label="Stop the reply" title="Stop the reply" onClick={onStop}><SquareIcon className="size-3 fill-current" /></Button>}
      </div>
    </div>
    {!available ? <p className="text-xs text-muted-foreground">Voice needs a microphone and speech playback.</p>
      : !engine ? <p className="text-xs text-muted-foreground">Choose a model in voice settings.</p>
      : !started && access === "full" && <p className="text-xs text-warning">Full access lets Perry act without asking.</p>}
    {listening && (camera || direct) && <p className="-mt-3 text-xs text-muted-foreground">
      {camera && "One photo saved per message"}{camera && direct && " · "}{direct && "Audio saved in chat"}
    </p>}
    <div role="group" aria-label="Voice controls" className="flex items-center gap-1 rounded-full bg-card p-1.5 shadow-float ring-1 ring-border">
      <Button size="icon" variant="ghost" className={control} aria-label={keyboardLabel} title={keyboardLabel} aria-pressed={typing} onClick={onTyping}><KeyboardIcon /></Button>
      <Button size="icon" variant={camera ? "secondary" : "ghost"} className={control} aria-pressed={camera} aria-label={cameraLabel}
        title={model?.images ? cameraLabel : "This model doesn’t accept photos"} disabled={!listening || !model?.images}
        onClick={() => { setCameraError(""); setCamera(!camera); }}>{camera ? <VideoIcon /> : <VideoOffIcon />}</Button>
      <Button size="icon" variant={listening ? "default" : "secondary"} className="mx-1 size-12 rounded-full" aria-label={micLabel} title={micLabel}
        disabled={!listening && (!available || !engine || busy || speech.writing || speech.failed > 0)} onClick={listening ? mute : start}>
        {listening ? <MicIcon className="size-5" /> : <MicOffIcon className="size-5" />}
      </Button>
      <Popover>
        <PopoverTrigger render={<Button size="icon" variant="ghost" className={control} aria-label="Voice settings" title="Voice settings" />}>
          <SlidersHorizontalIcon />
        </PopoverTrigger>
        <PopoverContent side="top" sideOffset={14} className="w-72 rounded-2xl" aria-label="Voice settings">
          {options}
          {recommended && recommended.id !== model?.id &&
            <button className="link text-left text-xs" onClick={() => onModel(modelKey(recommended.engine, recommended.id))}>Use {recommended.name} for faster replies</button>}
          {audioModel && <label className="flex items-start gap-2 border-t pt-3 text-xs">
            <input type="checkbox" checked={direct === audioModel} disabled={busy || speech.writing || !!message || !!speech.failed}
              onChange={event => { mute(); speech.clearModel(); setDirect(event.target.checked ? audioModel : undefined); }} />
            <span>Save recordings in chat and send them to {model?.name}. Resume the mic to apply.</span>
          </label>}
          <p className="text-xs text-muted-foreground">Pause to send. Speak to interrupt.</p>
        </PopoverContent>
      </Popover>
      <Button size="icon" className={control} variant="secondary" aria-label="Exit voice mode" title="Exit voice mode" onClick={end}><XIcon /></Button>
    </div>
    {inputError && <p className="text-xs text-destructive" role="alert">{inputError}</p>}
    {(cameraError || reply.error) && <p className="text-xs text-destructive" role="alert">{cameraError || reply.error}</p>}
    <DictationNote dictation={{ speech, listening }} />
  </section>;
}
