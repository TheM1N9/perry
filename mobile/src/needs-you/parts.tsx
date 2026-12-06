/** The pieces Needs you is made of, beside the shared ones in ~/ui. */
import { router } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { radius, space, TARGET, useColors } from "~/theme";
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

/** The chat something waits in, where it can be answered above the messages. */
export function OpenChat({ id }: { id: string }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="link" hitSlop={8} onPress={() => router.push({ pathname: "/chat/[id]", params: { id } })} style={styles.link}>
      <Text style={{ color: colors.primary }}>Open the chat</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.xl, padding: space[3], gap: space[3] },
  section: { gap: space[3] },
  link: { minHeight: TARGET, justifyContent: "center", alignSelf: "flex-start" },
});
