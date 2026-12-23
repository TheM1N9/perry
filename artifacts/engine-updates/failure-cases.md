# Engine updates from Settings: how they can fail

Written before the replay (`run.ts`). Each case is a check in `result.json`.

1. **Wrong prefix.** An engine npm installed outside npm's own prefix, as `perry setup` does into `~/.perry/npm` when npm's global folder needs sudo, is updated with `npm install -g` into npm's own prefix. That fails with EACCES, or installs a second copy while the one in use stays old (#772).
2. **Perry's own folder.** An engine Perry installed into `~/.perry/engines/<kind>` is not recognised as Perry's and gets another command.
3. **Admin-only folder.** A folder that needs admin rights is run anyway and fails, instead of offering the administrator step with the right command.
4. **Version not re-read.** The update succeeds, but the version Settings shows does not change, because the runner never re-reads it.
5. **Out of date not shown.** A newer release in the registry is not seen, so Settings never offers an update.
6. **Leftovers.** A layout leaks processes or files: the runner left running, the temp home not removed.
