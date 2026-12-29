# Native first run

In GitHub Actions, choose [Native mobile](https://github.com/TheM1N9/perry/actions/workflows/mobile-native.yml)
and **Run workflow** on `qa`. Pick `both`, `ios` or `android`. Pull requests to
`qa` run both for changes to the app, Metro's shared source folders or the
workflow. Markdown-only changes are skipped. There is no schedule or second
run on merge.

The jobs only run in a public repository, on
[standard GitHub-hosted runners](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
New commits cancel the previous first attempt on the same pull request.
If GitHub cancels a job because it never assigned a runner, the repository
retries that job up to three times. For pull requests, each retry first
checks that the commit is still the head of an open PR to `qa`. Retries run
separately so an older commit cannot cancel a newer one. A failing test
stays failed.

Each job builds Perry from the mobile lockfile with its JavaScript bundled.
The iPhone Simulator gets an unsigned Release build. The Android emulator
gets an x86_64 Release APK signed with the disposable runner's debug key.
Neither needs Metro, an Expo account, Apple signing credentials, Firebase or
a running desktop. Maestro runs on the GitHub runner itself.

## Reading a result

Open the run, choose the platform and check the first failed step. For a UI
failure the log includes the JUnit error when available. The run's
`mobile-ios-<attempt>` and `mobile-android-<attempt>` artifacts keep the JUnit
report and available screenshots for one day. A full pass includes the
welcome screen, the expected connection error and the reopened app.
Build and boot failures can happen before the report exists.

## What can go wrong

- Prebuild, native modules, CocoaPods, Gradle, resource bundling or signing
  can fail even when the TypeScript check and Expo export pass.
- A missing simulator runtime, unavailable KVM, failed boot or failed install
  can prevent the app from launching. These are separate from UI failures.
- A crash, developer launcher, stalled splash or blank screen can hide the
  welcome actions on first launch or after a restart.
- The setup guide can open the wrong screen, hide its actions or trap Back.
- Camera denial can block manual pairing. An incomplete code may enable
  Continue, or a complete code and address may fail to reach confirmation.
- An unreachable computer can leave Connect spinning, show a false success
  or prevent returning to the form. The test uses a synthetic code and the
  unused loopback port 7399 on Android or the simulator's macOS host.
- A restart can clear data by mistake in the test, or return an unpaired
  phone to a broken pairing screen. Only the first launch clears app data.

The workflow checks onboarding and recovery. It does not exercise a real
pairing, hardware camera, push delivery, iOS share extension or store signing.
