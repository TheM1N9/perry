/**
 * Perry's stand-in for a T3 Code module the ported kit (src/t3) reads. Adapted from T3 Code,
 * Copyright (c) 2026 T3 Tools Inc. See licenses/t3code-LICENSE.
 */
// T3 splits its window into columns on an iPad or a wide Android screen; Perry's phone app is one column.

const layout = { usesSplitView: false } as const;

export function useAdaptiveWorkspaceLayout() {
  return { layout };
}
