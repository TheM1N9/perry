/** The pieces the to-do list is made of, beside the shared ones in ~/ui. */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { radius, space, useColors } from "~/theme";
import { Text } from "~/ui";

/** A box for one thing to answer. `focused`: the one a notification or link opened. */
export function Card({ children, focused = false, label }: { children: ReactNode; focused?: boolean; label?: string }) {
  const colors = useColors();
  return (
    <View accessibilityLabel={label} style={[styles.card, { backgroundColor: colors.card, borderColor: focused ? colors.primary : colors.border, borderWidth: focused ? 2 : 1 }]}>
      {children}
    </View>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="heading">{title}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.xl, padding: space[3], gap: space[3] },
  section: { gap: space[3] },
});
