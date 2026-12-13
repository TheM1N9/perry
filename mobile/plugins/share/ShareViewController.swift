/// The share extension: plain SwiftUI and the file system, no React Native and no networking. It only writes what was shared into
/// the App Group's queue (files are copied on disk one at a time, never read into memory), and the app sends it from there:
/// into the chat outbox, or as a to-do. iOS limits an extension to roughly 120 MB; this holds a few kilobytes.
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import UserNotifications

private let queuedName = "app.perry.share.queued"

struct RecentChat: Codable, Hashable { let id: String; let title: String }
private struct Recent: Codable { let chats: [RecentChat] }

enum Destination: Hashable {
  case newChat, todo, chat(String)
}

@MainActor
final class ShareModel: ObservableObject {
  let providers: [NSItemProvider]
  let context: NSExtensionContext?
  let container: URL?
  @Published var recent: [RecentChat] = []
  @Published var sending = false
  @Published var problem: String?

  init(context: NSExtensionContext?) {
    self.context = context
    providers = (context?.inputItems as? [NSExtensionItem])?.flatMap { $0.attachments ?? [] } ?? []
    let group = Bundle.main.object(forInfoDictionaryKey: "PerryAppGroup") as? String
    container = group.flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    if let container, let data = try? Data(contentsOf: container.appendingPathComponent("recent.json")),
       let list = try? JSONDecoder().decode(Recent.self, from: data) { recent = Array(list.chats.prefix(8)) }
    if container == nil { problem = "Perry can't be reached from here yet. Open Perry once, then try again." }
  }

  /// What is being shared, in a few words, from the types alone: nothing is loaded to show it.
  var summary: String {
    var links = 0, photos = 0, videos = 0, files = 0, texts = 0
    for provider in providers {
      if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) { videos += 1 }
      else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) { photos += 1 }
      else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) { files += 1 }
      else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) { links += 1 }
      else { texts += 1 }
    }
    return [(links, "link"), (photos, "photo"), (videos, "video"), (files, "file"), (texts, "text")].filter { $0.0 > 0 }
      .map { "\($0.0) \($0.1)\($0.0 == 1 ? "" : "s")" }.joined(separator: ", ")
  }

  func cancel() { context?.cancelRequest(withError: NSError(domain: "app.perry.share", code: 0)) }

  func send(to destination: Destination, note: String) async {
    guard let container else { return }
    sending = true
    let id = UUID().uuidString
    let folder = container.appendingPathComponent("queue/\(id)", isDirectory: true)
    let files = folder.appendingPathComponent("files", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: files, withIntermediateDirectories: true)
      var links: [String] = [], texts: [String] = [], saved: [[String: String]] = []
      for provider in providers {
        if let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .movie) == true })
            ?? provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true })
            ?? provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .pdf) == true })
            ?? (provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) ? UTType.fileURL.identifier : nil) {
          if let entry = try await Self.copyFile(of: provider, type: type, into: files, index: saved.count) { saved.append(entry) }
        } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier), let url = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
          links.append(url.absoluteString)
        } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), let text = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
          texts.append(text)
        } else if let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true }),
                  let entry = try await Self.copyFile(of: provider, type: type, into: files, index: saved.count) {
          // A video, a document, anything else that is a file.
          saved.append(entry)
        }
      }
      var item: [String: Any] = [
        "id": id, "note": note, "text": texts.joined(separator: "\n"), "links": links, "files": saved, "at": Int(Date().timeIntervalSince1970 * 1000),
      ]
      switch destination {
      case .todo: item["kind"] = "todo"
      case .newChat: item["kind"] = "chat"
      case .chat(let chat): item["kind"] = "chat"; item["chatId"] = chat
      }
      // item.json last: the app takes only a folder that has it, so a share cut off half way is never sent half.
      try JSONSerialization.data(withJSONObject: item).write(to: folder.appendingPathComponent("item.json"), options: .atomic)
      CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(queuedName as CFString), nil, nil, true)
      // The app sends it when it next runs; if it isn't running, this is how the owner finds out it is waiting.
      let content = UNMutableNotificationContent()
      content.title = "Saved for Perry"
      content.body = "Open Perry to send it."
      try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
      context?.completeRequest(returningItems: nil)
    } catch {
      try? FileManager.default.removeItem(at: folder)
      problem = "Couldn't save this for Perry: \(error.localizedDescription)"
      sending = false
    }
  }

  /// The system's temporary file is copied (cloned, on the same volume) to the queue: by reference, whatever its size.
  private static func copyFile(of provider: NSItemProvider, type: String, into folder: URL, index: Int) async throws -> [String: String]? {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type) { url, error in
        guard let url else { return continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
        let name = "\(index)-\(url.lastPathComponent)"
        do {
          try FileManager.default.copyItem(at: url, to: folder.appendingPathComponent(name))
          let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
          continuation.resume(returning: ["name": url.lastPathComponent, "mime": mime, "path": "files/\(name)"])
        } catch { continuation.resume(throwing: error) }
      }
    }
  }
}

struct ShareView: View {
  @ObservedObject var model: ShareModel
  @State private var destination: Destination = .newChat
  @State private var note = ""

  var body: some View {
    NavigationStack {
      Form {
        Section("Sharing") { Text(model.summary.isEmpty ? "Nothing Perry can read" : model.summary) }
        Section("Send to") {
          Picker("Send to", selection: $destination) {
            Label("New chat", systemImage: "square.and.pencil").tag(Destination.newChat)
            Label("Add as to-do", systemImage: "checkmark.circle").tag(Destination.todo)
            ForEach(model.recent, id: \.id) { chat in Label(chat.title.isEmpty ? "Untitled chat" : chat.title, systemImage: "bubble.left").lineLimit(1).tag(Destination.chat(chat.id)) }
          }
          .pickerStyle(.inline).labelsHidden()
        }
        Section("Note") { TextField("Optional note", text: $note, axis: .vertical).lineLimit(1...4) }
        if let problem = model.problem { Section { Text(problem).foregroundStyle(.red) } }
      }
      .navigationTitle("Perry")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { model.cancel() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Send") { Task { await model.send(to: destination, note: note.trimmingCharacters(in: .whitespacesAndNewlines)) } }
            .disabled(model.sending || model.container == nil || model.providers.isEmpty)
        }
      }
    }
  }
}

final class ShareViewController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    let host = UIHostingController(rootView: ShareView(model: ShareModel(context: extensionContext)))
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
  }
}
