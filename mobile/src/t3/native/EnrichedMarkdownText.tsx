// From T3 Code's apps/mobile/src/native/EnrichedMarkdownText.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: no file embeds, model references, skill links, link chips or composer context clipboard (Perry's
// replies have none of them); no Mermaid diagrams or HighlightedCodeBlock, so code blocks are the library's own,
// which colours the languages it knows, with darker light-theme colours that stay readable in a light user bubble;
// links open in the browser; a `streaming` prop for the reply being written; a picture from the web waits for a tap.
import { useGT } from "../lib/gt";
import { useMemo, type ReactElement } from "react";
import { Linking, StyleSheet, useWindowDimensions, View } from "react-native";
import {
  EnrichedMarkdownText,
  type AccessibilityLabels,
  type MarkdownCodeBlock,
  type MarkdownStyle,
  type TextSelectionMenuConfig,
} from "react-native-enriched-markdown";
import type { SelectableMarkdownTextProps } from "./SelectableMarkdownText.types";

import { openPicture, pictureBlock, pictureSource } from "~/chats/web-picture";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";

function enrichedStyle(
  style: SelectableMarkdownTextProps["textStyle"],
  dark: boolean,
  fontScale: number,
): MarkdownStyle {
  const monospace = style.monoFontFamily;
  // The system family bolds only by weight, and Android bolds fallback glyphs only at a bold weight (app.config.ts).
  const boldFontWeight = "bold";
  // Keep the radius modest: iOS clips square table-cell borders without stroking the corner arcs.
  const block = {
    marginTop: 4,
    marginBottom: 12,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: style.dividerColor,
  };
  const body = {
    color: style.color,
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    lineHeight: style.lineHeight,
    marginTop: 0,
    marginBottom: 8,
  };
  const heading = (level: number) => {
    const fontSize = style.headingFontSizes?.[level - 1] ?? style.fontSize * (1.6 - level * 0.1);
    return {
      ...body,
      color: style.strongColor,
      fontFamily: style.headingFontFamily,
      fontWeight: boldFontWeight,
      fontSize,
      lineHeight: fontSize * 1.35,
      marginTop: 8,
    };
  };
  return {
    paragraph: body,
    math: {
      fontSize: style.fontSize,
      color: style.color,
      backgroundColor: "transparent",
      padding: 8,
      marginTop: 4,
      marginBottom: 12,
    },
    inlineMath: { color: style.color },
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    h5: heading(5),
    h6: heading(6),
    strong: {
      color: style.strongColor,
      fontFamily: style.boldFontFamily,
      fontWeight: boldFontWeight,
    },
    link: { color: style.linkColor, underline: false },
    code: {
      fontFamily: monospace,
      color: style.inlineCodeColor,
      backgroundColor: "transparent",
      borderColor: "transparent",
      fontSize: style.fontSize * 0.9,
    },
    codeBlock: {
      ...body,
      color: style.codeColor,
      backgroundColor: style.codeBlockBackgroundColor,
      fontFamily: monospace,
      fontSize: style.fontSize * 0.9,
      ...block,
      padding: 12,
      syntaxColors: dark
        ? {
            keyword: "#ff7b72",
            string: "#a5d6ff",
            number: "#79c0ff",
            constant: "#79c0ff",
            comment: "#8b949e",
            function: "#d2a8ff",
            type: "#ffa657",
            property: "#79c0ff",
            tag: "#7ee787",
            attribute: "#79c0ff",
          }
        : {
            // Perry: GitHub's high-contrast light colours, at least 4.5:1 on a light user bubble's code block too.
            keyword: "#a0111f",
            string: "#032563",
            number: "#023b95",
            constant: "#023b95",
            comment: "#4b535d",
            function: "#622cbc",
            type: "#702c00",
            property: "#023b95",
            tag: "#024c1a",
            attribute: "#023b95",
          },
    },
    blockquote: {
      ...body,
      color: style.mutedColor,
      backgroundColor: "transparent",
      borderColor: style.quoteMarkerColor,
      borderWidth: 2,
      gapWidth: 12,
    },
    list: {
      ...body,
      bulletColor: style.mutedColor,
      markerColor: style.mutedColor,
      // The bullet is centred on the gap's edge and scales with the system text size; the gap must too.
      gapWidth: 12 * fontScale,
    },
    thematicBreak: { color: style.dividerColor, height: 1, marginTop: 8, marginBottom: 8 },
    table: {
      ...body,
      ...block,
      headerFontFamily: style.boldFontFamily,
      headerTextColor: style.strongColor,
      headerBackgroundColor: style.codeBlockBackgroundColor,
      rowEvenBackgroundColor: "transparent",
      rowOddBackgroundColor: "transparent",
      cellPaddingHorizontal: 10,
      cellPaddingVertical: 7,
    },
    taskList: {
      checkedColor: style.linkColor,
      checkedTextColor: style.color,
      borderColor: style.mutedColor,
      checkedStrikethrough: false,
    },
  };
}

