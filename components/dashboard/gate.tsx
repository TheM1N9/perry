"use client";

import { useState, type FormEvent } from "react";
import { errorText } from "@/lib/format";
import { DEVICE_REMOVED, startSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { PerryMark, SecretInput } from "./common";
import { trackDashboardEvent } from "@/lib/analytics";

/** The locked door: one field, given to the server, which keeps this browser signed in with a cookie scripts can't read. */
export function Gate({ onUnlock }: { onUnlock: () => void }) {
  const [value, setValue] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const key = value.trim();
    if (!key) return setError("Paste your dashboard key to continue.");
    setChecking(true);
    setError("");
    try {
      const result = await startSession(key);
      if (result === "ok") {
        setValue("");
        onUnlock();
        return;
      }
      trackDashboardEvent("Dashboard unlock failed");
      // A removed phone's or desktop app's own key is told so (DEVICE_REMOVED), never asked for the dashboard key.
      setError(result === "wrong" ? "That key doesn't match this Perry. Copy it again and try once more." : result === "removed" ? DEVICE_REMOVED : result.error);
    } catch (cause) {
      trackDashboardEvent("Dashboard unlock failed");
      setError(`Perry's server didn't answer: ${errorText(cause)}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-12">
      <div className="w-full max-w-[400px]">
        <div className="flex flex-col items-center text-center">
          <PerryMark className="size-16" />
          <h1 className="mt-5 text-2xl font-semibold tracking-[-0.02em]">Unlock Perry</h1>
          <p className="mt-1.5 text-md text-muted-foreground">Enter this installation&apos;s dashboard key. This browser stays signed in until you sign out.</p>
        </div>
        <form onSubmit={(event) => void submit(event)} noValidate className="mt-8">
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="dashboard-key">Dashboard key</FieldLabel>
            <SecretInput id="dashboard-key" name="dashboard-key" value={value} autoFocus placeholder="Paste your key"
              invalid={Boolean(error)} describedBy={error ? "dashboard-key-error" : undefined}
              onChange={(next) => { setValue(next); setError(""); }} />
            {error && <FieldError id="dashboard-key-error" role="alert">{error}</FieldError>}
          </Field>
          <Button type="submit" size="lg" className="mt-5 h-10 w-full" disabled={checking} aria-busy={checking || undefined}>
            {checking && <Spinner />}{checking ? "Checking…" : "Continue"}
          </Button>
        </form>
        <div className="mt-6 space-y-2 px-1">
          <FieldDescription>On Perry&apos;s computer, choose Open in browser from the Perry app&apos;s menu to open it already unlocked. On a phone or another computer, use the Perry app and pair it from Settings → Devices.</FieldDescription>
        </div>
      </div>
    </main>
  );
}
