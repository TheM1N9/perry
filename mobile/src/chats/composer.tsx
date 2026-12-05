/**
 * Writing to Perry, in T3 Code's composer (src/t3/components: ComposerSurface, ComposerToolbar,
 * ComposerAttachmentStrip; its ThreadComposer's layout): words, photos, the camera, files, and voice notes held on
 * the mic. Sent while a reply runs, a message steers it, as on the dashboard.
 *
 * The text box keeps its own text (it is not handed a `value`): a chat redraws many times a second while a reply
 * streams, and a box whose every key goes through React state can drop one when a redraw lands between two keys.
 * Only "is there something to send" is state here. What was typed and not sent stays with its chat while the app
 * runs.
 */
import * as Haptics from "expo-haptics";
import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { Linking, Platform, Pressable, TextInput, View, type TextInputInstance } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { ComposerAttachmentStrip } from "~/t3/components/ComposerAttachmentStrip";
import { COMPOSER_BOTTOM_GUTTER, ComposerSurface } from "~/t3/components/ComposerSurface";
import { ComposerActionButton, ComposerToolbarButton } from "~/t3/components/ComposerToolbar";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Menu } from "~/t3/components/ui/Menu";
import { useAppearancePreferences } from "~/t3/features/settings/appearance/AppearancePreferencesProvider";
import { useComposerTextRole } from "~/t3/features/settings/appearance/useScaledTextRole";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import type { LocalFile } from "./files";
import { MAX_FILES, pickFiles, pickPhotos, takePhoto, type Picked } from "./pick";
import { useVoiceNote } from "./voice";

/** What was typed and not sent, per chat, while the app runs. Bounded: the oldest goes first. */
const drafts = new Map<string, string>();
const MAX_DRAFTS = 50;
function keepDraft(key: string, text: string) {
  drafts.delete(key);
  if (!text) return;
  drafts.set(key, text);
  if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
}
/** Unpairing forgets them, with the rest of the session ((paired)/_layout.tsx). */
export function clearDrafts() {
  drafts.clear();
}

/**
 * The messages fade into the screen behind the composer and under it, to the bottom edge, as T3's composer has them.
 * T3 draws it with uniwind's bg-linear classes, which draw nothing in this build; an SVG gradient does the same.
 */
function ComposerFade({ color }: { color: string }) {
  const id = `composer-fade-${useId().replace(/:/g, "")}`;
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: -FADE_ABOVE, bottom: 0, left: 0, right: 0 }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset={0} stopColor={color} stopOpacity={0} />
            <Stop offset={0.35} stopColor={color} stopOpacity={0.9} />
            <Stop offset={0.55} stopColor={color} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}
const FADE_ABOVE = 24;

/** The composer's widest, as the messages above it (feed.tsx). */
const CONTENT_MAX_WIDTH = 720;
/** The pill's shape and padding at T3's regular control size (its useComposerChrome). */
const SURFACE_RADIUS = 27;
const SURFACE_PADDING_VERTICAL = 2;
/** A tap's feedback where there is a motor to give it. */
const tapFeedback = () => { if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined); };

const ATTACH_ACTIONS = [
  { id: "photos", title: "Photos", image: "photo" },
  { id: "camera", title: "Camera", image: "camera" },
  { id: "files", title: "File", image: "folder" },
];

