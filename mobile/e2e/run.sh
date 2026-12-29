#!/usr/bin/env bash
# The same flow on both fresh, disposable GitHub-hosted devices.
set -euo pipefail
out="$RUNNER_TEMP/mobile-results"
mkdir -p "$out"
if ! maestro test --device "$1" --format junit --output "$out/report.xml" \
  --test-output-dir "$out" --debug-output "$out" --flatten-debug-output mobile/e2e/first-run.yaml; then
  if [[ -f "$out/report.xml" ]]; then head -c 2000 "$out/report.xml"; fi
  if [[ -f "$out/maestro.log" ]]; then
    grep -E 'Orchestra|Executing|Command.*(started|completed|failed)' "$out/maestro.log" | tail -24 | cut -c1-200 || true
  fi
  exit 1
fi
