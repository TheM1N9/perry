/**
 * Android's counterpart of plugins/app-intents: the launcher's long-press shortcuts (Ask Perry, Add a to-do, Start notes), and the
 * capabilities that let Google Assistant and Gemini (App Actions) fulfil them by voice. Each is a link of the app's own, the same
 * perry://intent/… routes the iPhone's intents open (src/intents, src/app/(paired)/intent): Ask and Start notes open the app on the
 * screen; Add a to-do and Today's list are answered by a dialog (modules/perry-intents, QuickActivity) without opening it.
 * The recent chats and Today's list are dynamic shortcuts, published by the app (src/intents/shortcuts.ts).
 *
 * Written at prebuild: res/xml/shortcuts.xml, its strings and icons, and the meta-data on the main activity. Nothing is committed under android/.
 */
import { withAndroidManifest, withDangerousMod, type ConfigPlugin } from "expo/config-plugins";
import fs from "node:fs";
import path from "node:path";

const ICONS: Record<string, string> = {
  // Material "chat bubble", "check circle", "mic" and "list".
  ask: "M20,2H4C2.9,2 2,2.9 2,4v18l4,-4h14c1.1,0 2,-0.9 2,-2V4C22,2.9 21.1,2 20,2z",
  todo: "M12,2C6.48,2 2,6.48 2,12s4.48,10 10,10 10,-4.48 10,-10S17.52,2 12,2zM10,17l-5,-5 1.41,-1.41L10,14.17l7.59,-7.59L19,8l-9,9z",
  notes: "M12,14c1.66,0 3,-1.34 3,-3V5c0,-1.66 -1.34,-3 -3,-3S9,3.34 9,5v6c0,1.66 1.34,3 3,3zM17.3,11c0,3 -2.54,5.1 -5.3,5.1S6.7,14 6.7,11H5c0,3.41 2.72,6.23 6,6.72V21h2v-3.28c3.28,-0.48 6,-3.3 6,-6.72h-1.7z",
  today: "M3,13h2v-2H3v2zM3,17h2v-2H3v2zM3,9h2V7H3v2zM7,13h14v-2H7v2zM7,17h14v-2H7v2zM7,7v2h14V7H7z",
};

const strings = () => `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <string name="perry_shortcut_ask_short">Ask Perry</string>
  <string name="perry_shortcut_ask_long">Ask Perry a question</string>
  <string name="perry_shortcut_todo_short">Add a to-do</string>
  <string name="perry_shortcut_todo_long">Add a to-do to Perry\\'s list</string>
  <string name="perry_shortcut_notes_short">Start notes</string>
  <string name="perry_shortcut_notes_long">Start taking meeting notes</string>
  <!-- What Assistant matches "open … in Perry" against. -->
  <string-array name="perry_notes_synonyms">
    <item>start notes</item>
    <item>take notes</item>
    <item>start taking notes</item>
    <item>record a meeting</item>
  </string-array>
</resources>
`;

const shortcuts = (pkg: string) => `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
  <!-- Voice: "Ask Perry …" and "Add … to my to-dos in Perry" with the words as the parameter; the link is the same one the shortcut opens. -->
  <capability android:name="actions.intent.GET_THING">
    <intent android:action="android.intent.action.VIEW" android:targetPackage="${pkg}" android:targetClass="${pkg}.MainActivity">
      <url-template android:value="perry://intent/ask{?text}" />
      <parameter android:name="thing.name" android:key="text" />
    </intent>
  </capability>
  <capability android:name="actions.intent.CREATE_THING">
    <intent android:action="android.intent.action.VIEW" android:targetPackage="${pkg}" android:targetClass="app.perry.intents.QuickActivity">
      <url-template android:value="perry://intent/todo{?title}" />
      <parameter android:name="thing.name" android:key="title" />
    </intent>
  </capability>
  <capability android:name="actions.intent.OPEN_APP_FEATURE">
    <intent android:action="android.intent.action.VIEW" android:targetPackage="${pkg}" android:targetClass="${pkg}.MainActivity">
      <url-template android:value="perry://intent/notes?do=start{&amp;feature}" />
      <parameter android:name="feature" android:key="feature" />
    </intent>
  </capability>

  <shortcut android:shortcutId="ask" android:enabled="true" android:icon="@drawable/perry_shortcut_ask" android:shortcutShortLabel="@string/perry_shortcut_ask_short" android:shortcutLongLabel="@string/perry_shortcut_ask_long">
    <intent android:action="android.intent.action.VIEW" android:data="perry://intent/ask" android:targetPackage="${pkg}" android:targetClass="${pkg}.MainActivity" />
  </shortcut>
  <shortcut android:shortcutId="todo" android:enabled="true" android:icon="@drawable/perry_shortcut_todo" android:shortcutShortLabel="@string/perry_shortcut_todo_short" android:shortcutLongLabel="@string/perry_shortcut_todo_long">
    <intent android:action="android.intent.action.VIEW" android:data="perry://intent/todo" android:targetPackage="${pkg}" android:targetClass="app.perry.intents.QuickActivity" />
  </shortcut>
  <shortcut android:shortcutId="notes" android:enabled="true" android:icon="@drawable/perry_shortcut_notes" android:shortcutShortLabel="@string/perry_shortcut_notes_short" android:shortcutLongLabel="@string/perry_shortcut_notes_long">
    <intent android:action="android.intent.action.VIEW" android:data="perry://intent/notes?do=start" android:targetPackage="${pkg}" android:targetClass="${pkg}.MainActivity" />
    <capability-binding android:key="actions.intent.OPEN_APP_FEATURE">
      <parameter-binding android:key="feature" android:value="@array/perry_notes_synonyms" />
    </capability-binding>
  </shortcut>
</shortcuts>
`;

const icon = (data: string) => `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
  <path android:fillColor="#FF3B82F6" android:pathData="${data}" />
</vector>
`;

const withAndroidShortcuts: ConfigPlugin = (config) => {
  const pkg = config.android?.package ?? "app.perry.mobile";
  config = withAndroidManifest(config, (config) => {
    const main = config.modResults.manifest.application?.[0]?.activity?.find((activity) => activity.$["android:name"] === ".MainActivity");
    if (!main) throw new Error("android-shortcuts: no .MainActivity in the Android manifest.");
    const meta = (main["meta-data"] ??= []);
    if (!meta.some((entry) => entry.$["android:name"] === "android.app.shortcuts")) meta.push({ $: { "android:name": "android.app.shortcuts", "android:resource": "@xml/shortcuts" } });
    return config;
  });
  return withDangerousMod(config, ["android", async (config) => {
    const res = path.join(config.modRequest.platformProjectRoot, "app/src/main/res");
    fs.mkdirSync(path.join(res, "xml"), { recursive: true });
    fs.mkdirSync(path.join(res, "drawable"), { recursive: true });
    fs.mkdirSync(path.join(res, "values"), { recursive: true });
    fs.writeFileSync(path.join(res, "xml/shortcuts.xml"), shortcuts(pkg));
    fs.writeFileSync(path.join(res, "values/perry_shortcuts.xml"), strings());
    for (const [name, data] of Object.entries(ICONS)) fs.writeFileSync(path.join(res, `drawable/perry_shortcut_${name}.xml`), icon(data));
    return config;
  }]);
};

export default withAndroidShortcuts;
