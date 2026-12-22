"use client";

import { MicIcon, SquareIcon } from "lucide-react";
import { useRef, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { between, useLiveSpeech } from "@/components/notes/live-speech";
import { cn } from "@/lib/utils";
import type { PromptHandle } from "./prompt-editor";

/**
 * Dictation in the composer: Riff's (components/notes/live-speech.ts, Perry's own Whisper), written at the caret
 * instead of into a document, and shown there dimmed while they are being said where words come live. The hook closes the microphone, its meter and the recorder on unmount and when the
 * page is hidden. `halt` ends it for a send, and `forget` for another chat: both drop what was still being written down
 * (live-speech.ts, abandon), so words said for one message never land in the next.
 */
export function useDictation(editor: RefObject<PromptHandle | null>, touched: RefObject<boolean>) {
  const meter = useRef<HTMLSpanElement>(null);
  const speech = useLiveSpeech((text) => {
    const box = editor.current;
    if (!box) return;
    const { before } = box.around();
    box.replaceAroundCaret(0, 0, `${between(before, text)}${text}`);
  }, meter);
  const listening = speech.phase === "starting" || speech.phase === "listening";
  const toggle = () => {
    if (listening) { speech.stop(); return; }
    // A draft that was never clicked into takes the words at its end, not at the start of the box.
    if (!touched.current) editor.current?.focus("end");
    // Back to the box from the button, so Enter sends what was said rather than pressing the button again. Not by touch,
    // where that would bring the keyboard up.
    else if (window.matchMedia("(pointer: fine)").matches) editor.current?.focus();
    void speech.start();
  };
  /** The message was sent: the microphone closes with it, what failed to be written down stays for Try again. */
  const halt = () => speech.abandon();
  /** The box now holds another chat's draft: nothing said or kept belongs to it. */
  const forget = () => speech.abandon(true);
  return { speech, meter, listening, toggle, halt, forget };
}

type Dictation = ReturnType<typeof useDictation>;

const cannotDictate = () => typeof window !== "undefined" && !window.isSecureContext
  ? "Dictation needs Perry opened at localhost, over HTTPS, or in the desktop app. You can still type."
  : "This browser can't record audio. You can still type, or use the desktop app.";

/** The composer's microphone: a ring follows how loud it hears you, so a muted microphone shows at once. */
export function MicButton({ dictation: { speech, meter, listening, toggle }, disabled }: { dictation: Dictation; disabled?: boolean }) {
  const label = !speech.supported ? "Dictation isn't available here" : listening ? "Stop dictating" : "Dictate";
  return (
    <Tooltip>
      <span className="relative inline-flex shrink-0">
        {speech.phase === "listening" && <span ref={meter} aria-hidden className="pointer-events-none absolute inset-0 rounded-full bg-foreground/15 transition-transform duration-75 ease-linear motion-reduce:hidden" />}
        <TooltipTrigger render={
          <Button type="button" variant="ghost" size="icon" aria-label={label} aria-pressed={listening} disabled={!speech.supported || (!listening && disabled)}
            onClick={toggle} data-composer-mic data-phase={speech.phase} data-writing={speech.writing || undefined}
            className={cn("relative rounded-full", listening ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background" : "text-muted-foreground")} />
        }>
          {speech.phase === "starting" ? <Spinner /> : listening ? <SquareIcon className="size-3.5 fill-current" /> : <MicIcon />}
        </TooltipTrigger>
      </span>
      <TooltipContent>{speech.supported ? label : cannotDictate()}</TooltipContent>
    </Tooltip>
  );
}

/** What dictation needs the person to know: the speech model to download, words that were not written down, a microphone that failed. */
export function DictationNote({ dictation: { speech, listening } }: { dictation: Pick<Dictation, "speech" | "listening"> }) {
  const model = speech.model;
  let body: ReactNode;
  let actions: ReactNode;
  let error = false;
  if (model && model.state !== "ready") {
    error = model.state === "failed";
    if (model.state === "downloading") {
      const percent = Math.round((model.progress ?? 0) * 100);
      body = <div data-dictation-progress><p>Downloading the speech model… <span className="tabular-nums">{percent}%</span></p><Progress value={percent} className="mt-2" aria-label="Speech model download" /></div>;
      actions = <Button type="button" size="sm" variant="ghost" onClick={speech.clearModel}>Hide</Button>;
    } else {
      body = model.state === "failed" ? <p>{model.error}</p>
        : <><p className="font-medium">Dictation needs Perry&apos;s speech model</p><p className="mt-0.5 text-muted-foreground">It downloads once{model.size ? ` (${model.size})` : ""}. After that, what you say is written down on Perry&apos;s computer and never sent anywhere else.</p></>;
      actions = <>
        <Button type="button" size="sm" variant="ghost" onClick={speech.clearModel}>Not now</Button>
        <Button type="button" size="sm" onClick={() => void speech.download()} data-dictation-download>{model.state === "failed" ? "Try again" : "Download"}</Button>
      </>;
    }
  } else if (speech.failed > 0 && !listening && !speech.writing) {
    error = true;
    body = <p>{speech.error || "Some of what you said wasn't written down yet."}</p>;
    actions = <>
      <Button type="button" size="sm" variant="ghost" onClick={speech.discard}>Discard</Button>
      <Button type="button" size="sm" variant="outline" onClick={speech.retry}>Try again</Button>
    </>;
  } else if (speech.error) {
    error = true;
    body = <p>{speech.error}</p>;
    actions = <Button type="button" size="sm" variant="ghost" onClick={speech.clearError}>Dismiss</Button>;
  } else {
    return null;
  }
  return (
    <div role={error ? "alert" : "status"} data-dictation-note
      className="mx-2.5 mb-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-muted/60 px-3 py-2.5 text-sm">
      <div className={cn("min-w-0 flex-1", error && "text-destructive")}>{body}</div>
      <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
    </div>
  );
}
