/// Shared by the app (this pod) and the widget extension (plugins/live-activity copies this file into it): what a chat's Live
/// Activity shows, and its Stop button. Keep it free of anything the extension cannot link.
import ActivityKit
import AppIntents
import Foundation

public struct PerryChatAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    /// The chat's title.
    public var title: String
    /// "working", "needs-you", "done", "failed" or "stopped".
    public var state: String
    /// What it says under the title: the step in plain words while it works, then the reply's first line or what went wrong.
    public var step: String
    /// Seconds since 1970 (a plain number, so a push can send it as it is) when the reply began: the system draws the time from it
    /// by itself, so nothing is updated while it runs.
    public var startedAt: Double
    /// Seconds since 1970 when it ended; the clock stands still there.
    public var endedAt: Double?

    public init(title: String, state: String, step: String, startedAt: Double, endedAt: Double? = nil) {
      self.title = title
      self.state = state
      self.step = step
      self.startedAt = startedAt
      self.endedAt = endedAt
    }
  }

  /// The chat, for the link that opens it and for Stop.
  public var chatId: String

  public init(chatId: String) { self.chatId = chatId }
}

public extension Notification.Name {
  /// Posted in the app's process when Stop is pressed on a chat's activity; userInfo["chatId"] is the chat.
  static let perryChatStop = Notification.Name("app.perry.chat.stop")
}

public enum ChatBridge {
  /// The app's JavaScript is listening (ChatActivityModule).
  public static var listening = false

  static func stop(_ chatId: String) async {
    // Pressed with the app ended (an activity the computer started or has kept up): the press starts the app in the background, and
    // its JavaScript has a few seconds to begin listening before this gives up.
    var waited = 0.0
    while !listening && waited < 8 {
      try? await Task.sleep(nanoseconds: 250_000_000)
      waited += 0.25
    }
    if listening {
      NotificationCenter.default.post(name: .perryChatStop, object: nil, userInfo: ["chatId": chatId])
      return
    }
    for activity in Activity<PerryChatAttributes>.activities where activity.attributes.chatId == chatId {
      var state = activity.content.state
      state.step = "Open Perry to stop it"
      // No stale date: the activity says this, and not that it is out of date.
      await activity.update(ActivityContent(state: state, staleDate: nil))
    }
  }
}

/// Runs in the app's process (LiveActivityIntent), where the reply's chat is open in JavaScript: it stops the turn the way the chat's Stop does.
public struct StopChatReplyIntent: LiveActivityIntent {
  public static let title: LocalizedStringResource = "Stop reply"
  public static let isDiscoverable = false

  @Parameter(title: "Chat") public var chatId: String

  public init() { chatId = "" }
  public init(chatId: String) { self.chatId = chatId }

  public func perform() async throws -> some IntentResult { await ChatBridge.stop(chatId); return .result() }
}
