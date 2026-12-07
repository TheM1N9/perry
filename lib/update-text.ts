/** Why Perry can't be updated, or couldn't look (convex/lib/checkout.ts), as its owner needs it: the dashboard and the phone app say the same. */
export function updateProblem(problem: string): string {
  if (/changes.*committed|commit or stash/i.test(problem)) return "Save your local changes before updating Perry.";
  if (/commits of its own|following a branch|git checkout|git isn't working|doesn't say which version/i.test(problem)) return "This copy of Perry needs a manual update.";
  return "Perry couldn’t reach the update service. Try again.";
}
