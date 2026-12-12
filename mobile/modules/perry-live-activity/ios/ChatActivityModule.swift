/// src/chats/live-activity-watch.tsx: starts, changes and ends a chat's Live Activity, and tells JavaScript when Stop was pressed
/// on it and which push tokens the system gave: one to start an activity from the computer (iOS 17.2 on), and one for each
/// activity, which the computer updates it by (convex/liveActivity.ts).
import ActivityKit
import ExpoModulesCore

public final class ChatActivityModule: Module {
  private var observer: NSObjectProtocol?
  /// Push is watched (the build has it): the start token, and each activity's token, one task each, cancelled with the activity.
  private var startTask: Task<Void, Never>?
  private var updatesTask: Task<Void, Never>?
  private var tokenTasks: [String: Task<Void, Never>] = [:]
  /// The tokens last given, said again when JavaScript starts listening: they can come before it does (an activity started by push
  /// wakes the app, not its screens). One start token, and one for each activity that lives (it goes with it).
  private var startToken: String?
  private var tokens: [String: String] = [:]

  public func definition() -> ModuleDefinition {
    Name("PerryChatActivity")
    Events("onStop", "onToken", "onStartToken")

    // The app can be started by an activity's push (start or update) with no screen: its tokens are watched at once, so they reach
    // the computer as soon as JavaScript runs.
    OnCreate { if ChatPushFlag.on { self.watchPush() } }

    OnStartObserving {
      ChatBridge.listening = true
      if self.observer == nil {
        self.observer = NotificationCenter.default.addObserver(forName: .perryChatStop, object: nil, queue: .main) { [weak self] note in
          if let chatId = note.userInfo?["chatId"] as? String { self?.sendEvent("onStop", ["chatId": chatId]) }
        }
      }
      if let token = self.startToken { self.sendEvent("onStartToken", ["token": token]) }
      for (chatId, token) in self.tokens { self.sendEvent("onToken", ["chatId": chatId, "token": token]) }
    }
    OnStopObserving { self.stopObserving() }
    OnDestroy { self.stopObserving(); self.stopWatching() }

    /// The build has push: from now on tokens are watched (and remembered for the next launch, which a push may make).
    AsyncFunction("watchPush") { () -> Void in
      ChatPushFlag.on = true
      self.watchPush()
    }

    /// Starts the chat's activity, or changes the one shown for it; one for another chat is ended first (one at a time). Times in
    /// seconds since 1970. `stale` is when the system should call it out of date. `push`: asks the system for a push token, which
    /// comes back as `onToken`. False when the person turned Live Activities off, or the app is not in front where a new one must be started.
    AsyncFunction("show") { (chatId: String, title: String, state: String, step: String, startedAt: Double, endedAt: Double?, staleSeconds: Double, push: Bool) async -> Bool in
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
      let content = ActivityContent(
        state: PerryChatAttributes.ContentState(title: title, state: state, step: step, startedAt: startedAt, endedAt: endedAt),
        staleDate: staleSeconds > 0 ? Date().addingTimeInterval(staleSeconds) : nil)
      let live = Activity<PerryChatAttributes>.activities.filter { $0.activityState != .ended && $0.activityState != .dismissed }
      for other in live where other.attributes.chatId != chatId { await other.end(nil, dismissalPolicy: .immediate) }
      if let activity = live.first(where: { $0.attributes.chatId == chatId }) {
        await activity.update(content)
        return true
      }
      guard let activity = try? Activity.request(attributes: PerryChatAttributes(chatId: chatId), content: content, pushType: push ? .token : nil) else { return false }
      if push { self.watchToken(of: activity) }
      return true
    }

    /// Ends the chat's activity (every chat's when none is named) after `afterSeconds`; what it last said stays on the lock screen until then.
    AsyncFunction("end") { (chatId: String?, afterSeconds: Double) async in
      for activity in Activity<PerryChatAttributes>.activities where chatId == nil || activity.attributes.chatId == chatId {
        await activity.end(nil, dismissalPolicy: afterSeconds > 0 ? .after(Date().addingTimeInterval(afterSeconds)) : .immediate)
      }
    }

    /// The chat of the activity on screen, if any.
    Function("current") { () -> String? in
      Activity<PerryChatAttributes>.activities.first(where: { $0.activityState != .ended && $0.activityState != .dismissed })?.attributes.chatId
    }
  }

  private func watchPush() {
    guard startTask == nil else { return }
    startTask = Task { [weak self] in
      for await data in Activity<PerryChatAttributes>.pushToStartTokenUpdates {
        let token = Self.hex(data)
        self?.startToken = token
        self?.sendEvent("onStartToken", ["token": token])
      }
    }
    // An activity the computer started arrives here, with no screen of the app to start it.
    updatesTask = Task { [weak self] in
      for await activity in Activity<PerryChatAttributes>.activityUpdates { self?.watchToken(of: activity) }
    }
    for activity in Activity<PerryChatAttributes>.activities { watchToken(of: activity) }
  }

  private func watchToken(of activity: Activity<PerryChatAttributes>) {
    let chatId = activity.attributes.chatId
    tokenTasks[chatId]?.cancel()
    tokenTasks[chatId] = Task { [weak self] in
      for await data in activity.pushTokenUpdates {
        let token = Self.hex(data)
        self?.tokens[chatId] = token
        self?.sendEvent("onToken", ["chatId": chatId, "token": token])
      }
      // The activity ended: its token goes with it. Not when this task was only replaced by another for the same chat.
      guard !Task.isCancelled else { return }
      self?.tokens[chatId] = nil
      self?.tokenTasks[chatId] = nil
    }
  }

  private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

  private func stopObserving() {
    ChatBridge.listening = false
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
  }

  private func stopWatching() {
    startTask?.cancel(); startTask = nil
    updatesTask?.cancel(); updatesTask = nil
    for task in tokenTasks.values { task.cancel() }
    tokenTasks.removeAll()
    tokens.removeAll()
  }
}

/// Whether this build has push, remembered across launches: a push can start the app before any screen says so.
enum ChatPushFlag {
  private static let key = "app.perry.chat.push"
  static var on: Bool {
    get { UserDefaults.standard.bool(forKey: key) }
    set { UserDefaults.standard.set(newValue, forKey: key) }
  }
}
