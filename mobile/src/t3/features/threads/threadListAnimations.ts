// From T3 Code's apps/mobile/src/features/threads/threadListAnimations.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
import { LinearTransition, ReduceMotion } from "react-native-reanimated";

export const THREAD_LIST_ROW_LAYOUT = LinearTransition.duration(180).reduceMotion(
  ReduceMotion.System,
);
