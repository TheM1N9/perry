import Foundation
import Security

/// Perry's own words for what went wrong, spoken by Siri or shown by Shortcuts.
enum PerryIntentError: Error, CustomLocalizedStringResourceConvertible {
    case notPaired, offline, outdated, failed(String)

    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .notPaired: return "Perry isn't set up on this iPhone yet. Open the Perry app and pair it with your computer."
        case .offline: return "I can't reach Perry on your computer. Check that it's on and that this iPhone can reach it."
        case .outdated: return "Update Perry on your computer to use this."
        case .failed(let why): return "Perry couldn't do that: \(why)"
        }
    }
}

/// What src/intents/session.ts keeps in the Keychain: the addresses, the key and the server id of the paired Perry.
struct PerrySession: Decodable {
    let urls: [String]
    let key: String
    let serverId: String
}

/// A plain-Swift client for the few calls the intents make. No React Native, no JavaScript: it runs in the app's process
/// when Siri asks, so it must stay small and quick (a probe of every address at once, then one call).
enum PerryClient {
    /// expo-secure-store appends ":no-auth" to the service it is given.
    private static let services = ["perry.intents:no-auth", "perry.intents"]
    private static let account = Data("session".utf8)
    private static let probeTimeout: TimeInterval = 5
    private static let callTimeout: TimeInterval = 15

    static func session() -> PerrySession? {
        for service in services {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
                kSecReturnData as String: true,
                kSecMatchLimit as String: kSecMatchLimitOne,
            ]
            var found: CFTypeRef?
            if SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess,
               let data = found as? Data, let session = try? JSONDecoder().decode(PerrySession.self, from: data) {
                return session
            }
        }
        return nil
    }

    struct Reached {
        let session: PerrySession
        let origin: URL
        /// `phoneRecording` from /api/version: this Perry can record a meeting from the phone.
        let phoneRecording: Bool
    }

    /// Perry never redirects: one that does is a sign-in page on the network, and the key must not follow it.
    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private static let urlSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = callTimeout
        configuration.waitsForConnectivity = false
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()

    /// Plain http to anything but this device or Tailscale (which encrypts what it carries): the key is not sent over it while an
    /// encrypted address is still being asked (src/perry/server.ts `unencrypted`).
    private static func unencrypted(_ origin: URL) -> Bool {
        guard origin.scheme == "http", let host = origin.host?.lowercased() else { return false }
        if host == "localhost" || host == "::1" || host.hasPrefix("127.") || host.hasSuffix(".ts.net") || host.hasPrefix("fd7a:115c:a1e0:") { return false }
        let parts = host.split(separator: ".").compactMap { Int($0) }
        if parts.count == 4, parts[0] == 100, (64..<128).contains(parts[1]) { return false }
        return true
    }

    /// The first address that answers /api/version as the paired server. Every address is asked at once; one that answers
    /// over unencrypted http waits for every encrypted one to answer or fail, as the app does.
    static func reach(using supplied: PerrySession? = nil) async throws -> Reached {
        guard let session = supplied ?? session() else { throw PerryIntentError.notPaired }
        let origins = session.urls.map { URL(string: $0) }
        let found = await withTaskGroup(of: (Int, Reached?).self) { group -> Reached? in
            for (index, origin) in origins.enumerated() {
                guard let origin else { continue }
                group.addTask { (index, await probe(origin, session)) }
            }
            /// nil: not answered yet (an address that cannot be asked counts as answered, with no answer).
            var results: [Reached??] = origins.map { $0 == nil ? .some(nil) : nil }
            for await (index, result) in group {
                results[index] = .some(result)
                var askingEncrypted = false
                for (position, entry) in results.enumerated() {
                    let open = origins[position].map(unencrypted) ?? false
                    guard let answer = entry else { askingEncrypted = askingEncrypted || !open; continue }
                    if let answer, !(open && askingEncrypted) { group.cancelAll(); return answer }
                }
            }
            return nil
        }
        guard let found else { throw PerryIntentError.offline }
        return found
    }

    private static func probe(_ origin: URL, _ session: PerrySession) async -> Reached? {
        var request = URLRequest(url: origin.appendingPathComponent("api/version"), timeoutInterval: probeTimeout)
        request.setValue("application/json", forHTTPHeaderField: "accept")
        guard let (data, response) = try? await urlSession.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let version = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              version["serverId"] as? String == session.serverId else { return nil }
        let features = version["features"] as? [String] ?? []
        let flag = (version["phoneRecording"] as? Int) == 1 || (version["phoneRecording"] as? Bool) == true
        return Reached(session: session, origin: origin, phoneRecording: flag || features.contains("phoneRecording"))
    }

    /// One of Perry's functions (POST /api/backend/call), as the app makes them. Its key goes in the arguments, as the app's calls do.
    static func call(_ path: String, _ args: [String: Any], on reached: Reached) async throws -> Any? {
        var request = URLRequest(url: reached.origin.appendingPathComponent("api/backend/call"), timeoutInterval: callTimeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        var withKey = args
        withKey["key"] = reached.session.key
        request.httpBody = try JSONSerialization.data(withJSONObject: ["path": path, "args": withKey])
        let data: Data, response: URLResponse
        do { (data, response) = try await urlSession.data(for: request) } catch { throw PerryIntentError.offline }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if status == 200, body?["error"] == nil { return body?["value"] }
        let message = body?["error"] as? String ?? "Perry answered \(status)."
        // An older Perry has no such function (the app says the same: src/perry/skew.ts).
        if status == 404, message.range(of: #"\bno (?:public )?(?:function|query|mutation|action) named\b"#, options: [.regularExpression, .caseInsensitive]) != nil {
            throw PerryIntentError.outdated
        }
        if status == 401 || status == 403 { throw PerryIntentError.notPaired }
        throw PerryIntentError.failed(message)
    }
}
