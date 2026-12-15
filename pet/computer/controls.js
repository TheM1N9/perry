// Shared by the pet and backend. Only canonical verbs and hit boxes leave
// this pass. Field values and unrelated labels stay out of countdown state.
const controls = /^(send|post|reply|submit|pay|buy|confirm|delete|empty trash|move to trash)\b/i;

export function safetyControls(tree) {
  if (!tree?.nodes) return;
  const nodes = [];
  for (const node of tree.nodes) {
    const names = [node?.name, node?.title, node?.label].filter(name => typeof name === "string");
    if (node?.focused && names.some(name => /\b(message|reply|compose|chat)\b/i.test(name))) {
      nodes.push({ name: "message", focused: true });
    }
    const verb = names.map(name => controls.exec(name.trim())?.[1]).find(Boolean);
    if (!verb || !node.bounds) continue;
    const { x, y, width, height } = node.bounds;
    if ([x, y, width, height].every(Number.isFinite) && width > 0 && height > 0) {
      nodes.push({ name: verb.toLowerCase(), bounds: { x, y, width, height } });
    }
  }
  return { app: tree.app, appName: tree.appName, nodes };
}

// A focus change or new control can make a previously approved sequence
// sensitive mid-flight. Stop before posting the event and ask for a fresh read.
export function newlySensitive(step, controls) {
  return controls?.nodes.some(({ focused, bounds }) => {
    if (step.action === "click" && bounds) {
      return step.x >= bounds.x && step.x < bounds.x + bounds.width && step.y >= bounds.y && step.y < bounds.y + bounds.height;
    }
    return focused && ((step.action === "key" && /^(?:(?:cmd|ctrl)\+)*enter$/i.test(step.key)) ||
      (step.action === "type" && /[\r\n]/.test(step.text)));
  });
}
