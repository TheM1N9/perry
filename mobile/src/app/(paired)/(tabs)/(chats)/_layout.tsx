import { TabStack } from "~/ui/tab-stack";
import { GLASS_HEADER_OPTIONS } from "~/t3/native/glass-header-options";

/** The Chats tab's stack under T3's glass header; the home screen puts Perry's name, search and Settings in it. */
export default function Layout() {
  return <TabStack title="Chats" options={GLASS_HEADER_OPTIONS} />;
}
