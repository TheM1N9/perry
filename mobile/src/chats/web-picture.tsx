import { useState } from "react";
import { Linking, Pressable, View } from "react-native";
import type { MarkdownImageBlock, MarkdownImageOccurrence, MarkdownImageSource } from "react-native-enriched-markdown";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { Picture } from "~/ui/picture";

/**
 * Pictures from the web in words Perry or someone else wrote, as on the dashboard (components/dashboard/chat/web-picture.tsx):
 * asking a site for one tells it whatever the address says, so nothing is asked until the owner does.
 */

/** A small picture frame, in a grey that shows on light and dark. */
const FRAME = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAQAAAAm93DmAAABBklEQVR42u3W3RGDIAwAYDZgBEbISIzgCmzCCI7gCBnFESwtFJCfQpDe+eDlqdp8KgECU2xusAecDC4K1UEMNFlFkA9gAeU5OM5ZMgEXd2NVgjRmwmTYzOUMouNGCrHG7/i9aJ8ihkDhsgtg/Dcw0Us2QXBDgJ1oE8S8eldAOE0IuCH4+5OliYlF0Z/rmgqWpw133Du2sHp7QZZxWNsQRsDAab/u0a8sMhg46Qpjf+1uWIggJJwl94gkgeBSj2S6gCclBYzT6o/qBuH0YaWNCymgbHDpZGqAaSXr5NYDSj/XLm0OIuP4aAuIm5QmcZUmFdqoJr5dpY1Ob/R/OIpMPyw9J9jbgC/Ec+ewXWU/UgAAAABJRU5ErkJggg==";
const inThePage = (url: string) => /^data:/i.test(url);

/** What the markdown view may load by itself: for a picture from the web, only the frame that stands for it. */
export const pictureSource = ({ url }: MarkdownImageOccurrence): MarkdownImageSource | undefined => inThePage(url) ? undefined : { uri: FRAME };

/** A picture among words, where there is no room for a button: a tap opens its address. */
export const openPicture = ({ url }: { url: string }) => { if (/^https?:/i.test(url)) void Linking.openURL(url).catch(() => undefined); };

/** A picture in a paragraph of its own; one that isn't on the web is left to the markdown view. */
export const pictureBlock = (block: MarkdownImageBlock) => {
  const site = block.url.match(/^https?:\/\/(?:[^/\\?#]*@)?([^/\\?#:]+)/i)?.[1]?.replace(/^www\./i, "");
  return site ? <WebPicture key={block.id} url={block.url} alt={block.altText} site={site} /> : undefined;
};

function WebPicture({ url, alt, site }: { url: string; alt: string; site: string }) {
  const [state, setState] = useState<"waiting" | "shown" | "failed">("waiting");
  const [ratio, setRatio] = useState(1.5);
  const name = `${alt || "Picture"} from ${site}`;
  if (state === "shown") {
    return (
      <Picture testID="web-picture" accessibilityLabel={name} accessibilityIgnoresInvertColors contentFit="contain" recyclingKey={url} className="mb-2 w-full rounded-[14px] bg-subtle"
        style={{ aspectRatio: ratio, maxHeight: 384 }} source={{ uri: url }}
        onLoad={({ source }) => { if (source.width > 0 && source.height > 0) setRatio(source.width / source.height); }}
        onError={() => setState("failed")} />
    );
  }
  const action = state === "failed" ? "Open" : "Show";
  return (
    <View className="mb-2 flex-row">
      <Pressable testID="web-picture-ask" accessibilityRole="button" accessibilityLabel={`${state === "failed" ? "Didn’t load. " : ""}${action}: ${name}`}
        className="min-h-11 shrink flex-row items-center gap-2 rounded-[14px] bg-subtle px-3 py-2 active:opacity-70"
        onPress={() => { if (state === "failed") openPicture({ url }); else setState("shown"); }}>
        <SymbolView name="photo" size={16} tintColorClassName="accent-icon" type="monochrome" />
        <Text className="shrink text-sm text-foreground-muted">{name}</Text>
        <Text className="font-t3-medium text-sm text-foreground">{state === "failed" ? "Didn’t load. Open" : action}</Text>
      </Pressable>
    </View>
  );
}
