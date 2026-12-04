import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { usePerry } from "~/perry/provider";
import { Empty, Loading, Row, Screen } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** What is waiting, read only. Answering, to-dos and push are the Needs you stream's (M3). */
export default function NeedsYou() {
  const key = usePerry().session!.server.key;
  const approvals = useQuery(api.approvals.pending, { key });
  const questions = useQuery(api.questions.pendingCount, { key });
  return (
    <Screen>
      {approvals === undefined || questions === undefined ? <Loading label="Checking what needs you" />
        : approvals.length === 0 && questions === 0 ? <Empty title="Nothing needs you" message="Approvals and questions from Perry show up here." />
        : (
          <>
            {approvals.map((approval) => <Row key={approval.id} title={approval.title} detail="Waiting for your approval. Answer it in the dashboard." />)}
            {questions > 0 ? <Row title={questions === 1 ? "1 question" : `${questions} questions`} detail="Answer in the dashboard." /> : null}
          </>
        )}
    </Screen>
  );
}
