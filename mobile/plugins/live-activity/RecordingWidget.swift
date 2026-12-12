/// The widget extension: only the Live Activity's drawing, in plain SwiftUI. No React Native, no networking: it stays far below
/// the system's memory limit for widgets. The clock is the system's own (Text(timerInterval:)), so nothing updates it.
import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct PerryRecordingBundle: WidgetBundle {
  var body: some Widget {
    PerryRecordingActivity()
    PerryChatActivity()
  }
}

private struct Clock: View {
  let state: PerryRecordingAttributes.ContentState
  var body: some View {
    Text(timerInterval: state.startedAt...Date.distantFuture, pauseTime: state.pausedAt, countsDown: false, showsHours: false)
      .monospacedDigit()
  }
}

private func words(_ state: PerryRecordingAttributes.ContentState) -> String {
  switch state.phase {
  case "paused": return "Paused"
  case "writing": return "Writing notes…"
  default: return "Recording"
  }
}

private struct Buttons: View {
  let state: PerryRecordingAttributes.ContentState
  var body: some View {
    if state.phase != "writing" {
      HStack(spacing: 12) {
        if state.phase == "paused" {
          Button(intent: ResumeRecordingIntent()) { Label("Continue", systemImage: "play.fill").frame(maxWidth: .infinity) }.tint(.accentColor)
        } else {
          Button(intent: PauseRecordingIntent()) { Label("Pause", systemImage: "pause.fill").frame(maxWidth: .infinity) }.tint(.orange)
        }
        Button(intent: StopRecordingIntent()) { Label("Stop", systemImage: "stop.fill").frame(maxWidth: .infinity) }.tint(.red)
      }
      .buttonStyle(.bordered)
    }
  }
}

struct PerryRecordingActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PerryRecordingAttributes.self) { context in
      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Image(systemName: context.state.phase == "paused" ? "pause.circle.fill" : "mic.fill").foregroundStyle(.red)
          Text(words(context.state)).font(.headline)
          Spacer()
          if context.state.phase != "writing" { Clock(state: context.state).font(.title2.weight(.semibold)) }
        }
        Buttons(state: context.state)
      }
      .padding()
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Image(systemName: "mic.fill").foregroundStyle(.red) }
        DynamicIslandExpandedRegion(.trailing) { if context.state.phase != "writing" { Clock(state: context.state).font(.title3) } }
        DynamicIslandExpandedRegion(.center) { Text(words(context.state)) }
        DynamicIslandExpandedRegion(.bottom) { Buttons(state: context.state) }
      } compactLeading: {
        Image(systemName: context.state.phase == "paused" ? "pause.fill" : "mic.fill").foregroundStyle(.red)
      } compactTrailing: {
        if context.state.phase == "writing" { Image(systemName: "text.badge.checkmark") } else { Clock(state: context.state).frame(width: 52) }
      } minimal: {
        Image(systemName: "mic.fill").foregroundStyle(.red)
      }
    }
  }
}
