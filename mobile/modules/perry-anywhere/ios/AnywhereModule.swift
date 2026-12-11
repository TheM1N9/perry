/** AnywhereLink for the app (src/perry/anywhere.ts), and for Expo's updates before any of the app's code runs. */
import ExpoModulesCore
import Security
import UIKit

public final class AnywhereModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PerryAnywhere")
    AsyncFunction("newKey") { () -> [String: String] in
      let key = AnywhereSetup.newKey()
      return ["secret": key.secret, "id": key.id]
    }
    AsyncFunction("start") { (secret: String, perry: String, relays: [String]?) throws -> Int in
      Int(try Anywhere.shared.start(AnywhereSetup(secret: secret, perry: perry, relays: relays)))
    }
    AsyncFunction("stop") { Anywhere.shared.stop() }
    AsyncFunction("status") { () async -> [String: Any?] in
      let status = await Anywhere.shared.status()
      return ["path": status.path, "removed": status.removed]
    }
  }
}

/**
 * expo-updates looks for an update as the first screen is made, right after this, at the address the app last gave it. When
 * that is the port here, it must be open by then, whatever state the app's own code is in: a fix for an app that no longer
 * starts comes this way too.
 */
public final class AnywhereAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    Anywhere.shared.launched()
    return true
  }
}

/// The app's one link. Its setup is kept to open it at the next launch.
private final class Anywhere: @unchecked Sendable {
  static let shared = Anywhere()

  /**
   * Always the first, unless another app on this phone has it; then the next. The one in use is kept and tried first from
   * then on, because it is in the address expo-updates was given. Below the ports iOS hands out by itself.
   */
  private static let ports: [UInt16] = Array(47_377...47_386)
  /// Away for longer than this, iOS has stopped the app, and the connection can't have lasted.
  private static let suspended: TimeInterval = 10

  private struct Kept: Codable, Equatable {
    var setup: AnywhereSetup
    var port: UInt16
  }

  private let lock = NSLock()
  private var link: AnywhereLink?
  private var leftAt: Date?

  private init() {
    // For as long as the app runs.
    let center = NotificationCenter.default
    center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [unowned self] _ in lock.withLock { leftAt = Date() } }
    center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [unowned self] _ in lock.withLock { back() } }
  }

  func launched() {
    lock.withLock {
      guard link == nil, let kept = Self.read() else { return }
      try? open(kept.setup)
    }
  }

  func start(_ setup: AnywhereSetup) throws -> UInt16 {
    try lock.withLock {
      if link?.setup != setup { try open(setup) }
      return link!.port
    }
  }

  func stop() {
    lock.withLock {
      link?.close()
      link = nil
      Self.write(nil)
    }
  }

  func status() async -> (path: String?, removed: Bool) {
    await lock.withLock { link }?.status() ?? (nil, false)
  }

  private func open(_ setup: AnywhereSetup) throws {
    link?.close()
    link = nil
    let kept = Self.read()
    let opened = try AnywhereLink(setup, ports: (kept.map { [$0.port] } ?? []) + Self.ports)
    link = opened
    if kept != Kept(setup: setup, port: opened.port) { Self.write(Kept(setup: setup, port: opened.port)) }
  }

  /// Before the app's own code runs again: iOS may have taken the port away while the app was stopped.
  private func back() {
    guard let link else { return }
    let before = link.port
    do {
      try link.reopen(ports: Self.ports)
    } catch {
      // No port at all: the app asks for one again.
      link.close()
      self.link = nil
      return
    }
    if link.port != before { Self.write(Kept(setup: link.setup, port: link.port)) }
    if let leftAt, Date().timeIntervalSince(leftAt) > Self.suspended { link.hangUp() }
    leftAt = nil
  }

  // In the Keychain, on this phone alone: in no backup, and read before the app's code only once the phone was unlocked.
  private static let item: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "app.perry.anywhere", kSecAttrAccount: "setup"]

  private static func read() -> Kept? {
    var found: CFTypeRef?
    guard SecItemCopyMatching(item.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return try? JSONDecoder().decode(Kept.self, from: data)
  }

  private static func write(_ kept: Kept?) {
    SecItemDelete(item as CFDictionary)
    guard let kept, let data = try? JSONEncoder().encode(kept) else { return }
    SecItemAdd(item.merging([kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
  }
}
