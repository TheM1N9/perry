// From T3 Code's apps/mobile/src/features/threads/ComposerErrorNotice.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
import { useGT } from "../../lib/gt";
import { View } from "react-native";
import { Notice } from "../../components/ui/Notice";

export function ComposerErrorNotice(props: {
  readonly message: string;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  return (
    <View className="px-4 pb-3">
      <Notice
        message={props.message}
        icon="exclamationmark.circle"
        iconTone="danger"
        floating
        onDismiss={props.onDismiss}
        dismissLabel={gt`Dismiss error`}
      />
    </View>
  );
}
