// From T3 Code's apps/mobile/src/components/ui/SearchField.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the outline takes the control border, which shows in the dark too, and the typed text has no line
// height, which put it below the icons' middle on an iPhone.
import { useState, type RefObject } from "react";
import { Pressable, TextInput, type TextInputInstance, View } from "react-native";

import { SymbolView } from "./AppSymbol";
import { useAndroidControlSizing } from "./useAndroidControlSizing";

export interface SearchFieldProps {
  readonly autoFocus?: boolean;
  readonly inputRef: RefObject<TextInputInstance | null>;
  readonly accessibilityLabel: string;
  readonly clearAccessibilityLabel: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
}

export function SearchField({
  inputRef,
  autoFocus = true,
  accessibilityLabel,
  clearAccessibilityLabel,
  placeholder,
  value,
  onChangeText,
}: SearchFieldProps) {
  const { scale, mediumIconSize } = useAndroidControlSizing();
  // The owner's query can reach this field several commits after a keystroke. Show the native
  // text locally and skip `value`s this field sent itself, so a late one cannot rewrite the field.
  const [field, setField] = useState({ text: value, value, sent: [] as string[] });
  if (field.value !== value) {
    const echo = field.sent.indexOf(value);
    setField(
      echo === -1
        ? { text: value, value, sent: [] }
        : { text: field.text, value, sent: field.sent.slice(echo + 1) },
    );
  }
  const changeText = (text: string) => {
    setField((current) => ({ ...current, text, sent: [...current.sent, text] }));
    onChangeText(text);
  };
  return (
    <View
      className="min-w-0 flex-1 flex-row items-center rounded-full border border-control-border bg-input"
      style={{
        minHeight: Math.max(48, 42 * scale),
        gap: 7 * scale,
        paddingHorizontal: 10.5 * scale,
      }}
    >
      <SymbolView
        name="magnifyingglass"
        size={mediumIconSize}
        tintColorClassName="accent-foreground-muted"
      />
      <TextInput
        ref={inputRef}
        accessibilityLabel={accessibilityLabel}
        autoFocus={autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        placeholder={placeholder}
        placeholderTextColorClassName="accent-placeholder"
        selectionColorClassName="accent-focus/32"
        cursorColorClassName="accent-focus"
        selectionHandleColorClassName="accent-focus"
        className="min-w-0 flex-1 font-sans text-foreground"
        style={{ minHeight: Math.max(48, 42 * scale), paddingVertical: 7 * scale, fontSize: 16 }}
        value={field.text}
        onChangeText={changeText}
      />
      {field.text.length > 0 ? (
        <Pressable
          accessibilityLabel={clearAccessibilityLabel}
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => {
            changeText("");
            inputRef.current?.focus();
          }}
        >
          <SymbolView
            name="xmark.circle.fill"
            size={mediumIconSize}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      ) : null}
    </View>
  );
}