/** Math fences, as web draws them; the library draws other code itself. Math stays native until the block is complete. */
function codeBlockElement(
  block: MarkdownCodeBlock,
  textStyle: SelectableMarkdownTextProps["textStyle"],
  markdownStyle: MarkdownStyle,
  mathRenderingEnabled: boolean,
  accessibilityLabels: AccessibilityLabels,
  selectionMenuConfig: TextSelectionMenuConfig,
): ReactElement | undefined {
  if (block.language === "math" && mathRenderingEnabled) {
    return block.isComplete ? (
      <EnrichedMarkdownText
        // A blank line would end the paragraph, and so the math, early.
        markdown={`$$\n${block.code.replace(/\n\s*\n/g, "\n").trim()}\n$$`}
        markdownStyle={markdownStyle}
        md4cFlags={{ latexMath: true }}
        resolveImageSource={pictureSource}
        containerStyle={{ flexShrink: 1, minWidth: 0 }}
        flavor="github"
        selectable
        selectionColor={textStyle.selectionColor}
        selectionHandleColor={textStyle.selectionHandleColor}
        accessibilityLabels={accessibilityLabels}
        selectionMenuConfig={selectionMenuConfig}
      />
    ) : undefined;
  }
  return undefined;
}

export function MobileEnrichedMarkdownText(props: SelectableMarkdownTextProps) {
  const gt = useGT();
  const { themeAppearance, mathRenderingEnabled } = useAppearancePreferences();
  // The library fills in {n}, {content} and {speech} itself when VoiceOver or TalkBack speaks.
  const accessibilityLabels = useMemo<AccessibilityLabels>(
    () => ({
      list: {
        bulletPoint: gt`Bullet point`,
        nestedBulletPoint: gt`Nested bullet point`,
        orderedItem: gt`List item ${{ n: "{n}" }}`,
        nestedOrderedItem: gt`Nested list item ${{ n: "{n}" }}`,
      },
      blockquote: { quote: gt`Blockquote`, nestedQuote: gt`Nested blockquote` },
      table: { row: gt`Row ${{ n: "{n}" }}: ${{ content: "{content}" }}` },
      math: { equation: gt`Math: ${{ speech: "{speech}" }}` },
      codeBlock: { wrap: gt`Wrap lines`, unwrap: gt`Disable line wrap` },
      rotor: {
        headings: gt`Headings`,
        links: gt`Links`,
        images: gt`Images`,
      },
    }),
    [gt],
  );
  // The library's built-in selection menu items default to English labels.
  const selectionMenuConfig = useMemo<TextSelectionMenuConfig>(
    () => ({
      copy: { label: gt`Copy` },
      copyAsMarkdown: { label: gt`Copy as Markdown` },
      copyImageUrl: {
        label: gt`Copy Image URL`,
        pluralLabels: { other: gt`Copy ${{ count: "{count}" }} Image URLs` },
      },
    }),
    [gt],
  );
  const { fontScale } = useWindowDimensions();
  const markdownStyle = useMemo(() => {
    const style = enrichedStyle(props.textStyle, themeAppearance === "dark", fontScale);
    return {
      ...style,
      paragraph: props.textAlign
        ? { ...style.paragraph, textAlign: props.textAlign }
        : style.paragraph,
    };
  }, [props.textStyle, props.textAlign, themeAppearance, fontScale]);
  const renderers = useMemo(
    () => ({
      image: pictureBlock,
      code: (block: MarkdownCodeBlock) =>
        codeBlockElement(
          block,
          props.textStyle,
          markdownStyle,
          mathRenderingEnabled,
          accessibilityLabels,
          selectionMenuConfig,
        ),
    }),
    [props.textStyle, markdownStyle, mathRenderingEnabled, accessibilityLabels, selectionMenuConfig],
  );
  const onLinkPress =
    props.onLinkPress ?? ((url: string) => void Linking.openURL(url).catch(() => undefined));

  return (
    <View
      style={{
        flexShrink: 1,
        minWidth: 0,
        marginTop: props.marginTop,
        marginBottom: props.marginBottom,
      }}
    >
      <EnrichedMarkdownText
        markdown={props.markdown}
        markdownStyle={markdownStyle}
        writingDirection={props.writingDirection}
        renderers={renderers}
        containerStyle={{ flexShrink: 1, minWidth: 0 }}
        flavor="github"
        selectable
        selectionMenuConfig={selectionMenuConfig}
        selectionColor={props.textStyle.selectionColor}
        selectionHandleColor={props.textStyle.selectionHandleColor}
        md4cFlags={{
          latexMath: mathRenderingEnabled,
          hardSoftBreaks: props.preserveSoftBreaks ?? false,
          admonitions: true,
          preserveWindowsPaths: true,
        }}
        enableCodeBlockWrapToggle
        spoilerOverlay="solid"
        streaming={props.streaming ?? false}
        onLinkPress={({ url }) => onLinkPress(url)}
        resolveImageSource={pictureSource}
        onImagePress={openPicture}
        accessibilityLabels={accessibilityLabels}
      />
    </View>
  );
}
