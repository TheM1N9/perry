/**
 * "Reach Perry from anywhere", the phone's end: a port on this phone's own loopback, where each connection becomes one
 * stream of an iroh connection to the paired Perry (server/anywhere-worker.mjs), found by his public key from any network
 * and encrypted to it. The app, Expo's updates and every image then use an ordinary http address.
 *
 * Perry is called only when something connects to the port, and let go when nothing has used it for a while: a phone that
 * reaches him at home or over Tailscale never dials a relay. Nothing is logged.
 *
 * Every call is from an iroh endpoint made for it. Perry answers strangers with silence, and takes a call that comes
 * straight to him only from an address he knows this phone by. An endpoint that remembers his address would call there
 * from a new network, or after he restarted, and never be heard; a new one finds him through a relay.
 *
 * No part of Expo is used here, so the link runs on a Mac as it is (artifacts/anywhere/phone-run.ts).
 */
import Foundation
import IrohLib

struct AnywhereSetup: Codable, Equatable, Sendable {
  /// This phone's iroh key, 32 bytes as hex. Perry knows the phone by its public half.
  var secret: String
  /// Perry's public key.
  var perry: String
  /// Relays to use in place of iroh's public ones.
  var relays: [String]?

  static func newKey() -> (secret: String, id: String) {
    let key = SecretKey.generate()
    return (key.toBytes().map { String(format: "%02x", $0) }.joined(), key.public().description)
  }

  fileprivate var secretBytes: Data {
    let digits = Array(secret)
    return Data(stride(from: 0, to: digits.count - 1, by: 2).compactMap { UInt8(String(digits[$0...$0 + 1]), radix: 16) })
  }
}

/// The port and what answers there. `port` is the first of `ports` nobody else has.
final class AnywhereLink: @unchecked Sendable {
  let setup: AnywhereSetup
  private let caller: AnywhereCaller
  private var listener: LoopbackListener
  var port: UInt16 { listener.port }

  init(_ setup: AnywhereSetup, ports: [UInt16]) throws {
    self.setup = setup
    let caller = AnywhereCaller(setup)
    self.caller = caller
    listener = try LoopbackListener(ports) { socket in Task { await caller.carry(socket) } }
  }

  /// The port again, after iOS stopped the app and may have taken it away. The same one unless another app has it by now.
  func reopen(ports: [UInt16]) throws {
    let caller = caller
    listener.close()
    listener = try LoopbackListener([port] + ports) { socket in Task { await caller.carry(socket) } }
  }

  /// Lets go of a connection that can't have lasted; the next request makes another.
  func hangUp() { Task { await caller.hangUp() } }
  func close() { listener.close(); Task { await caller.end() } }
  /// `path`: "direct", "relayed", or nil while not connected; never an address. `removed`: Perry said this phone was.
  func status() async -> (path: String?, removed: Bool) { await (caller.path(), caller.removed) }
}

