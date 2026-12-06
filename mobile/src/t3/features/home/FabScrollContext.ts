// From T3 Code's apps/mobile/src/features/home/FabScrollContext.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
import { createContext, useContext } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

export const FabScrollContext = createContext<
  ((event: NativeSyntheticEvent<NativeScrollEvent>) => void) | undefined
>(undefined);

export function useFabScroll() {
  return useContext(FabScrollContext);
}

/** The New thread FAB's top edge, so the undo toast can sit above it instead of covering it. */
export const FabTopContext = createContext<number | undefined>(undefined);
