/// src/share/: the App Group folder the share extension writes into, and a wake-up when it has written something while the app runs.
import ExpoModulesCore

private let queuedName = "app.perry.share.queued" as CFString

public final class ShareModule: Module {
  private var observing = false

  public func definition() -> ModuleDefinition {
    Name("PerryShare")
    Events("onQueued")

    Function("appGroup") { Bundle.main.object(forInfoDictionaryKey: "PerryAppGroup") as? String }

    /// The group container's address, or nil when the build has no App Group (a free Apple ID: PERRY_IOS_SHARE=off).
    Function("container") { () -> String? in
      guard let group = Bundle.main.object(forInfoDictionaryKey: "PerryAppGroup") as? String else { return nil }
      return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.absoluteString
    }

    AsyncFunction("recordingFrames") { (uri: String, limit: Int) async throws -> [String] in
      try await recordingFrames(uri, limit: limit)
    }

    OnStartObserving { self.observe() }
    OnStopObserving { self.stopObserving() }
    OnDestroy { self.stopObserving() }
  }

  private func observe() {
    guard !observing else { return }
    observing = true
    CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque(), { _, observer, _, _, _ in
      guard let observer else { return }
      Unmanaged<ShareModule>.fromOpaque(observer).takeUnretainedValue().sendEvent("onQueued", [:])
    }, queuedName, nil, .deliverImmediately)
  }

  private func stopObserving() {
    guard observing else { return }
    observing = false
    CFNotificationCenterRemoveObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque(), CFNotificationName(queuedName), nil)
  }
}
