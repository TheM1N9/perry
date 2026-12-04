/**
 * Perry's stand-in for a T3 Code module the ported kit (src/t3) reads. Adapted from T3 Code,
 * Copyright (c) 2026 T3 Tools Inc. See licenses/t3code-LICENSE.
 */
import type { ReactNode } from "react";

// T3 translates its strings with gt-react-native; Perry's app is in English, so the words are given back as written.

/** `gt\`Dismiss message\``: the text, with any ${values} put in. */
export function useGT() {
  return (strings: TemplateStringsArray | string, ...values: unknown[]): string =>
    typeof strings === "string" ? strings : String.raw({ raw: strings }, ...values);
}

/** `<T>words</T>`: the words. */
export function T({ children }: { readonly children?: ReactNode }) {
  return children;
}
