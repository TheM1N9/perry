// From T3 Code's apps/mobile/src/components/ComposerAttachmentStrip.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: its own attachments (a photo, a file or a voice note picked on the phone, uploaded when the message
// is sent: no upload badges, previews, videos or pasted images), a symbol for a file in place of T3's file-type
// icons, and Remove says what it removes.
import { ScrollView, View, Pressable } from "react-native";

import { Picture } from "~/ui/picture";
import { SymbolView } from "./ui/AppSymbol";
import { AppText as Text } from "./ui/AppText";
import { useGT } from "../lib/gt";

export interface ComposerAttachment {
  readonly id: string;
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string;
  readonly voice?: boolean;
}

export interface ComposerAttachmentStripProps {
  readonly attachments: ReadonlyArray<ComposerAttachment>;
  readonly onRemove: (id: string) => void;
  readonly imageSize?: number;
  readonly imageBorderRadius?: number;
}

function ComposerAttachmentThumbnail(props: {
  readonly attachment: ComposerAttachment;
  readonly size: number;
  readonly borderRadius: number;
}) {
  const gt = useGT();
  const { attachment } = props;
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  if (attachment.mimeType.startsWith("image/")) {
    return (
      <Picture
        accessibilityLabel={attachment.name}
        accessibilityIgnoresInvertColors
        source={{ uri: attachment.uri }}
        style={style}
        className="bg-subtle"
        contentFit="cover"
      />
    );
  }
  return (
    <View className="items-center justify-center gap-1 bg-subtle px-2" style={style}>
      <SymbolView
        name={attachment.voice ? "mic" : "doc"}
        size={22}
        tintColorClassName="accent-icon"
        type="monochrome"
      />
      <Text className="w-full text-center text-2xs text-foreground" numberOfLines={1}>
        {attachment.voice ? gt`Voice note` : attachment.name}
      </Text>
    </View>
  );
}

export function ComposerAttachmentStrip(props: ComposerAttachmentStripProps) {
  const gt = useGT();
  const size = props.imageSize ?? 72;
  const radius = props.imageBorderRadius ?? 16;

  if (props.attachments.length === 0) {
    return null;
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      className="grow-0"
    >
      <View className="flex-row gap-2.5">
        {props.attachments.map((attachment) => (
          <View key={attachment.id} className="relative">
            <ComposerAttachmentThumbnail attachment={attachment} size={size} borderRadius={radius} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                attachment.voice ? gt`Remove the voice note` : gt`Remove ${{ name: attachment.name }}`
              }
              className="absolute h-[22px] w-[22px] items-center justify-center rounded-[11px] bg-black/55"
              style={{ top: 4, right: 4 }}
              hitSlop={6}
              onPress={() => props.onRemove(attachment.id)}
            >
              <SymbolView
                name="xmark"
                size={9}
                tintColor="#ffffff"
                type="monochrome"
                weight="bold"
              />
            </Pressable>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}
