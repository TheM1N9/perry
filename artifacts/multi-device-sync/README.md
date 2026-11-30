# Multi-device sync replay

Two real Perry servers from the production build, each with its own `PERRY_HOME`, port, dashboard key and runner,
paired and synced over HTTP as two computers are ("Desk" and "Laptop"). The runners drive the fake ACP agent as
Grok Build, so no model or provider is called; the connector preload blocks outside network; wake timers are off.
It never uses the owner's Perry home.

After a production build:

```powershell
pnpm build
bun artifacts/multi-device-sync/run.ts <outDir>
```

Use Bun: the harness starts the runner with the running executable. `PERRY_E2E_DIR` moves the temporary homes.
It takes about eight minutes, most of it the two real minutes before the laptop takes over as main.
CI runs this replay on Ubuntu and uploads its report with the other replays.

`<outDir>/checks.json` records every check against [failure-cases.md](failure-cases.md) with timings (a change from
the laptop reaching the desk, how long takeover took, which computer ran each turn of the moved chat), and the
servers' sync log lines. Pairing, joining with backup and credential handover, field-by-field convergence after
editing apart, takeover and handing main back, a server restart, another version's request, scheduled calls,
both pets, Perry moving a chat to the laptop, file mirroring and Library safety, deletion and removal are all
exercised.

The harness stops both servers and runners and deletes both homes on success or failure. Review the output,
then remove that run's directory; keep this replay and the failure inventory.