/// The connection to Perry, made by the first request that needs it and shared by all.
actor AnywhereCaller {
  /// Both ends say it; the worker's is the same.
  private static let alpn = Data("perry/phone/1".utf8)
  /// A call nobody answers is given up, so the next request makes a new one.
  private static let dialLimit = Duration.seconds(10)
  /// Nothing at all back from Perry's end for this long after something was sent: the path is dead.
  private static let silence = Duration.seconds(3)
  /// A path with nothing to carry is asked whether it still works after this long.
  private static let quiet = Duration.seconds(5)
  /// Unused for this long, the connection and its relay are let go.
  private static let idle = Duration.seconds(30)

  private final class Line {
    let endpoint: Endpoint
    let connection: Connection
    var streams = 0
    var usedAt = ContinuousClock.now
    /// When something was first sent that Perry's end hasn't been heard since.
    var askedAt: ContinuousClock.Instant?
    init(_ endpoint: Endpoint, _ connection: Connection) { self.endpoint = endpoint; self.connection = connection }
  }

  private let setup: AnywhereSetup
  private var line: Line?
  private var dialling: Task<Void, Error>?
  private var ended = false
  private(set) var removed = false

  init(_ setup: AnywhereSetup) { self.setup = setup }

  func path() -> String? {
    guard let line, line.connection.closeReason() == nil, let used = line.connection.paths().first(where: { $0.isSelected }) else { return nil }
    return used.isRelay ? "relayed" : "direct"
  }

  func hangUp() { if let line { letGo(line) } }
  func end() { ended = true; hangUp() }

  private func live() async throws -> Line {
    while !ended {
      if let line, line.connection.closeReason() == nil { return line }
      hangUp()
      if dialling == nil { dialling = Task { defer { dialling = nil }; try await dial() } }
      try await dialling?.value
    }
    throw CancellationError()
  }

  private func dial() async throws {
    let relays = try setup.relays.map { try RelayMode.customFromUrls(urls: $0) }
    let endpoint = try await Endpoint.bind(options: EndpointOptions(preset: presetN0(), secretKey: setup.secretBytes, relayMode: relays))
    // Closing the endpoint is what ends a dial under way.
    let limit = Task { try await Task.sleep(for: Self.dialLimit); try await endpoint.close() }
    defer { limit.cancel() }
    do {
      let made = Line(endpoint, try await endpoint.connect(addr: EndpointAddr(id: EndpointId.fromString(s: setup.perry), relayUrl: nil, addresses: []), alpn: Self.alpn))
      if ended { throw CancellationError() }
      line = made
      Task { await watch(made) }
    } catch {
      Task { try? await endpoint.close() }
      throw error
    }
  }

  private func letGo(_ old: Line) {
    if line === old { line = nil }
    // Said by Perry himself, whose key the connection was made to.
    if old.connection.closeReason()?.contains("removed") == true { removed = true }
    try? old.connection.close(errorCode: 0, reason: Data())
    let endpoint = old.endpoint
    Task { try? await endpoint.close() }
  }

  /**
   * Until the line is closed, dead or unused. Dead is not slow: whatever this phone sends, Perry's end acknowledges at
   * once, however long his answer takes. Only when even that stays away is the line let go, long before iroh would.
   */
  private func watch(_ line: Line) async {
    var received: Int64 = -1
    var heardAt = ContinuousClock.now
    var lookedAt = heardAt
    while line.connection.closeReason() == nil {
      try? await Task.sleep(for: .milliseconds(500))
      let now = ContinuousClock.now
      let count = line.connection.stats().udpRxDatagrams
      // The app itself was stopped for a while: what came meanwhile is read only now.
      let stopped = now - lookedAt > .seconds(2)
      if count != received || stopped {
        received = count
        heardAt = now
        // What was sent since the last look may be newer than what was heard.
        if stopped || line.askedAt.map({ $0 < lookedAt }) == true { line.askedAt = nil }
      }
      lookedAt = now
      if line.streams == 0 {
        if now - line.usedAt > Self.idle { break }
        line.askedAt = nil
        continue
      }
      if line.askedAt == nil, now - heardAt > Self.quiet { line.askedAt = now }
      guard let askedAt = line.askedAt else { continue }
      if now - askedAt > Self.silence, now - heardAt > Self.silence { break }
      // One byte nobody reads, for its acknowledgement.
      if now - heardAt > .seconds(1) { try? line.connection.sendDatagram(data: Data([0])) }
    }
    letGo(line)
  }

  /// One connection of the app's, for as long as either end wants it.
  func carry(_ socket: LoopbackSocket) async {
    guard let line = try? await live() else { return socket.cut() }
    // Counted before the stream is opened, so the idle watcher doesn't let go of the line meanwhile.
    line.streams += 1
    defer { line.streams -= 1; line.usedAt = .now }
    guard let stream = try? await line.connection.openBi() else { return socket.cut() }
    let (send, recv) = (stream.send(), stream.recv())
    let up = Task {
      var stopped = false
      while let bytes = await socket.read() {
        // Perry may stop an upload and still be answering: the rest of it is dropped, and the answer read to its end.
        if stopped { continue }
        if line.askedAt == nil { line.askedAt = .now }
        do { try await send.writeAll(buf: bytes) } catch { stopped = true }
      }
      // The app is done with it, or left: Perry's end is told, and lets go of what it was doing.
      try? await send.reset(errorCode: 0)
    }
    var whole = false
    while let bytes = try? await recv.read(sizeLimit: 65_536) {
      if bytes.isEmpty { whole = true; break }
      if !(await socket.write(bytes)) { break }
    }
    if whole {
      socket.finish()
      // Closed with some of an upload unread, the answer would be lost with it.
      let limit = Task { try await Task.sleep(for: .seconds(10)); socket.cut() }
      await up.value
      limit.cancel()
      socket.close()
    } else {
      // Half an answer ends as a broken connection, never as a whole one.
      socket.cut()
      await up.value
    }
  }
}