export const Composer = memo(function Composer({ draftKey, busy, replying, disabled, bottomInset, placeholder, beforeSend, onSend, onStop }: {
  /** Which chat's draft this box holds ("new" for a chat not made yet). */
  draftKey: string;
  /** A message of this chat is still on its way to Perry: one tap sends once (E29). */
  busy: boolean;
  replying: boolean;
  /** Not connected: nothing can be sent. */
  disabled: boolean;
  /** Below the pill: the safe area while the keyboard is down (T3's composer bottom inset). */
  bottomInset: number;
  /** In place of the usual words in the empty box: what sending does now. */
  placeholder?: string;
  /**
   * Run before a message goes (declining the approvals it answers, as T3's composer does). What it returns is said in
   * the composer, and the message stays to send again; null lets it go.
   */
  beforeSend?: () => Promise<string | null>;
  onSend: (text: string, files: LocalFile[]) => void;
  onStop: () => void;
}) {
  const theme = useUniwindTheme();
  const { fontFamilies } = useAppearancePreferences();
  const textRole = useComposerTextRole();
  const input = useRef<TextInputInstance>(null);
  const text = useRef(drafts.get(draftKey) ?? "");
  const [hasText, setHasText] = useState(() => text.current.trim().length > 0);
  const [files, setFiles] = useState<Array<LocalFile & { id: string }>>([]);
  const [problem, setProblem] = useState<{ message: string; settings?: boolean } | null>(null);
  const [attaching, setAttaching] = useState(false);
  /** beforeSend is running: the box holds still until it is done. */
  const [holding, setHolding] = useState(false);
  const nextId = useRef(0);
  const withIds = (added: LocalFile[]) => added.map((file) => ({ ...file, id: String(nextId.current++) }));
  const voice = useVoiceNote({
    onSend: (file) => {
      tapFeedback();
      if (!beforeSend) { onSend("", [file]); return; }
      // A voice note answers a waiting approval as words do: declined first, or kept here to send again.
      void beforeSend().catch((error: unknown) => error instanceof Error ? error.message : String(error)).then((refused) => {
        if (!refused) { onSend("", [file]); return; }
        setFiles((items) => [...items, ...withIds([file])].slice(0, MAX_FILES));
        setProblem({ message: refused });
      });
    },
    onKeep: (file, why) => { setFiles((items) => [...items, ...withIds([file])].slice(0, MAX_FILES)); setProblem({ message: why }); },
    onProblem: (message, settings) => setProblem({ message, settings }),
  });

  // Each change is kept as it is typed, so leaving the chat keeps the draft. Nothing is written on unmount: unpairing
  // clears the drafts while this screen unmounts. The chat screen gives each chat its own composer (keyed on it).

  const onChangeText = useCallback((value: string) => {
    text.current = value;
    keepDraft(draftKey, value);
    const some = value.trim().length > 0;
    setHasText((before) => before === some ? before : some);
  }, [draftKey]);

  const add = async (pick: (existing: LocalFile[]) => Promise<Picked>) => {
    setAttaching(false);
    try {
      const picked = await pick(files);
      if (picked.problem) setProblem({ message: picked.problem, settings: /Settings/.test(picked.problem) });
      // The pickers took the limits into account already (pick.ts, admit).
      if (picked.files.length) setFiles((items) => [...items, ...withIds(picked.files)].slice(0, MAX_FILES));
    } catch (error) {
      setProblem({ message: `Couldn't add that: ${error instanceof Error ? error.message : String(error)}` });
    }
  };
  const pickers: Record<string, (existing: LocalFile[]) => Promise<Picked>> = { photos: pickPhotos, camera: takePhoto, files: pickFiles };

  const something = hasText || files.length > 0;
  const canSend = !disabled && !busy && !holding && something;
  const send = async () => {
    if (!canSend) return;
    if (beforeSend) {
      setHolding(true);
      const refused = await beforeSend().catch((error: unknown) => error instanceof Error ? error.message : String(error));
      setHolding(false);
      if (refused) { setProblem({ message: refused }); return; }
    }
    onSend(text.current.trim(), files.map(({ id: _id, ...file }) => file));
    input.current?.clear();
    onChangeText("");
    setFiles([]); setProblem(null);
    tapFeedback();
  };

  const recording = voice.state.phase === "recording" ? voice.state : null;
  const attachDisabled = disabled || files.length >= MAX_FILES;
  const attachButton = (
    <Pressable
      accessibilityLabel={attaching ? "Close attachments" : "Add photos or files"}
      accessibilityRole="button"
      accessibilityState={{ disabled: attachDisabled, ...(Platform.OS === "web" ? { expanded: attaching } : {}) }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={attachDisabled}
      // On a phone the menu opens on the tap; the web has no native menu, so the choices open in a row.
      onPress={Platform.OS === "web" ? () => setAttaching((open) => !open) : undefined}
    >
      <SymbolView name={attaching ? "xmark" : "plus"} size={20} weight="regular" tintColorClassName="accent-icon" type="monochrome" />
    </Pressable>
  );

  return (
    <View className="px-[12px]" style={{ paddingTop: 6, paddingBottom: bottomInset + COMPOSER_BOTTOM_GUTTER }}>
      <ComposerFade color={theme["--color-screen"]} />
      <View className="relative w-full self-center" style={{ maxWidth: CONTENT_MAX_WIDTH }}>
        {attaching && Platform.OS === "web" ? (
          <View className="flex-row gap-2 pb-2">
            <ComposerToolbarButton label="Photos" icon="photo" showChevron={false} onPress={() => void add(pickPhotos)} />
            <ComposerToolbarButton label="File" icon="doc" showChevron={false} onPress={() => void add(pickFiles)} />
          </View>
        ) : null}
        <ComposerSurface animateLayout={false} style={{ borderRadius: SURFACE_RADIUS, borderCurve: "circular", overflow: "hidden", paddingVertical: SURFACE_PADDING_VERTICAL }}>
          {problem ? (
            <View accessibilityRole="alert" className="flex-row items-center gap-1.5 px-4 py-1.5">
              <SymbolView name="exclamationmark.triangle" size={13} tintColorClassName="accent-warning-foreground" type="monochrome" />
              <Text className="min-w-0 flex-1 text-xs text-warning-foreground">{problem.message}</Text>
              {problem.settings && Platform.OS !== "web" ? (
                <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()} hitSlop={6} className="min-h-8 justify-center active:opacity-70">
                  <Text className="font-t3-medium text-xs text-primary">Open Settings</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={() => setProblem(null)} hitSlop={8} className="size-7 items-center justify-center active:opacity-70">
                <SymbolView name="xmark" size={11} tintColorClassName="accent-icon" type="monochrome" />
              </Pressable>
            </View>
          ) : null}
          {files.length ? (
            <View className="px-[14px] pb-2.5 pt-2">
              <ComposerAttachmentStrip
                attachments={files.map((file) => ({ id: file.id, uri: file.uri, name: file.name, mimeType: file.mime, voice: file.voice }))}
                onRemove={(id) => setFiles((items) => items.filter((file) => file.id !== id))}
              />
            </View>
          ) : null}
          {/* The mic stays mounted while it is held: the release that sends the voice note comes to it. */}
          <View className="flex-row items-end">
            {recording ? (
              <RecordingBar startedAt={recording.startedAt} handsFree={recording.handsFree} cancelling={recording.cancelling} onCancel={voice.cancel} onSend={voice.send} />
            ) : (<>
              {Platform.OS === "web" || attachDisabled ? attachButton : (
                <Menu accessible accessibilityLabel="Add photos or files" accessibilityRole="button" actions={ATTACH_ACTIONS}
                  onPressAction={({ nativeEvent }) => { const pick = pickers[nativeEvent.event]; if (pick) void add(pick); }}>
                  {attachButton}
                </Menu>
              )}
              <View className="min-w-0 flex-1">
                <TextInput ref={input} defaultValue={text.current} onChangeText={onChangeText} multiline
                  placeholder={placeholder ?? (replying ? "Steer the reply…" : "Message Perry")} placeholderTextColor={theme["--color-foreground-muted"]} cursorColor={theme["--color-focus"]} selectionColor={theme["--color-focus"]}
                  accessibilityLabel={replying ? "Message, to steer the reply" : "Message"} editable={!disabled && !holding}
                  style={{
                    fontFamily: fontFamilies.regular, fontSize: textRole.fontSize, lineHeight: textRole.lineHeight, color: theme["--color-foreground"],
                    minHeight: 44, maxHeight: textRole.lineHeight * 5 + 22, paddingTop: 11, paddingBottom: 11, paddingHorizontal: 4,
                    ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}),
                  }} />
              </View>
              {something ? (
                <ComposerActionButton accessibilityLabel={replying ? "Send, to steer the reply" : "Send"} icon="arrow.up" disabled={!canSend} onPress={() => void send()} />
              ) : replying ? (
                <ComposerActionButton accessibilityLabel="Stop the reply" icon="stop.fill" variant="danger" onPress={onStop} />
              ) : null}
            </>)}
            {recording?.handsFree || (!recording && something) ? null : (
              <View {...(disabled ? {} : voice.responder)} accessible accessibilityRole="button" accessibilityLabel="Voice note"
                accessibilityHint="Hold to record, release to send. Slide left to cancel. Tap to record hands-free."
                accessibilityActions={[{ name: "activate" }]} onAccessibilityAction={() => voice.toggle()}
                className="size-[44px] shrink-0 items-center justify-center" style={{ opacity: disabled ? 0.4 : 1 }}>
                <View className={voice.state.phase === "idle" ? "size-[30px] items-center justify-center rounded-full" : "size-[30px] items-center justify-center rounded-full bg-danger"}>
                  <SymbolView name="mic" size={18} tintColorClassName={voice.state.phase === "idle" ? "accent-icon" : "accent-danger-foreground"} type="monochrome" />
                </View>
              </View>
            )}
          </View>
        </ComposerSurface>
      </View>
    </View>
  );
});

function RecordingBar({ startedAt, handsFree, cancelling, onCancel, onSend }: { startedAt: number; handsFree: boolean; cancelling: boolean; onCancel: () => void; onSend: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <View className="min-h-[44px] flex-1 flex-row items-center gap-2 pl-4 pr-1" accessibilityLiveRegion="polite">
      <View className="size-2.5 rounded-full bg-danger" />
      <Text accessibilityLabel={`Recording, ${seconds} seconds`} className="min-w-12 font-mono text-sm tabular-nums text-foreground">{clock}</Text>
      {handsFree ? (
        <View className="flex-1 flex-row items-center justify-end gap-2">
          <ComposerToolbarButton label="Cancel" showChevron={false} onPress={onCancel} />
          <ComposerToolbarButton label="Send" variant="primary" showChevron={false} onPress={onSend} />
        </View>
      ) : (
        <Text className={cancelling ? "flex-1 text-center text-sm text-danger-foreground" : "flex-1 text-center text-sm text-foreground-muted"}>
          {cancelling ? "Release to cancel" : "‹ Slide left to cancel · release to send"}
        </Text>
      )}
    </View>
  );
}
