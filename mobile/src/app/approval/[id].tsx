/** perry://approval/&lt;id&gt; (E52): Needs you, opened on that approval. */
import { Redirect, useLocalSearchParams } from "expo-router";

export default function ApprovalLink() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // Without a pairing, Needs you is guarded and the pairing screen shows instead (app/_layout.tsx).
  return <Redirect href={{ pathname: "/needs-you", params: { approval: id } }} />;
}
