/**
 * Android release signing, in the generated android/app/build.gradle: the release build is signed with the key kept outside the
 * repository, found by these environment variables (read by Gradle at build time, so nothing secret reaches app.json or the
 * generated files, and the password is never printed):
 *
 *   PERRY_ANDROID_KEYSTORE                  the keystore file; default ~/.perry-android/perry-release.keystore
 *   PERRY_ANDROID_KEY_ALIAS                 default perry-release
 *   PERRY_ANDROID_KEYSTORE_PASSWORD_FILE    a file holding the password (store and key share it); default ~/.perry-android/keystore-password.txt
 *
 * Without the keystore or the password file, a release build is signed with the debug key, which Gradle says plainly:
 * such an APK installs on a phone or an emulator but is not Perry's, and can't be updated from one that is.
 */
import { withAppBuildGradle, type ConfigPlugin } from "expo/config-plugins";

const MARKER = "// perry-release-signing";

const VARIABLES = `${MARKER}: the release key from the environment (plugins/android-signing), or the debug key with a warning.
def perryHome = System.getProperty("user.home")
def perryKeystore = file(System.getenv("PERRY_ANDROID_KEYSTORE") ?: "$perryHome/.perry-android/perry-release.keystore")
def perryKeyAlias = System.getenv("PERRY_ANDROID_KEY_ALIAS") ?: "perry-release"
def perryPasswordFile = file(System.getenv("PERRY_ANDROID_KEYSTORE_PASSWORD_FILE") ?: "$perryHome/.perry-android/keystore-password.txt")
def perryReleaseKey = perryKeystore.isFile() && perryPasswordFile.isFile()
if (!perryReleaseKey && gradle.startParameter.taskNames.any { it.toLowerCase().contains("release") }) {
    logger.warn("WARNING: no Perry release keystore at \${perryKeystore} (or no password file at \${perryPasswordFile}): this release build is signed with the DEBUG key, so it is not Perry's and can't update the signed one. Set PERRY_ANDROID_KEYSTORE and PERRY_ANDROID_KEYSTORE_PASSWORD_FILE.")
}

`;

const RELEASE_CONFIG = `        release {
            if (perryReleaseKey) {
                storeFile perryKeystore
                storeType "pkcs12"
                storePassword perryPasswordFile.text.trim()
                keyAlias perryKeyAlias
                keyPassword perryPasswordFile.text.trim()
            }
        }
`;

export const withAndroidSigning: ConfigPlugin = (config) => withAppBuildGradle(config, (config) => {
  if (config.modResults.language !== "groovy") throw new Error("android-signing: the app's build file is not Groovy.");
  let gradle = config.modResults.contents;
  if (gradle.includes(MARKER)) return config;
  const android = /^android \{/m;
  const signing = /^(\s*)signingConfigs \{\n/m;
  const release = /(release \{\n(?:\s*\/\/[^\n]*\n)*\s*)signingConfig signingConfigs\.debug/;
  if (!android.test(gradle) || !signing.test(gradle) || !release.test(gradle)) throw new Error("android-signing: the app's build.gradle is not the shape this plugin edits; update plugins/android-signing.");
  gradle = gradle.replace(android, (match) => `${VARIABLES}${match}`);
  gradle = gradle.replace(signing, (match) => `${match}${RELEASE_CONFIG}`);
  gradle = gradle.replace(release, (_match, head: string) => `${head}signingConfig perryReleaseKey ? signingConfigs.release : signingConfigs.debug`);
  config.modResults.contents = gradle;
  return config;
});

export default withAndroidSigning;
