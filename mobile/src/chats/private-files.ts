/**
 * Small JSON files that stay on this phone: in the app's cache folder, which neither iCloud nor Google backs up and the
 * system may empty, and on iPhone readable only while it is unlocked (modules/perry-private-files). Where that can't be
 * had, nothing is kept. Locked, as when the app is started in the background, a read finds nothing and a write keeps nothing.
 */
import { requireOptionalNativeModule } from "expo";
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

const native = Platform.OS === "ios" ? requireOptionalNativeModule<{ protect: (file: string) => void }>("PerryPrivateFiles") : null;
const folder = () => new Directory(Paths.cache, "private");
const file = (name: string) => new File(folder(), `${name}.json`);

export function readPrivate<T>(name: string): T | null {
  try {
    const target = file(name);
    return target.exists ? JSON.parse(target.textSync()) as T : null;
  } catch {
    // Locked, unreadable or half written: as if nothing was kept.
    return null;
  }
}

export function writePrivate(name: string, value: unknown) {
  if (Platform.OS === "ios" && !native) return;
  try {
    const target = file(name);
    if (!folder().exists) folder().create({ intermediates: true });
    if (!target.exists) target.create();
    // While it is still empty.
    native?.protect(target.uri);
    target.write(JSON.stringify(value));
  } catch {
    removePrivate(name);
  }
}

export function removePrivate(name: string) {
  try { const target = file(name); if (target.exists) target.delete(); } catch { /* Already gone. */ }
}

export function clearPrivate() {
  try { if (folder().exists) folder().delete(); } catch { /* Already gone. */ }
}
