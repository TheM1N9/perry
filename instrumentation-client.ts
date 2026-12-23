import { analyticsPath, dashboardAnalyticsAllowed, scrubDashboardMetadata, startDashboardAnalytics, trackDashboardEvent } from "./lib/analytics";
import { warmNavigation } from "./components/dashboard/warm";

// Runs before Next requests the route, including keyboard, history and programmatic navigation.
export function onRouterTransitionStart(href: string) {
  warmNavigation(href);
}

// This is a public ingestion key, not a personal API key. Overrides are baked in at build time.
const key = process.env.NEXT_PUBLIC_POSTHOG_KEY ?? "phc_qeCkb5s5b6x4T5adoyZWdCKsmwK27dKq3RginMwWAwqn";
const enabled = dashboardAnalyticsAllowed();

if (enabled && key) {
  // Downloaded only when diagnostics are on; events from the first moments wait for it (lib/analytics.ts).
  startDashboardAnalytics(import("posthog-js").then(({ default: posthog }) => {
    posthog.init(key, {
      api_host: "https://us.i.posthog.com",
      ui_host: "https://us.posthog.com",
      defaults: "2026-01-30",
      capture_pageview: "history_change",
      capture_pageleave: true,
      person_profiles: "identified_only",
      respect_dnt: true,
      // Only after an earlier opt-out: opting in again on every load sent an event each time.
      loaded: instance => { if (dashboardAnalyticsAllowed() && instance.has_opted_out_capturing()) instance.opt_in_capturing(); },
      autocapture: { dom_event_allowlist: ["click"], capture_copied_text: false },
      mask_all_text: true,
      mask_all_element_attributes: true,
      disable_capture_url_hashes: true,
      save_campaign_params: false,
      save_referrer: false,
      // A personal assistant's DOM, console and network contain private content.
      disable_session_recording: true,
      enable_recording_console_log: false,
      capture_performance: { web_vitals: true, web_vitals_attribution: false, network_timing: false },
      capture_exceptions: false,
      disable_surveys: true,
      property_denylist: ["$title", "$initial_current_url", "$referrer", "$initial_referrer"],
      before_send: (event) => {
        if (!event || !dashboardAnalyticsAllowed()) return null;
        scrubDashboardMetadata(event.properties);
        if (event.$set) scrubDashboardMetadata(event.$set);
        if (event.$set_once) scrubDashboardMetadata(event.$set_once);
        const path = analyticsPath(window.location.pathname);
        event.properties.$current_url = `https://perry.local${path}`;
        event.properties.$host = "perry.local";
        event.properties.$pathname = path;
        event.properties.app = "dashboard";
        event.properties.environment = process.env.NODE_ENV;
        return event;
      },
    });
    return posthog;
  }));
  // Keep error frequency and category without private exception messages/stacks.
  const onError = () => trackDashboardEvent("Dashboard error", { kind: "uncaught_error" });
  const onRejection = () => trackDashboardEvent("Dashboard error", { kind: "unhandled_rejection" });
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  window.addEventListener("pagehide", () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  }, { once: true });
}
