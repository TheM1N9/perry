import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ConnectedReturn } from "@/components/connected-return";
import { CONNECTORS_PATH, connectorsPath, desktopLink, readReturn } from "@/lib/connect-return";

export const metadata: Metadata = { title: "Connected", robots: { index: false, follow: false } };

/**
 * Where a connector's sign-in ends when it was started from the desktop app (lib/connect-return.ts): in the system
 * browser, which has no Perry session, so this page asks for none. It hands the result to the app with a perry://
 * link. Anywhere else it goes on to the Connectors screen, as a sign-in in a browser always did.
 */
export default async function ConnectedPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const back = readReturn(await searchParams);
  if (!back) redirect(CONNECTORS_PATH);
  if (!back.desktop) redirect(connectorsPath(back));
  return <ConnectedReturn slug={back.slug} failed={back.status === "failed"} link={desktopLink(back)} again={connectorsPath(back)} />;
}
