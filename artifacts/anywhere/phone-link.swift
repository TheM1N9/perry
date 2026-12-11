/**
 * The phone's link (mobile/modules/perry-anywhere/ios/AnywhereLink.swift) as a program on a Mac, for phone-run.ts: what the
 * app's native module offers, one JSON line each way. Ends when its input does.
 */
import Foundation

struct Ask: Decodable { var n: Int; var what: String; var secret: String?; var perry: String?; var relays: [String]?; var ports: [UInt16]? }
struct Said: Encodable { var n: Int; var port: UInt16?; var secret: String?; var id: String?; var path: String?; var removed: Bool?; var error: String? }

setvbuf(stdout, nil, _IOLBF, 0)
var link: AnywhereLink?
while let text = readLine() {
  let ask = try JSONDecoder().decode(Ask.self, from: Data(text.utf8))
  var said = Said(n: ask.n)
  do {
    switch ask.what {
    case "newKey": (said.secret, said.id) = AnywhereSetup.newKey()
    case "start":
      let setup = AnywhereSetup(secret: ask.secret!, perry: ask.perry!, relays: ask.relays)
      if link?.setup != setup { link?.close(); link = nil; link = try AnywhereLink(setup, ports: ask.ports!) }
      said.port = link!.port
    case "reopen": try link!.reopen(ports: ask.ports!); said.port = link!.port
    case "hangUp": link!.hangUp()
    case "stop": link?.close(); link = nil
    case "status": if let status = await link?.status() { (said.path, said.removed) = status } else { said.removed = false }
    default: fatalError(ask.what)
    }
  } catch { said.error = "\(error)" }
  print(String(decoding: try JSONEncoder().encode(said), as: UTF8.self))
}
