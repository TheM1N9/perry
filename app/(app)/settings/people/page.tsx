import { People } from "@/components/dashboard/screens/people";

export const metadata = { title: "People · Settings" };

/** Settings → People, the list; each person opens at /settings/people/<id>. */
export default function PeoplePage() {
  return <People />;
}
