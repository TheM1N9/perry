/// src/library/live-activity.ts: starts, changes and ends the recording's Live Activity, and tells JavaScript which button was pressed.
import ActivityKit
import ExpoModulesCore

public final class RecordingActivityModule: Module {
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("PerryLiveActivity")
    Events("onAction")

    // One left by an app that was ended while recording: its clock would run for nothing.
    OnCreate { Task { await Self.endAll() } }

    OnStartObserving {
      RecordingBridge.listening = true
      guard self.observer == nil else { return }
      self.observer = NotificationCenter.default.addObserver(forName: .perryRecordingAction, object: nil, queue: .main) { [weak self] note in
        if let action = note.userInfo?["action"] as? String { self?.sendEvent("onAction", ["action": action]) }
      }
    }
    OnStopObserving { self.stopObserving() }
    OnDestroy { self.stopObserving() }

    /// `startedAt` and `pausedAt` in milliseconds since 1970. False when the person turned Live Activities off.
    AsyncFunction("show") { (phase: String, startedAt: Double, pausedAt: Double?) async -> Bool in
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
      let state = PerryRecordingAttributes.ContentState(
        phase: phase, startedAt: Date(timeIntervalSince1970: startedAt / 1000),
        pausedAt: pausedAt.map { Date(timeIntervalSince1970: $0 / 1000) })
      let content = ActivityContent(state: state, staleDate: nil)
      // One already ended and waiting out its dismissal is not this recording's.
      if let activity = Activity<PerryRecordingAttributes>.activities.first(where: { $0.activityState == .active }) {
        await activity.update(content)
        return true
      }
      return (try? Activity.request(attributes: PerryRecordingAttributes(), content: content, pushType: nil)) != nil
    }

    /// Ends it after `afterSeconds` (what it last said stays on the lock screen until then).
    AsyncFunction("end") { (afterSeconds: Double) async in
      for activity in Activity<PerryRecordingAttributes>.activities {
        await activity.end(nil, dismissalPolicy: afterSeconds > 0 ? .after(Date().addingTimeInterval(afterSeconds)) : .immediate)
      }
    }
  }

  private func stopObserving() {
    RecordingBridge.listening = false
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
  }

  private static func endAll() async {
    for activity in Activity<PerryRecordingAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
  }
}
