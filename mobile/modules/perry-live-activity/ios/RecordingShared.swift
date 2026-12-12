/// Shared by the app (this pod) and the widget extension (plugins/live-activity copies this file into it): what the Live
/// Activity shows, and the three buttons on it. Keep it free of anything the extension cannot link.
import ActivityKit
import AppIntents
import Foundation

public struct PerryRecordingAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    /// "recording", "paused" or "writing".
    public var phase: String
    /// When the clock would have started had it never been paused: the system draws the time from it by itself, so
    /// nothing is updated while it runs.
    public var startedAt: Date
    /// While paused, the moment it was; the clock stands still there.
    public var pausedAt: Date?

    public init(phase: String, startedAt: Date, pausedAt: Date? = nil) {
      self.phase = phase
      self.startedAt = startedAt
      self.pausedAt = pausedAt
    }
  }

  public init() {}
}

public extension Notification.Name {
  /// Posted in the app's process when a button on the activity is pressed; userInfo["action"] is "pause", "resume" or "stop".
  static let perryRecordingAction = Notification.Name("app.perry.recording.action")
}

public enum RecordingBridge {
  /// The app's JavaScript is listening (RecordingActivityModule). A button pressed with nobody listening, after the app was
  /// ended while recording, takes the stale activity down instead of leaving a clock that does nothing.
  public static var listening = false

  static func send(_ action: String) async {
    NotificationCenter.default.post(name: .perryRecordingAction, object: nil, userInfo: ["action": action])
    if !listening {
      for activity in Activity<PerryRecordingAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }
  }
}

/// The buttons run in the app's process (LiveActivityIntent), which a recording keeps alive in the background.
public struct PauseRecordingIntent: LiveActivityIntent {
  public static let title: LocalizedStringResource = "Pause recording"
  public static let isDiscoverable = false
  public init() {}
  public func perform() async throws -> some IntentResult { await RecordingBridge.send("pause"); return .result() }
}

public struct ResumeRecordingIntent: LiveActivityIntent {
  public static let title: LocalizedStringResource = "Continue recording"
  public static let isDiscoverable = false
  public init() {}
  public func perform() async throws -> some IntentResult { await RecordingBridge.send("resume"); return .result() }
}

public struct StopRecordingIntent: LiveActivityIntent {
  public static let title: LocalizedStringResource = "Stop recording"
  public static let isDiscoverable = false
  public init() {}
  public func perform() async throws -> some IntentResult { await RecordingBridge.send("stop"); return .result() }
}

/// Named by the app's own AppIntentsPackage (plugins/app-intents/swift/PerryIntentsPackage.swift), so that the intents above,
/// which live in this library, are in the app's App Intents metadata and not only in the widget extension's.
public struct PerryLiveActivityPackage: AppIntentsPackage {}
