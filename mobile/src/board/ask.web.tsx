/** In a browser, the action sheet drawn in the page: React Native Web's Alert does nothing and it has no ActionSheetIOS. */
import { useState, type ReactNode } from "react";
import { Modal, Pressable, View } from "react-native";
import { AppText } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import type { Ask } from "./ask";

export type { Ask } from "./ask";

export function useAsk(): [(ask: Ask) => void, ReactNode] {
  const [asking, setAsking] = useState<Ask | null>(null);
  // What the sheet last said, kept while it fades out so its words don't blank first.
  const [shown, setShown] = useState<Ask | null>(null);
  if (asking && asking !== shown) setShown(asking);
  const said = asking ?? shown;
  const sheet = (
    <Modal transparent visible={asking !== null} animationType="fade" onRequestClose={() => setAsking(null)}>
      <Pressable accessibilityLabel="Cancel" className="flex-1 justify-end bg-backdrop p-3" onPress={() => setAsking(null)}>
        <Pressable testID="action-sheet" accessibilityRole="none" className="gap-3 rounded-[20px] bg-sheet-solid p-4" onPress={() => {}}>
          <View className="gap-1">
            <AppText className="font-t3-bold text-base text-foreground">{said?.title}</AppText>
            {said?.message ? <AppText className="text-sm text-foreground-muted">{said.message}</AppText> : null}
          </View>
          {said?.choice ? (
            <>
              <Button fullWidth tone={said.choice.destructive ? "danger" : "primary"} label={said.choice.label}
                onPress={() => { const chosen = asking; setAsking(null); chosen?.onChoose?.(); }} />
              <Button fullWidth label="Cancel" onPress={() => setAsking(null)} />
            </>
          ) : <Button fullWidth label="OK" onPress={() => setAsking(null)} />}
        </Pressable>
      </Pressable>
    </Modal>
  );
  return [setAsking, sheet];
}
