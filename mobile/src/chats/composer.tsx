/**
 * Writing to Perry, in T3 Code's composer (src/t3/components: ComposerSurface, ComposerToolbar,
 * ComposerAttachmentStrip; its ThreadComposer's layout): words, photos, the camera and files. Sent while a reply runs,
 * a message steers it, as on the dashboard. Without a connection it can still be written and sent: it waits (outbox.ts).
 *
 * One layout, whether the keyboard is up or not: a row of attach, the words, the chat's model and Send. Words that
 * wrap go above that row, at the full width, and the box grows to six lines, or to the room there is. The text box is
 * the same one in both, only with other margins, so it keeps its cursor and keyboard.
 *
 * The text box keeps its own text (it is not handed a `value`): a chat redraws many times a second while a reply
 * streams, and a box whose every key goes through React state can drop one when a redraw lands between two keys.
 * Only "is there something to send" and "does it wrap" are state here. What was typed and not sent stays with its
 * chat (drafts.ts).
 */
import { useIsFocused } from "expo-router";
import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { Linking, Platform, Pressable, Text as RNText, TextInput, useColorScheme, useWindowDimensions, View, type TextInputInstance } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import type { EngineKind } from "@/convex/lib/engines";
import { ComposerAttachmentStrip } from "~/t3/components/ComposerAttachmentStrip";
import { COMPOSER_BOTTOM_GUTTER, ComposerSurface } from "~/t3/components/ComposerSurface";
import { haptic } from "~/ui/haptic";
import { ComposerActionButton, ComposerInlineControl, ComposerToolbarButton } from "~/t3/components/ComposerToolbar";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Menu } from "~/t3/components/ui/Menu";
import { useAppearancePreferences } from "~/t3/features/settings/appearance/AppearancePreferencesProvider";
import { useComposerTextRole } from "~/t3/features/settings/appearance/useScaledTextRole";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { addToDraft, heldDraft, joinText, keepDraft, openBox, readDraft } from "./drafts";
import { EngineIcon } from "./engine-icon";
import type { LocalFile } from "./files";
import { MAX_FILES, pickFiles, pickPhotos, takePhoto, type Picked } from "./pick";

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
const SURFACE_RADIUS = 25;
const SURFACE_PADDING = 3;
/** The row of controls, and each control in it. */
const ROW = 44;
const MAX_LINES = 6;
/** Around the words once they are above the row. */
const WRAPPED_PADDING = { top: 3, bottom: 3 };
/** Over them, also while they scroll. */
const WRAPPED_MARGIN = 8;
/** What the attached files take above the words. */
const FILES_HEIGHT = 84;
/** Beside the words while they are on one line: the logo with its arrow, and Send. Measured once drawn. */
const CONTROLS_WIDTH = 96;
/** Room to spare before words go back beside the controls, so they don't go to and fro at the edge. */
const FITS_WITH = 12;

const ATTACH_ACTIONS = [
  { id: "photos", title: "Photos", image: "photo" },
  { id: "camera", title: "Camera", image: "camera" },
  { id: "files", title: "File", image: "folder" },
];

/** What the logo shows: the model that answers and how long it thinks. */
export type ComposerModel = { engine?: EngineKind; name: string; level?: string };

