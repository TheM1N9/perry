import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PairError, usePerry } from "~/perry/provider";
import { serverUrl, unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { space } from "~/theme";
import { Button, Field, Notice, Screen, Text } from "~/ui";

const HEADINGS = { offline: "Can't connect", restarting: "Perry is restarting", unauthorized: "Not allowed", outdated: "Update needed" };

/**
 * Connect by address and key. M1 adds scanning the pairing QR code and typing
 * the one-time code, which give this phone a key of its own.
 */
export default function Pair() {
  const { pair, notice } = usePerry();
  const insets = useSafeAreaInsets();
  const [address, setAddress] = useState(notice?.url ?? "");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<PairError | null>(null);
  const url = serverUrl(address);

  const connect = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await pair(address, key.trim());
    } catch (error) {
      setProblem(error instanceof PairError ? error : new PairError(error instanceof Error ? error.message : String(error), "offline"));
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <Screen banner={false}>
        <View style={{ gap: space[2] }}>
          <Text variant="title">Connect to Perry</Text>
          <Text variant="muted">This app talks to the Perry running on your computer.</Text>
        </View>
        {notice ? <Notice message={notice.message} /> : null}
        <View style={{ gap: space[4] }}>
          <Field label="Perry's address" value={address} onChangeText={setAddress} placeholder="https://my-computer.tailnet.ts.net" keyboardType="url" textContentType="URL" returnKeyType="next" />
          <Field label="Device key" value={key} onChangeText={setKey} secureTextEntry returnKeyType="go" onSubmitEditing={() => void connect()} />
        </View>
        {url && unencrypted(url) ? <Notice message={UNENCRYPTED_WARNING} /> : null}
        {problem ? <Notice message={`${HEADINGS[problem.status]}. ${problem.message}`} /> : null}
        <Button label={busy ? "Connecting…" : "Connect"} busy={busy} disabled={!url || !key.trim()} onPress={() => void connect()} />
      </Screen>
    </View>
  );
}
