/**
 * Perry's stand-in for a T3 Code module the ported kit (src/t3) reads. Adapted from T3 Code,
 * Copyright (c) 2026 T3 Tools Inc. See licenses/t3code-LICENSE.
 */
import type { ReactNode } from "react";

// T3 translates its strings with gt-react-native; Perry's app is in English, so the words are given back as written.

/** One ${value}: gt-react-native names a variable as `${{ label: value }}`, so an object with one key gives its value. */
function shown(value: unknown): string {
  if (value && typeof value === "object") {
    const entries = Object.values(value);
    if (entries.length === 1) return String(entries[0]);
  }
  return String(value);
}

/** `gt\`Dismiss message\``: the text, with any ${values} put in. One function, so memos keyed on it hold. */
function gt(strings: TemplateStringsArray | string, ...values: unknown[]): string {
  return typeof strings === "string" ? strings : strings.reduce((text, part, i) => text + part + (i < values.length ? shown(values[i]) : ""), "");
}
export function useGT() {
  return gt;
}

/** `<T>words</T>`: the words. */
export function T({ children }: { readonly children?: ReactNode }) {
  return children;
}
