import ReplayKit
import CoreImage
import Security

/// The App Group keychain item is accessible only while unlocked and can only answer frame requests.
private struct Broadcast: Decodable {
  let device: String
  let key: String
  let urls: [String]
  let serverId: String

  static func read() -> Broadcast? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "PerryAppGroup") as? String else { return nil }
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccessGroup as String: group,
      kSecAttrService as String: "perry.broadcast:no-auth",
      kSecAttrAccount as String: Data("frame".utf8),
      kSecReturnData as String: true,
    ]
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    return try? JSONDecoder().decode(Self.self, from: data)
  }
}

final class SampleHandler: RPBroadcastSampleHandler {
  private let lock = NSLock()
  private var next = 0.0
  private var task: Task<Void, Never>?
  private var latest: CGImage?
  private let context = CIContext(options: [.cacheIntermediates: false])

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) { start() }
  override func broadcastResumed() { start() }
  override func broadcastPaused() { stop() }
  override func broadcastFinished() { stop() }

  private func stop() {
    lock.withLock {
      task?.cancel()
      task = nil
      latest = nil
    }
  }

  // A still screen may produce no new samples. Poll independently and encode only on request.
  private func start() {
    lock.withLock {
      guard task == nil else { return }
      next = 0
      task = Task { [weak self] in
        do {
          guard let access = Broadcast.read() else { throw PerryIntentError.notPaired }
          let session = PerrySession(urls: access.urls, key: access.key, serverId: access.serverId)
          var cached: PerryClient.Reached?
          var backoff: UInt64 = 1
          while !Task.isCancelled {
            guard Broadcast.read()?.key == access.key else { throw PerryIntentError.notPaired }
            do {
              if cached == nil { cached = try await PerryClient.reach(using: session) }
              guard let server = cached, let self else { return }
              try Task.checkCancellation()
              try await self.poll(server, access: access)
              backoff = 1
            } catch PerryIntentError.offline, PerryIntentError.failed {
              // A network switch can invalidate the address. Rediscover it and ask for a fresh request.
              cached = nil
              backoff = min(8, backoff * 2)
            }
            try await Task.sleep(nanoseconds: backoff * 1_000_000_000)
          }
        } catch {
          guard !Task.isCancelled else { return }
          self?.finishBroadcastWithError(NSError(domain: "app.perry.broadcast", code: 1, userInfo: [
            NSLocalizedDescriptionKey: "Sharing stopped. Check Phone access and your connection in Perry."
          ]))
        }
      }
    }
  }

  private func poll(_ server: PerryClient.Reached, access: Broadcast) async throws {
    let request = try await PerryClient.call("phoneUse:frame", ["device": access.device], on: server)
    try Task.checkCancellation()
    guard let id = request as? String, let frame = lock.withLock({ latest }),
          let jpeg = UIImage(cgImage: frame).jpegData(compressionQuality: 0.72), jpeg.count <= 1_125_000 else { return }
    try Task.checkCancellation()
    guard Broadcast.read()?.key == access.key else { throw PerryIntentError.notPaired }
    _ = try await PerryClient.call("phoneUse:frame", [
      "device": access.device, "id": id, "jpeg": jpeg.base64EncodedString()
    ], on: server)
  }

  // Never keep the ReplayKit buffer after the callback. Keep one downscaled image, no audio or history.
  override func processSampleBuffer(_ sample: CMSampleBuffer, with kind: RPSampleBufferType) {
    guard kind == .video else { return }
    lock.withLock {
      let now = ProcessInfo.processInfo.systemUptime
      guard task != nil, now >= next, let pixels = CMSampleBufferGetImageBuffer(sample) else { return }
      next = now + 1
      let orientation = CMGetAttachment(sample, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber
      let image = CIImage(cvPixelBuffer: pixels).oriented(forExifOrientation: orientation?.int32Value ?? 1)
      let ratio = min(1, 1280 / max(image.extent.width, image.extent.height))
      let scaled = image.transformed(by: CGAffineTransform(scaleX: ratio, y: ratio))
      latest = context.createCGImage(scaled, from: scaled.extent)
    }
  }
}
