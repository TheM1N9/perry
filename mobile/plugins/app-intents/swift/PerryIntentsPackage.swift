import AppIntents
internal import PerryLiveActivity

/// The recording's Pause, Continue and Stop buttons on the lock screen (RecordingShared.swift) are App Intents in the
/// PerryLiveActivity library, a static framework. The system learns of an intent from the metadata Xcode extracts for the
/// app, and it follows a library only to one an AppIntentsPackage names: this names it, so the buttons run in the app's
/// process, where the recording is, and not in the widget extension.
struct PerryAppIntentsPackage: AppIntentsPackage {
    static var includedPackages: [any AppIntentsPackage.Type] { [PerryLiveActivityPackage.self] }
}
