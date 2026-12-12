"use client";

import { AudioLinesIcon, MicIcon, MicOffIcon, VideoIcon, VideoOffIcon, VolumeXIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@/client/react";
import { useLiveSpeech } from "@/components/notes/live-speech";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { ChatMessage } from "@/convex/dashboard";
import { ACCESS_LABELS, modelKey, type Access, type ModelOption } from "@/convex/lib/commands";
import type { EngineKind } from "@/convex/lib/engines";
import { modelFor } from "@/convex/lib/routing";
import { LIVE_AUDIO_FILE, speechWav } from "@/lib/voice-note";
import { useSession } from "@/lib/session";
import { DictationNote } from "./dictation";
import { useChatEvent } from "./render-isolation";

type Props = {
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

export default function PerryLive({ chatId, messages, busy, waiting, access, engine, models, model, onModel, onSend, onEnd }: Props) {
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

  const status = speech.phase === "starting" ? "Opening microphone…" : reply.speaking ? "Speaking" : !listening ? "Mic off"
    : speech.writing && !direct ? "Transcribing…" : message ? "Sending…" : waiting ? "Listening while working" : "Listening";

  return <section aria-label="Perry Live" className="m-2 rounded-2xl bg-primary/5 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="relative grid size-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
          <span ref={meter} className="absolute inset-0 rounded-full bg-primary/10" />
          <AudioLinesIcon className="size-5" />
        </span>
        <div><p className="text-sm font-medium">Perry Live</p>
          <p role="status" className="text-xs text-muted-foreground">{started ? status : "Voice conversation"}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {reply.speaking && <Button size="icon" variant="ghost" aria-label="Skip spoken reply" title="Skip spoken reply" onClick={reply.interrupt}><VolumeXIcon /></Button>}
        {listening && <Button size="icon" variant={camera ? "secondary" : "ghost"} aria-pressed={camera} aria-label={camera ? "Turn camera off" : "Share a snapshot with each spoken message"}
          title={camera ? "Turn camera off" : "Share a snapshot with each spoken message"} disabled={!camera && !model?.images}
          onClick={() => { setCameraError(""); setCamera(!camera); }}>{camera ? <VideoIcon /> : <VideoOffIcon />}</Button>}
        {listening ? <Button size="icon" variant="ghost" aria-label="Mute microphone" title="Mute microphone" onClick={mute}><MicIcon /></Button> :
          <Button size="sm" className="rounded-full" disabled={!available || !engine || busy || speech.writing || speech.failed > 0}
            onClick={() => { setStarted(true); setInputError(""); void speech.start(); }}>{started ? <><MicOffIcon />Resume</> : "Start talking"}</Button>}
        <Button size="icon" className="rounded-full" variant="ghost" aria-label="Exit voice mode" title="Exit voice mode" onClick={end}>
          <XIcon />
        </Button>
      </div>
    </div>
    {!started && <div className="mt-2 space-y-1 text-xs text-muted-foreground">
      <p>Pauses send your words to this chat. Speak to interrupt playback. {access === "full" ? <strong className="text-warning">Full access lets Perry act without asking.</strong> : <>Actions follow your <strong className="text-foreground">{ACCESS_LABELS[access]}</strong> setting.</>}</p>
      {!available ? <p>Voice needs a microphone and speech playback on localhost, HTTPS or the desktop app.</p>
        : !engine ? <p>Choose a model in Reply options below.</p>
        : recommended && <p>{recommended.id === model?.id ? `${recommended.name} is the quick pick for voice.` :
          <button className="link" onClick={() => onModel(modelKey(recommended.engine, recommended.id))}>Use {recommended.name} for faster replies</button>} Change models in Reply options.</p>}
    </div>}
    {!listening && audioModel && <label className="mt-2 flex items-start gap-2 text-xs">
      <input type="checkbox" checked={direct === audioModel} disabled={speech.writing || !!message || !!speech.failed}
        onChange={event => setDirect(event.target.checked ? audioModel : undefined)} />
      <span>Send audio directly to {model?.name}. Each recording is saved in this chat and sent to the engine instead of a transcript.</span>
    </label>}
    {listening && direct && <p className="mt-2 text-xs text-muted-foreground">Direct audio on · Recordings are saved in this chat.</p>}
    {inputError && <p className="mt-2 text-xs text-destructive" role="alert">{inputError}</p>}
    {listening && !model?.images && <p className="mt-2 text-xs text-muted-foreground">For camera access, choose an engine that accepts images.</p>}
    {camera && <div className="mt-2 flex items-center gap-3">
      <video ref={preview} muted playsInline className="aspect-video w-28 rounded-lg bg-black object-contain" />
      <p className="text-xs">Camera on. Each spoken message saves one snapshot in this chat and shares it with the model.</p>
    </div>}
    {(cameraError || reply.error) && <p className="mt-2 text-xs text-destructive" role="alert">{cameraError || reply.error}</p>}
    <DictationNote dictation={{ speech, listening }} />
  </section>;
}