/// A TCP port on 127.0.0.1, the first of `ports` that is free. Open when made: who connects at once only waits.
final class LoopbackListener: Sendable {
  let port: UInt16
  private let source: DispatchSourceRead
  private let closed = DispatchSemaphore(value: 0)

  init(_ ports: [UInt16], _ take: @escaping @Sendable (LoopbackSocket) -> Void) throws {
    var found: (fd: Int32, port: UInt16)?
    var why = EADDRINUSE
    for port in ports {
      let fd = socket(AF_INET, SOCK_STREAM, 0)
      guard fd >= 0 else { why = errno; break }
      // Past this app's own connections from a moment ago, never beside another app (that would be SO_REUSEPORT).
      var yes: Int32 = 1
      setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
      var address = sockaddr_in()
      address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
      address.sin_family = sa_family_t(AF_INET)
      address.sin_port = port.bigEndian
      address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
      let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
      if bound == 0, listen(fd, 64) == 0 { found = (fd, port); break }
      why = errno
      Darwin.close(fd)
    }
    guard let (fd, port) = found else { throw POSIXError(POSIXErrorCode(rawValue: why) ?? .EADDRINUSE) }
    self.port = port
    _ = fcntl(fd, F_SETFL, O_NONBLOCK)
    source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: DispatchQueue(label: "app.perry.anywhere"))
    source.setEventHandler {
      while true {
        let accepted = accept(fd, nil, nil)
        guard accepted >= 0 else { break }
        take(LoopbackSocket(accepted))
      }
    }
    source.setCancelHandler { [closed] in Darwin.close(fd); closed.signal() }
    source.resume()
  }

  /// Once it returns, the port is free.
  func close() { source.cancel(); closed.wait(); closed.signal() }
}

/// One accepted connection. One reader and one writer at a time; `close` or `cut` once, after which only `read` may still run.
final class LoopbackSocket: @unchecked Sendable {
  private let fd: Int32
  private let queue = DispatchQueue(label: "app.perry.anywhere.socket")
  private let lock = NSLock()
  private var cutOff = false

  init(_ fd: Int32) {
    self.fd = fd
    _ = fcntl(fd, F_SETFL, O_NONBLOCK)
    var yes: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, socklen_t(MemoryLayout<Int32>.size))
  }

  /// The descriptor lives as long as anything that uses it.
  deinit { Darwin.close(fd) }

  private func ready(_ source: DispatchSourceProtocol) async {
    await withCheckedContinuation { (next: CheckedContinuation<Void, Never>) in
      source.setEventHandler { source.cancel() }
      source.setCancelHandler { next.resume() }
      source.resume()
    }
  }

  /// What has come, as soon as there is any; nil when the other end closed or broke off.
  func read() async -> Data? {
    var bytes = [UInt8](repeating: 0, count: 65_536)
    while true {
      let count = Darwin.read(fd, &bytes, bytes.count)
      if count > 0 { return Data(bytes[..<count]) }
      if count == 0 { return nil }
      if errno == EAGAIN { await ready(DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)) } else if errno != EINTR { return nil }
    }
  }

  /// Returns once all of it is handed over, so what isn't read yet waits at its source. False when nobody is there.
  func write(_ data: Data) async -> Bool {
    var rest = data[...]
    while !rest.isEmpty {
      let count = rest.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
      if count > 0 { rest = rest.dropFirst(count) } else if errno == EAGAIN { await ready(DispatchSource.makeWriteSource(fileDescriptor: fd, queue: queue)) } else if errno != EINTR { return false }
    }
    return true
  }

  /// No more will be written: the other end reads to here and sees the end.
  func finish() { shutdown(fd, SHUT_WR) }

  func close() { shutdown(fd, SHUT_RDWR) }

  /// Ends it as broken: a reset once nothing uses it, not an end.
  func cut() {
    lock.lock()
    defer { lock.unlock() }
    if cutOff { return }
    cutOff = true
    var now = linger(l_onoff: 1, l_linger: 0)
    setsockopt(fd, SOL_SOCKET, SO_LINGER, &now, socklen_t(MemoryLayout<linger>.size))
    shutdown(fd, SHUT_RD)
  }
}
