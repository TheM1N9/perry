import AVFAudio
import Foundation
import Speech

// Dictation with Apple's own on-device speech recognition (macOS 26 and later), for server/live-dictation.ts: words
// while they are said, and nothing sent off this computer. A process for each time the owner dictates; macOS keeps
// the model itself warm between them.
//
//   speech status <locale>    prints installed, supported (its model can be downloaded) or unsupported
//   speech install <locale>   downloads Apple's model for the language, printing {"progress": 0…1}, then installed
//   speech listen <locale>    reads a line of JSON {"words": […]}, then 16 kHz mono PCM16 until it closes, and prints
//                             {"draft": "…"} as words are heard, {"final": "…"} once they are settled, {"end": true}

func say(_ value: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
  FileHandle.standardOutput.write(data + Data([10]))
}

func listener(_ locale: Locale) -> DictationTranscriber {
  // Settled at each pause (frequentFinalization), so what was said is never one long draft.
  DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
    reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [])
}

/// What stands between the pipe and the analyzer: PCM16 as it comes, in the format the model wants.
struct Input {
  let from = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
  let to: AVAudioFormat
  let converter: AVAudioConverter?
  var odd = Data()

  init(to: AVAudioFormat) {
    self.to = to
    converter = to == from ? nil : AVAudioConverter(from: from, to: to)
  }

  mutating func take(_ bytes: Data) -> AnalyzerInput? {
    odd.append(bytes)
    let frames = odd.count / 2
    guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: AVAudioFrameCount(frames)) else { return nil }
    buffer.frameLength = AVAudioFrameCount(frames)
    odd.withUnsafeBytes { UnsafeMutableRawPointer(buffer.int16ChannelData![0]).copyMemory(from: $0.baseAddress!, byteCount: frames * 2) }
    odd = odd.count % 2 == 0 ? Data() : Data(odd.suffix(1))
    guard let converter else { return AnalyzerInput(buffer: buffer) }
    guard let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: AVAudioFrameCount(Double(frames) * to.sampleRate / from.sampleRate) + 64) else { return nil }
    var given = false
    converter.convert(to: out, error: nil) { _, status in
      if given { status.pointee = .noDataNow; return nil }
      given = true
      status.pointee = .haveData
      return buffer
    }
    return AnalyzerInput(buffer: out)
  }
}

/// Tells when the speaker has paused. Left to itself the model waits some two seconds for more before it settles the
/// last words; asked at the pause, it settles them at once.
struct Pause {
  /// Quiet for this long after speech is a pause: longer than between words, shorter than anyone waits.
  static let samples = 16_000 * 45 / 100
  var noise: Float = 0.004
  var peak: Float = 0
  var quiet = 0
  var spoke = false
  /// Half a sample, when a read of the pipe ended between its two bytes.
  var odd = Data()

  /// Whether this piece ends a pause's worth of quiet after speech.
  mutating func heard(_ read: Data) -> Bool {
    let all = odd + read
    let bytes = Data(all.prefix(all.count / 2 * 2))
    odd = Data(all.suffix(all.count % 2))
    var paused = false
    bytes.withUnsafeBytes { raw in
      let samples = raw.bindMemory(to: Int16.self)
      // Fiftieths of a second, each loud or quiet: above the room's own noise, and a fair share of how loud the phrase got.
      for start in stride(from: 0, to: samples.count, by: 320) {
        let window = samples[start..<min(start + 320, samples.count)]
        let level = (window.reduce(Float(0)) { $0 + Float($1) * Float($1) } / Float(window.count)).squareRoot() / 32_768
        if level > max(0.006, noise * 2.5, peak * 0.08) {
          spoke = true
          quiet = 0
          peak = max(peak, level)
        } else {
          noise = noise * 0.98 + level * 0.02
          quiet += window.count
          if spoke, quiet >= Pause.samples { paused = true; spoke = false; peak = 0 }
        }
      }
    }
    return paused
  }
}

/// Reading blocks, so it has a thread of its own: words must keep coming out meanwhile.
func pipe() -> AsyncStream<Data> {
  let (chunks, push) = AsyncStream<Data>.makeStream()
  Thread.detachNewThread {
    while true {
      let data = FileHandle.standardInput.availableData
      if data.isEmpty { break }
      push.yield(data)
    }
    push.finish()
  }
  return chunks
}

func listen(_ locale: Locale) async throws {
  let module = listener(locale)
  let results = Task {
    for try await result in module.results {
      let text = String(result.text.characters)
      if !text.isEmpty { say([result.isFinal ? "final" : "draft": text]) }
    }
  }
  let analyzer = SpeechAnalyzer(modules: [module], options: .init(priority: .userInitiated, modelRetention: .lingering))
  let natural = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
  var input = Input(to: await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module], considering: natural) ?? natural)
  let (audio, feed) = AsyncStream<AnalyzerInput>.makeStream()
  var head: Data? = Data()
  var pause = Pause()
  // The words are asked to settle beside the reading, one ask at a time, so sound is never held up.
  let (pauses, ask) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
  let settling = Task { for await _ in pauses { try? await analyzer.finalize(through: nil) } }
  defer { settling.cancel() }
  for await data in pipe() {
    var bytes = data
    if var line = head {
      line.append(data)
      guard let end = line.firstIndex(of: 10) else { head = line; continue }
      head = nil
      let asked = try? JSONSerialization.jsonObject(with: line[line.startIndex..<end]) as? [String: Any]
      if let words = asked?["words"] as? [String], !words.isEmpty {
        let context = AnalysisContext()
        context.contextualStrings = [.general: words]
        try await analyzer.setContext(context)
      }
      try await analyzer.start(inputSequence: audio)
      bytes = Data(line[line.index(after: end)...])
    }
    if let piece = input.take(bytes) { feed.yield(piece) }
    if pause.heard(bytes) { ask.yield() }
  }
  ask.finish()
  feed.finish()
  if head == nil { try await analyzer.finalizeAndFinishThroughEndOfInput() } else { await analyzer.cancelAndFinishNow() }
  try await results.value
  say(["end": true])
}

@main struct Main {
  static func main() async {
    let args = CommandLine.arguments
    guard args.count == 3, let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: args[2])) else {
      say(["status": "unsupported"])
      return
    }
    do {
      switch args[1] {
      case "install":
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [listener(locale)]) {
          let watch = Task { while !Task.isCancelled { say(["progress": request.progress.fractionCompleted]); try await Task.sleep(for: .milliseconds(500)) } }
          defer { watch.cancel() }
          try await request.downloadAndInstall()
        }
        say(["status": "installed"])
      case "listen": try await listen(locale)
      default:
        // On this Mac already (another app's, or another build of this one): asking for it only reserves it, at once.
        if await DictationTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier }) {
          _ = try await AssetInventory.assetInstallationRequest(supporting: [listener(locale)])
        }
        switch await AssetInventory.status(forModules: [listener(locale)]) {
        case .installed: say(["status": "installed"])
        case .unsupported: say(["status": "unsupported"])
        default: say(["status": "supported"])
        }
      }
    } catch {
      say(["error": error.localizedDescription])
      exit(1)
    }
  }
}
