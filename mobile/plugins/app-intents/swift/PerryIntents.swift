import AppIntents
import Foundation
import UIKit

/// Siri, Shortcuts, Spotlight and the Action button. Adding a to-do and reading today's list call Perry directly and answer
/// at once; the others open the app, which owns the chat and the microphone (src/intents/notes.ts, src/app/(paired)/intent/).

/// Opens the app on a link of its own. These intents run in the app's process with the app coming forward (iOS 18's
/// OpenURLIntent is above the app's iOS 17.5), so the link is opened from here; +native-intent.tsx and src/app/(paired)/intent/ take it.
@MainActor
private func openPerry(_ path: String, _ query: [URLQueryItem] = []) async {
    var parts = URLComponents()
    parts.scheme = "perry"
    parts.host = "intent"
    parts.path = "/\(path)"
    parts.queryItems = query.isEmpty ? nil : query
    if let url = parts.url { _ = await UIApplication.shared.open(url) }
}

struct AskPerryIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask Perry"
    static let description = IntentDescription("Opens a new chat with Perry with your question in the box.")
    static let openAppWhenRun = true

    @Parameter(title: "Question", requestValueDialog: "What do you want to ask Perry?")
    var text: String

    static var parameterSummary: some ParameterSummary { Summary("Ask Perry \(\.$text)") }

    @MainActor
    func perform() async throws -> some IntentResult {
        await openPerry("ask", [URLQueryItem(name: "text", value: text)])
        return .result()
    }
}

struct AddTodoIntent: AppIntent {
    static let title: LocalizedStringResource = "Add a to-do"
    static let description = IntentDescription("Adds a to-do to Perry's list.")
    static let openAppWhenRun = false

    @Parameter(title: "To-do", requestValueDialog: "What should I add to your list?")
    var title: String

    static var parameterSummary: some ParameterSummary { Summary("Add \(\.$title) to Perry's to-dos") }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let words = title.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        // What Perry keeps is the first 200 UTF-16 units (convex/todos.ts cleanTitle), cut at a character; this says that, not what was spoken.
        var saved = ""
        for character in words {
            if saved.utf16.count + String(character).utf16.count > 200 { break }
            saved.append(character)
        }
        saved = saved.trimmingCharacters(in: .whitespaces)
        guard !saved.isEmpty else { throw PerryIntentError.failed("there was nothing to add.") }
        let reached = try await PerryClient.reach()
        _ = try await PerryClient.call("todos:add", ["title": saved], on: reached)
        return .result(dialog: IntentDialog(stringLiteral: "Added “\(saved)” to your list."))
    }
}

struct TodayIntent: AppIntent {
    static let title: LocalizedStringResource = "What's on my list today?"
    static let description = IntentDescription("Reads what is due today and what is late on Perry's to-do list.")
    static let openAppWhenRun = false

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let reached = try await PerryClient.reach()
        let board = try await PerryClient.call("todos:board", [:], on: reached) as? [String: Any]
        let zone = TimeZone(identifier: board?["timezone"] as? String ?? "") ?? .current
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        // Due before midnight on Perry's clock, late ones included (src/todos/list.ts).
        let end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: Date()))!.timeIntervalSince1970 * 1000
        let open = board?["open"] as? [[String: Any]] ?? []
        let titles = open.compactMap { todo -> String? in
            guard let due = (todo["dueAt"] as? NSNumber)?.doubleValue, due < end else { return nil }
            return todo["title"] as? String
        }
        guard !titles.isEmpty else { return .result(dialog: "Nothing is due today.") }
        let shown = titles.prefix(5).joined(separator: ", ")
        let more = titles.count > 5 ? ", and \(titles.count - 5) more" : ""
        let count = titles.count == 1 ? "1 thing" : "\(titles.count) things"
        return .result(dialog: IntentDialog(stringLiteral: "You have \(count) today: \(shown)\(more)."))
    }
}

struct StartNotesIntent: AppIntent {
    static let title: LocalizedStringResource = "Start taking notes"
    static let description = IntentDescription("Opens Perry and starts recording a meeting; Perry writes it up when you stop.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        // Perry says whether it can record from a phone; an older one is told so now, not after the app opens.
        let reached = try await PerryClient.reach()
        guard reached.phoneRecording else { throw PerryIntentError.failed("update Perry on your computer to record meetings from your phone.") }
        await openPerry("notes", [URLQueryItem(name: "do", value: "start")])
        return .result()
    }
}

struct StopNotesIntent: AppIntent {
    static let title: LocalizedStringResource = "Stop taking notes"
    static let description = IntentDescription("Stops the recording in Perry; Perry writes the meeting up.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        await openPerry("notes", [URLQueryItem(name: "do", value: "stop")])
        return .result()
    }
}

struct PerryShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskPerryIntent(), phrases: ["Ask \(.applicationName)", "Ask \(.applicationName) a question"], shortTitle: "Ask Perry", systemImageName: "bubble.left")
        AppShortcut(intent: AddTodoIntent(), phrases: ["Add a to-do in \(.applicationName)", "Add to my \(.applicationName) list"], shortTitle: "Add a to-do", systemImageName: "checkmark.circle")
        AppShortcut(intent: TodayIntent(), phrases: ["What's on my list today in \(.applicationName)", "What's due today in \(.applicationName)"], shortTitle: "Today's list", systemImageName: "list.bullet")
        AppShortcut(intent: StartNotesIntent(), phrases: ["Start taking notes in \(.applicationName)", "Start notes in \(.applicationName)"], shortTitle: "Start notes", systemImageName: "mic")
        AppShortcut(intent: StopNotesIntent(), phrases: ["Stop taking notes in \(.applicationName)", "Stop notes in \(.applicationName)"], shortTitle: "Stop notes", systemImageName: "stop.circle")
    }
}
