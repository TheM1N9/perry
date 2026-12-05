// From T3 Code's apps/mobile/src/features/home/ThreadUndoNotice.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: it shows the notice it is given (Perry's settle state, src/chats/settle.tsx) in place of T3's
// app-wide undo store, with Perry's words; a chat brought back and a refusal show here too, a refusal with a dismiss
// button; there is no machine load pill in the slot, so it reports no clearance; and it sits above the Android New
// chat button, without T3's workspace, fold and keyboard placements.
import { use } from "react";
import { Platform, View } from "react-native";
import { useGT } from "../../lib/gt";
import { Toast } from "../../components/ui/Toast";
import { FabTopContext } from "./FabScrollContext";

/** What the slot says: a chat just settled (with Undo), just brought back, already settled, or what went wrong. */
export type ThreadUndoNoticeValue = {
  readonly id: string;
  readonly title: string;
  readonly settled: boolean;
  readonly error?: string;
  readonly note?: string;
};

export function ThreadUndoNotice(props: {
  readonly notice: ThreadUndoNoticeValue | null;
  /** Offered while the notice says a chat was just settled. */
  readonly onUndo?: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const fabTop = use(FabTopContext);
  const { notice, onUndo, onDismiss } = props;
  if (notice === null) return null;
  const horizontalInsets = Platform.OS === "ios" ? { left: 20, right: 20 } : { left: 12, right: 12 };
  const bottom = Math.max(0, fabTop ?? 0) + 12;
  const undo = notice.settled && !notice.error && !notice.note ? onUndo : undefined;
  const message =
    notice.error ??
    notice.note ??
    (notice.settled ? gt`Settled “${{ title: notice.title }}”` : gt`“${{ title: notice.title }}” is back in your chats`);
  return (
    <View
      // A new notice is a new toast, so a swipe on the old one can't dismiss it.
      key={`${notice.id}:${message}`}
      testID="undo-bar"
      collapsable={false}
      className="absolute z-[100]"
      style={{ bottom, ...horizontalInsets }}
      pointerEvents="box-none"
    >
      {notice.error ? (
        <Toast message={message} tone="danger" dismissMode="button" onDismiss={onDismiss} />
      ) : (
        <Toast
          message={message}
          action={undo ? { label: gt`Undo`, onPress: undo } : undefined}
          dismissMode="swipe"
          onDismiss={onDismiss}
        />
      )}
    </View>
  );
}