export const Composer = memo(function Composer({ serverId, draftKey, busy, replying, disabled, focusFirst, room, bottomInset, model, onModel, onSend, onStop, stopping }: {
  serverId: string;
  /** Which chat's draft this box holds ("new" for a chat not made yet). */
  draftKey: string;
  /** A message of this chat is still on its way to Perry: one tap sends once (E29). */
  busy: boolean;
  replying: boolean;
  /** Nothing can be written here now: the chat isn't there yet, or is being made. */
  disabled: boolean;
  /** Opens with the keyboard up. */
  focusFirst: boolean;
  /** The height there is for the whole composer, above the keyboard: its row of controls always fits in it. */
  room: number;
  /** Below the pill: the safe area while the keyboard is down (T3's composer bottom inset). */
  bottomInset: number;
  /** Null where the paired Perry offers no models: there is nothing to choose. */
  model: ComposerModel | null;
  onModel: () => void;
  /** False when it was not taken, so it stays in the box. */
  onSend: (text: string, files: LocalFile[]) => boolean;
  onStop: () => void;
  /** The Stop was sent and not yet answered. */
  stopping?: boolean;
}) {
  const theme = useUniwindTheme();
  const { fontFamilies } = useAppearancePreferences();
  const textRole = useComposerTextRole();
  const input = useRef<TextInputInstance>(null);
  const [first] = useState(() => readDraft(serverId, draftKey));
  const text = useRef(first.text);
  /** Words that came from a share while the box was open: how many times the input started again. */
  const [shared, setShared] = useState(0);
  const [hasText, setHasText] = useState(() => first.text.trim().length > 0);
  const nextId = useRef(0);
  const withIds = (added: LocalFile[]) => added.map((file) => ({ ...file, id: String(nextId.current++) }));
  const [files, setFiles] = useState<Array<LocalFile & { id: string }>>(() => withIds(first.files));
  const [problem, setProblem] = useState<{ message: string; settings?: boolean } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const scheme = useColorScheme();
  const writing = useRef(false);
  // Not from under a sheet over this screen.
  const shows = useIsFocused();
  const focused = useRef(false);
  useEffect(() => {
    if (!focusFirst || disabled || focused.current) return;
    focused.current = true;
    input.current?.focus();
  }, [focusFirst, disabled]);

  // --- One line, or wrapped ---------------------------------------------------------------------------------------
  const [wrapped, setWrapped] = useState(false);
  /** Words on one line above the controls, being measured: they go back beside them once they fit there. */
  const [measured, setMeasured] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [controlsWidth, setControlsWidth] = useState(CONTROLS_WIDTH);
  // iPhone's text role is already at the owner's text size; elsewhere the text box scales it.
  const { fontScale } = useWindowDimensions();
  /** With larger text the model's name gets all the room there is, and how long it thinks is in the sheet behind it. */
  const large = fontScale >= 1.35;
  const line = textRole.lineHeight * (Platform.OS === "ios" ? 1 : fontScale);
  const rowHeight = Math.max(ROW, Math.ceil(line) + 12);
  const beside = (rowHeight - line) / 2;
  const padding = wrapped ? WRAPPED_PADDING : { top: beside, bottom: beside };
  /** How many lines the words take now: it isn't said again for a change within a line (onChangeText). */
  const taking = useRef(1);
  const above = useRef(false);
  useEffect(() => { above.current = wrapped; }, [wrapped]);
  const onContentSize = (height: number) => {
    const taken = Math.round((height - padding.top - padding.bottom) / line);
    taking.current = taken;
    if (!wrapped && taken > 1) setWrapped(true);
    else if (wrapped) setMeasured(taken <= 1 ? text.current : null);
  };
  const onMeasured = (wide: number) => {
    setMeasured(null);
    if (wide > 0 && wide <= width - (ROW + 4) - (controlsWidth + 4) - FITS_WITH) setWrapped(false);
  };
  /** What a problem and the choices to attach take above the words, while they show. */
  const [problemHeight, setProblemHeight] = useState(0);
  const [choicesHeight, setChoicesHeight] = useState(0);
  const lines = Math.max(1, Math.min(MAX_LINES, Math.floor(
    (room - (problem ? problemHeight : 0) - (attaching ? choicesHeight : 0) - rowHeight - 2 * SURFACE_PADDING - COMPOSER_BOTTOM_GUTTER - 12 - WRAPPED_MARGIN - WRAPPED_PADDING.top - WRAPPED_PADDING.bottom - (files.length ? FILES_HEIGHT : 0)) / line)));

  // Each change is kept as it is typed, so leaving the chat keeps the draft. Nothing is written on unmount: unpairing
  // clears the drafts while this screen unmounts. The chat screen gives each chat its own composer (keyed on it).
  const attached = useRef(first.files);
  const keep = useCallback(() => keepDraft(serverId, draftKey, { text: text.current, files: attached.current }), [serverId, draftKey]);
  // Two picks can be open at once: each adds to what is there when it ends, not when it began.
  const latestFiles = useRef(files);
  const changeFiles = (change: (items: typeof files) => typeof files) => {
    const next = change(latestFiles.current);
    latestFiles.current = next;
    attached.current = next.map(({ id: _id, ...file }) => file);
    setFiles(next);
    keep();
  };
  const onChangeText = useCallback((value: string) => {
    text.current = value;
    keep();
    const some = value.trim().length > 0;
    setHasText((before) => before === some ? before : some);
    if (!value) setWrapped(false);
    // Only words above the controls are measured: beside them, a second line says so by itself.
    setMeasured(value && above.current && taking.current <= 1 && !value.includes("\n") ? value : null);
  }, [keep]);

  const take = useRef<(added: LocalFile[], words?: string) => void>(undefined);
  useEffect(() => {
    take.current = (added, words) => {
      if (added.length) changeFiles((items) => [...items, ...withIds(added)].slice(0, MAX_FILES));
      // The box is not controlled: a new key makes it start again from the words as they now are.
      if (words?.trim()) { text.current = joinText(text.current, words); keep(); setHasText(true); setShared((count) => count + 1); }
    };
  });
  useEffect(() => openBox(draftKey, (added, words) => take.current?.(added, words)), [draftKey]);
  // A new chat sent while a photo was being picked is this chat by then. One picked before it was made comes along.
  const chat = useRef(draftKey);
  useEffect(() => {
    const was = chat.current;
    if (was === draftKey) return;
    chat.current = draftKey;
    if (!attached.current.length || heldDraft(serverId, was)?.files !== attached.current) return;
    keep();
    keepDraft(serverId, was, { text: "", files: [] });
  }, [serverId, draftKey, keep]);
  const add = async (pick: (existing: LocalFile[]) => Promise<Picked>) => {
    setAttaching(false);
    try {
      const picked = await pick(files);
      if (picked.problem) setProblem({ message: picked.problem, settings: /Settings/.test(picked.problem) });
      // The pickers took the limits into account already (pick.ts, admit).
      if (picked.files.length) addToDraft(serverId, chat.current, picked.files, MAX_FILES);
    } catch (error) {
      setProblem({ message: `Couldn't add that: ${error instanceof Error ? error.message : String(error)}` });
    }
  };
  const pickers: Record<string, (existing: LocalFile[]) => Promise<Picked>> = { photos: pickPhotos, camera: takePhoto, files: pickFiles };

  const something = hasText || files.length > 0;
  const canSend = !disabled && !busy && something;
  const send = () => {
    if (!canSend || !onSend(text.current.trim(), attached.current)) return;
    input.current?.clear();
    changeFiles(() => []);
    onChangeText("");
    setProblem(null);
    setAttaching(false);
    haptic.light();
  };

  const attachDisabled = disabled || files.length >= MAX_FILES;
  // iPhone opens a native menu, which VoiceOver opens too. Android's menu view opens only from a touch, not from
  // TalkBack, and the web has none: there the choices open in a row above the box.
  const inline = Platform.OS !== "ios";
  const attachButton = (
    <Pressable
      accessible={inline || attachDisabled}
      accessibilityLabel={attaching ? "Close attachments" : "Add photos or files"}
      accessibilityRole="button"
      accessibilityState={{ disabled: attachDisabled, ...(inline ? { expanded: attaching } : {}) }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={attachDisabled}
      onPress={inline ? () => setAttaching((open) => !open) : undefined}
    >
      <SymbolView name={attaching ? "xmark" : "plus"} size={20} weight="regular" tintColorClassName="accent-icon" type="monochrome" />
    </Pressable>
  );

  return (
    <View className="px-[12px]" style={{ paddingTop: 6, paddingBottom: bottomInset + COMPOSER_BOTTOM_GUTTER }}>
      <ComposerFade color={theme["--color-screen"]} />
      <View className="relative w-full self-center" style={{ maxWidth: CONTENT_MAX_WIDTH }}>
        {attaching && inline ? (
          <View className="flex-row gap-2 pb-2" onLayout={(event) => setChoicesHeight(event.nativeEvent.layout.height)}>
            <ComposerToolbarButton label="Photos" icon="photo" showChevron={false} onPress={() => void add(pickPhotos)} />
            {Platform.OS === "web" ? null : <ComposerToolbarButton label="Camera" icon="camera" showChevron={false} onPress={() => void add(takePhoto)} />}
            <ComposerToolbarButton label="File" icon="doc" showChevron={false} onPress={() => void add(pickFiles)} />
          </View>
        ) : null}
        <ComposerSurface animateLayout={false} style={{ borderRadius: SURFACE_RADIUS, borderCurve: "circular", overflow: "hidden", padding: SURFACE_PADDING }}>
          {problem ? (
            <View accessibilityRole="alert" className="flex-row items-center gap-1.5 px-4 py-1.5" onLayout={(event) => setProblemHeight(event.nativeEvent.layout.height)}>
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
            <View className="px-[12px] pb-2.5 pt-2">
              <ComposerAttachmentStrip
                attachments={files.map((file) => ({ id: file.id, uri: file.uri, name: file.name, mimeType: file.mime, voice: file.voice }))}
                onRemove={(id) => changeFiles((items) => items.filter((file) => file.id !== id))}
              />
            </View>
          ) : null}
          <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
            {measured !== null ? (
              <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden className="absolute left-0 top-0 h-0 flex-row overflow-hidden opacity-0" style={{ width: 4000 }}>
                <RNText key={measured} allowFontScaling={Platform.OS !== "ios"} onLayout={(event) => onMeasured(event.nativeEvent.layout.width)} style={{ fontFamily: fontFamilies.regular, fontSize: textRole.fontSize, lineHeight: textRole.lineHeight }}>{measured}</RNText>
              </View>
            ) : null}
            {/* iPhone leaves words already typed in the colour they were typed in: light and dark each have their own box. */}
            <TextInput key={`${scheme}-${shared}`} ref={input} defaultValue={text.current} autoFocus={writing.current && shows} onFocus={() => { writing.current = true; }} onBlur={() => { writing.current = false; }} onChangeText={onChangeText} multiline
              onContentSizeChange={(event) => onContentSize(event.nativeEvent.contentSize.height)}
              placeholder={replying ? "Steer the reply…" : "Message Perry"} placeholderTextColor={theme["--color-foreground-muted"]} cursorColor={theme["--color-focus"]} selectionColor={theme["--color-focus"]}
              accessibilityLabel={replying ? "Message, to steer the reply" : "Message"} editable={!disabled} allowFontScaling={Platform.OS !== "ios"}
              style={{
                fontFamily: fontFamilies.regular, fontSize: textRole.fontSize, lineHeight: textRole.lineHeight, color: theme["--color-foreground"], paddingHorizontal: 0, paddingTop: padding.top, paddingBottom: padding.bottom,
                // Beside the controls there is room for a second line: an iPhone's box that can't grow doesn't say the words need one.
                ...(wrapped
                  ? { marginLeft: 13, marginRight: 13, marginTop: WRAPPED_MARGIN, marginBottom: rowHeight, minHeight: 0, maxHeight: line * lines + padding.top + padding.bottom }
                  : { marginLeft: ROW + 4, marginRight: controlsWidth + 4, marginTop: 0, marginBottom: 0, minHeight: rowHeight, maxHeight: rowHeight + line }),
                ...(Platform.OS === "web" ? { outlineStyle: "none", resize: "none", fieldSizing: "content" } as object : {}),
              }} />
            {/* The same row whether the words are beside it or above it. */}
            <View pointerEvents="box-none" className="absolute inset-x-0 bottom-0 flex-row items-center justify-between" style={{ height: rowHeight }}>
              {inline || attachDisabled ? attachButton : (
                <Menu accessible accessibilityLabel="Add photos or files" accessibilityRole="button" actions={ATTACH_ACTIONS}
                  onPressAction={({ nativeEvent }) => { const pick = pickers[nativeEvent.event]; if (pick) void add(pick); }}>
                  {attachButton}
                </Menu>
              )}
              <View className="min-w-0 shrink flex-row items-center" onLayout={wrapped ? undefined : (event) => setControlsWidth(Math.ceil(event.nativeEvent.layout.width))}>
                {model ? (
                  <ComposerInlineControl label={model.name} iconOnly={!wrapped} emphasized maxWidth={Math.max(CONTROLS_WIDTH, Math.min(width - 2 * ROW - 8, large ? Infinity : 230))}
                    accessibilityLabel={`Chat settings: ${model.name}${model.level ? `, ${model.level} thinking` : ""}`}
                    renderIcon={(size) => <EngineIcon engine={model.engine} size={size} />}
                    suffix={model.level && !large ? <Text className="text-sm text-foreground-muted" numberOfLines={1}>{model.level}</Text> : undefined}
                    disabled={disabled} onPress={onModel} />
                ) : null}
                {replying && !something ? (
                  <ComposerActionButton accessibilityLabel={stopping ? "Stopping the reply" : "Stop the reply"} icon="stop.fill" disabled={stopping} onPress={onStop} />
                ) : (
                  <ComposerActionButton accessibilityLabel={replying ? "Send, to steer the reply" : "Send"} icon="arrow.up" disabled={!canSend} onPress={send} />
                )}
              </View>
            </View>
          </View>
        </ComposerSurface>
      </View>
    </View>
  );
});
