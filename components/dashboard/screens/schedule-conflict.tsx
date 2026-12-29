import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** Neither choice saves the form or discards edits to another field. */
export function ScheduleConflict({ label, original, saved, draft, choose, display }: {
  label: string; original: string; saved: string; draft: string; choose: (mine: boolean) => void; display?: string;
}) {
  if (saved === original || draft === original || draft === saved) return null;
  return <Alert variant="quiet">
    <AlertTitle>{label} changed elsewhere</AlertTitle>
    <AlertDescription className="max-h-28 overflow-auto whitespace-pre-wrap wrap-anywhere">{display ?? saved}</AlertDescription>
    <div className="mt-2 flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" onClick={() => choose(false)}>Use saved</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => choose(true)}>Keep mine</Button>
    </div>
  </Alert>;
}
