/// A running chat reply on the lock screen and in the Dynamic Island: plain SwiftUI like the recording's, drawn by the system.
/// The clock is the system's own (Text(timerInterval:)). A tap opens the chat (perry:///chat/<id>); Stop stops the reply.
import ActivityKit
import AppIntents
import SwiftUI
import UIKit
import WidgetKit

private typealias Chat = PerryChatAttributes.ContentState

private extension Chat {
  var started: Date { Date(timeIntervalSince1970: startedAt) }
  var ended: Date? { endedAt.map { Date(timeIntervalSince1970: $0) } }
  /// Waiting on a reply: Stop is useful, and an old picture of it can mislead.
  var isRunning: Bool { state == "working" || state == "needs-you" }
  var color: Color {
    switch state {
    case "needs-you": return .orange
    case "done": return .green
    case "failed": return .red
    case "stopped": return .secondary
    default: return .accentColor
    }
  }
  var symbol: String {
    switch state {
    case "needs-you": return "bell.fill"
    case "done": return "checkmark"
    case "failed": return "exclamationmark"
    case "stopped": return "stop.fill"
    default: return "ellipsis"
    }
  }
}

/// What is said under the title: not an old step as if it were current once the system calls it stale.
private func line(_ state: Chat, stale: Bool) -> String {
  if stale && state.isRunning { return "Open Perry to see progress" }
  switch state.state {
  case "needs-you": return state.step.isEmpty ? "Needs you" : "Needs you · \(state.step)"
  case "done": return state.step.isEmpty ? "Reply ready" : "Reply ready\n\(state.step)"
  default: return state.step
  }
}

private struct Avatar: View {
  let size: CGFloat
  var body: some View {
    Image(uiImage: UIImage(named: "PerryAvatar") ?? UIImage())
      .resizable().scaledToFill()
      .frame(width: size, height: size)
      .clipShape(Circle())
  }
}

private struct Clock: View {
  let state: Chat
  var body: some View {
    Text(timerInterval: state.started...Date.distantFuture, pauseTime: state.ended, countsDown: false, showsHours: false)
      .monospacedDigit()
  }
}

private struct Indicator: View {
  let state: Chat
  var body: some View {
    Image(systemName: state.symbol)
      .font(.caption.weight(.bold))
      .foregroundStyle(state.color)
      .symbolEffect(.variableColor.iterative, isActive: state.state == "working")
  }
}

private struct StopButton: View {
  let chatId: String
  var body: some View {
    Button(intent: StopChatReplyIntent(chatId: chatId)) { Label("Stop", systemImage: "stop.fill").frame(maxWidth: .infinity) }
      .buttonStyle(.bordered).tint(.red)
  }
}

private func link(_ chatId: String) -> URL { URL(string: "perry:///chat/\(chatId)")! }

struct PerryChatActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PerryChatAttributes.self) { context in
      let state = context.state
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .top, spacing: 10) {
          Avatar(size: 36)
          VStack(alignment: .leading, spacing: 2) {
            Text(state.title).font(.headline).lineLimit(1)
            Text(line(state, stale: context.isStale)).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
          }
          Spacer(minLength: 8)
          if state.isRunning || state.ended != nil { Clock(state: state).font(.title3.weight(.semibold)).foregroundStyle(state.isRunning ? .primary : .secondary) }
        }
        if state.isRunning { StopButton(chatId: context.attributes.chatId) }
      }
      .padding()
      .widgetURL(link(context.attributes.chatId))
    } dynamicIsland: { context in
      let state = context.state
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Avatar(size: 32) }
        DynamicIslandExpandedRegion(.trailing) {
          if state.isRunning || state.ended != nil { Clock(state: state).font(.title3).foregroundStyle(state.isRunning ? .primary : .secondary) }
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(alignment: .leading, spacing: 2) {
            Text(state.title).font(.headline).lineLimit(1)
            Text(line(state, stale: context.isStale)).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
          }
        }
        DynamicIslandExpandedRegion(.bottom) { if state.isRunning { StopButton(chatId: context.attributes.chatId) } }
      } compactLeading: {
        Avatar(size: 22)
      } compactTrailing: {
        HStack(spacing: 3) {
          Indicator(state: state)
          if state.isRunning { Clock(state: state).font(.caption).frame(width: 36) }
        }
      } minimal: {
        Avatar(size: 22).overlay(alignment: .bottomTrailing) {
          Circle().fill(state.color).frame(width: 8, height: 8).overlay(Circle().stroke(.black, lineWidth: 1.5))
        }
      }
      .widgetURL(link(context.attributes.chatId))
    }
  }
}
