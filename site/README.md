# Perry's landing site

The page at the project's Vercel domain: a Next.js 16 app of its own, with its own `pnpm-lock.yaml`. Vercel builds it from `site/` on every push; CI's `site` job typechecks and builds it.

```sh
pnpm install
pnpm dev        # http://localhost:3000
pnpm typecheck
pnpm build && pnpm start
```

## Pictures

`public/v7/` holds the page's pictures: painted backdrops and Perry the Platypus (stills, cut out on transparent squares), and `shot-*.png`, real dashboard screens taken from a throwaway Perry with made-up content by `bun artifacts/landing-shots/run.ts` (run from the repo root after `pnpm build`). Re-run it when those screens change.

## Analytics, speed and logs

The public site uses Vercel Web Analytics and Speed Insights through its `/_vercel/*` routes. These are separate from the local dashboard and do not read its data. Their scripts are loaded by `app/layout.tsx`.

The site enables PostHog in production builds unless you set `NEXT_PUBLIC_POSTHOG_ENABLED=false` at build time. It sends page views, interactions, click heatmaps, exceptions and performance data to `us.i.posthog.com`. The site creates visitor profiles and allows session recordings when the PostHog project enables them. It respects Do Not Track and masks inputs and personal-data properties. The root README describes the separate controls for dashboard diagnostics and installer counts.

**One manual step:** in the Vercel dashboard, open the project and turn on **Analytics** (Analytics tab → Enable) and **Speed Insights** (Speed Insights tab → Enable), then redeploy. Until then the scripts load but Vercel records nothing.

Where to look, in the project on vercel.com:

- **Analytics** tab: visitors, page views, referrers, countries, devices, and the custom events below. Filter by environment to leave out preview deployments.
- **Speed Insights** tab: real visitors' Core Web Vitals (LCP, INP, CLS, FCP, TTFB), by page and device.
- **Logs** tab: requests to the deployment and anything the server prints. Every page is prerendered when the site is built, so a failure there shows in the deployment's **Build Logs** (Deployments → the deployment), and the site's code prints nothing at runtime.

### Custom events

Sent with `track()` from `lib/analytics.ts`, which lists them with their properties. The Analytics tab groups by these names, so renaming one starts a new series. Vercel shows custom events on Pro and Enterprise plans.

| Event | Properties | Sent when |
| --- | --- | --- |
| `Download` | `os`: `mac`, `windows`, `linux` or `deb`; `from`: `nav`, `hero` or `close` | a link to a desktop installer |
| `GitHub click` | `link`: `repo` or `install_guide` | a GitHub, Install guide or Windows & Linux link |
| `Copy command` | `command`: `install`; `os`: `unix`; `copied`: whether the clipboard took it | the install line's Copy button |

### Outside Vercel

- `pnpm dev` loads Vercel's debug scripts, which print each page view and event to the browser console and send nothing.
- With `pnpm build && pnpm start`, the two Vercel scripts return 404 locally, so Vercel receives no analytics or speed data. PostHog still sends events directly from the browser in local production builds. Set `NEXT_PUBLIC_POSTHOG_ENABLED=false` before running `pnpm build` to disable it.

This was checked end to end by a replay, since removed; see git history.
