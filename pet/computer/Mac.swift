import AppKit
import ApplicationServices
import ScreenCaptureKit

struct Region: Decodable {
    let x, y, width, height: Int
}

struct Request: Decodable {
    var region: Region?
    let action: String
    var app, which, text, key, button: String?
    var x, y, lines, frames: Int?
}

struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

typealias Object = [String: Any]

func matches(_ app: NSRunningApplication, _ name: String) -> Bool {
    [app.localizedName, app.bundleIdentifier].compactMap { $0 }.contains { $0.caseInsensitiveCompare(name) == .orderedSame }
}

func describe(_ app: NSRunningApplication) -> String {
    app.bundleIdentifier ?? app.localizedName ?? "Unknown"
}

func bounds(_ rect: CGRect) -> Object {
    ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
}

func attr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    AXUIElementCopyAttributeValue(element, name as CFString, &result)
    return result
}

func readUI(_ app: NSRunningApplication) -> Object {
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 0.3)
    let focused = attr(root, kAXFocusedUIElementAttribute)
    var nodes: [Object] = []
    var budget = 24000
    let end = ProcessInfo.processInfo.systemUptime + 5
    func visit(_ node: AXUIElement, _ depth: Int) {
        if nodes.count >= 250 || depth > 12 || budget <= 0 || ProcessInfo.processInfo.systemUptime >= end { return }
        guard let role = attr(node, kAXRoleAttribute) as? String else { return }
        var item: Object = ["depth": depth, "role": role]
        if let focused, CFEqual(node, focused) { item["focused"] = true }
        let secure = attr(node, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
        if !secure {
            for (key, attribute) in [("title", kAXTitleAttribute), ("label", kAXDescriptionAttribute), ("value", kAXValueAttribute)] {
                if let text = attr(node, attribute) as? String, !text.isEmpty {
                    let value = String(text.prefix(300))
                    budget -= value.utf8.count
                    item[key] = value
                }
            }
        }
        var frame = CGRect.zero
        if let pos = attr(node, kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
           let size = attr(node, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID(),
           AXValueGetValue(pos as! AXValue, .cgPoint, &frame.origin),
           AXValueGetValue(size as! AXValue, .cgSize, &frame.size) {
            item["bounds"] = bounds(frame)
        }
        nodes.append(item)
        if secure { return }
        var children: CFArray?
        AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, 250, &children)
        for child in children as? [AXUIElement] ?? [] { visit(child, depth + 1) }
    }
    if let window = attr(root, kAXFocusedWindowAttribute) ?? attr(root, kAXMainWindowAttribute),
       CFGetTypeID(window) == AXUIElementGetTypeID() {
        visit(window as! AXUIElement, 0)
    } else { visit(root, 0) }
    return ["app": describe(app), "appName": app.localizedName ?? describe(app), "nodes": nodes]
}

@available(macOS 14.0, *)
func picture(_ filter: SCContentFilter, frame: CGRect, app: String?, region: Region?) async throws -> Object {
    let config = SCStreamConfiguration()
    let scale = region == nil ? min(1, 1280 / max(frame.width, frame.height)) : CGFloat(filter.pointPixelScale)
    config.width = max(1, Int(frame.width * scale))
    config.height = max(1, Int(frame.height * scale))
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    var cg = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    let dx = frame.width / CGFloat(cg.width), dy = frame.height / CGFloat(cg.height)
    var area = frame
    if let region {
        let rect = CGRect(x: region.x, y: region.y, width: region.width, height: region.height)
        let pixels = CGRect(x: (rect.minX - frame.minX) / dx, y: (rect.minY - frame.minY) / dy,
                            width: rect.width / dx, height: rect.height / dy).integral
        guard frame.contains(rect), let crop = cg.cropping(to: pixels) else { throw Failure("Region outside the captured window.") }
        cg = crop
        area = CGRect(x: frame.minX + pixels.minX * dx, y: frame.minY + pixels.minY * dy,
                      width: CGFloat(cg.width) * dx, height: CGFloat(cg.height) * dy)
    }
    guard let jpeg = NSBitmapImageRep(cgImage: cg).representation(using: .jpeg, properties: [.compressionFactor: 0.7]) else {
        throw Failure("Could not encode the screenshot.")
    }
    var result: Object = ["bounds": bounds(area), "width": cg.width, "height": cg.height,
                          "pointsPerPixel": ["x": dx, "y": dy], "image": jpeg.base64EncodedString(), "jpeg": true]
    result["app"] = app
    return result
}

@available(macOS 14.0, *)
func screenshot(_ target: NSRunningApplication?, region: Region? = nil) async throws -> Object {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    if let app = target {
        guard app.processIdentifier != getppid() else { throw Failure("Select a window other than Perry.") }
        // SCShareableContent does not promise front-to-back order. Match the app's frontmost visible window.
        let windows = content.windows.filter { $0.owningApplication?.processID == app.processIdentifier && $0.windowLayer == 0 && !$0.frame.isEmpty }
        let order = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        let ids = order?.compactMap { $0[kCGWindowNumber as String] as? CGWindowID } ?? []
        guard let window = ids.lazy.compactMap({ id in windows.first { $0.windowID == id } }).first else {
            throw Failure("This app has no visible window.")
        }
        return try await picture(SCContentFilter(desktopIndependentWindow: window), frame: window.frame, app: describe(app), region: region)
    }
    guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) else { throw Failure("No main display.") }
    // Exclude the whole pet process, including hints created mid-capture.
    let pet = content.applications.filter { $0.processID == getppid() }
    let filter = SCContentFilter(display: display, excludingApplications: pet, exceptingWindows: [])
    return try await picture(filter, frame: display.frame, app: NSWorkspace.shared.frontmostApplication.map(describe), region: region)
}

// US physical key codes for shortcuts. Literal text uses Unicode, independent of keyboard layout.
let keys: [String: CGKeyCode] = [
    "a":0,"s":1,"d":2,"f":3,"h":4,"g":5,"z":6,"x":7,"c":8,"v":9,"b":11,"q":12,"w":13,
    "e":14,"r":15,"y":16,"t":17,"1":18,"2":19,"3":20,"4":21,"6":22,"5":23,"9":25,"7":26,
    "8":28,"0":29,"o":31,"u":32,"i":34,"p":35,"enter":36,"l":37,"j":38,"k":40,"n":45,"m":46,
    "tab":48,"space":49,"backspace":51,"escape":53,"home":115,"pageup":116,"delete":117,
    "end":119,"pagedown":121,"left":123,"right":124,"down":125,"up":126
]

// Construct complete pairs before delivery. Tests consume the events in-process and never link the posting path.
func input(_ request: Request, deliver: ([CGEvent]) throws -> Void) throws {
    func stroke(_ code: CGKeyCode, _ flags: CGEventFlags, _ chars: [UniChar] = []) throws {
        let events = try [true, false].map { down -> CGEvent in
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { throw Failure("Could not make a key event.") }
            event.flags = flags
            if !chars.isEmpty { event.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars) }
            return event
        }
        try deliver(events)
    }
    if request.action == "type", let text = request.text {
        for character in text {
            let chars = Array(String(character).utf16)
            guard chars.count <= 20 else { throw Failure("Unsupported character.") }
            try stroke(0, [], chars)
        }
    } else if request.action == "key", let key = request.key {
        var parts = key.lowercased().split(separator: "+")
        guard let last = parts.popLast(), let code = keys[String(last)] else { throw Failure("Unknown key.") }
        var flags: CGEventFlags = []
        for part in parts {
            switch part {
            case "cmd": flags.insert(.maskCommand)
            case "ctrl": flags.insert(.maskControl)
            case "shift": flags.insert(.maskShift)
            case "alt": flags.insert(.maskAlternate)
            default: throw Failure("Unknown modifier.")
            }
        }
        try stroke(code, flags)
    } else if let x = request.x, let y = request.y {
        let point = CGPoint(x: x, y: y)
        if request.action == "click" {
            let right = request.button == "right"
            guard let down = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseDown : .leftMouseDown, mouseCursorPosition: point, mouseButton: right ? .right : .left),
                  let up = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseUp : .leftMouseUp, mouseCursorPosition: point, mouseButton: right ? .right : .left) else { throw Failure("Could not make a click.") }
            for event in [down, up] { event.setIntegerValueField(.mouseEventClickState, value: 1) }
            try deliver([down, up])
        } else if request.action == "scroll", let lines = request.lines,
                  let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: -Int32(lines), wheel2: 0, wheel3: 0) {
            event.location = point
            try deliver([event])
        } else { throw Failure("Invalid pointer action.") }
    } else { throw Failure("Invalid input.") }
}

#if !PERRY_FIXTURE
// Listen without swallowing or recording input. Only one-byte signals cross
// the pipe. The parent keeps stdin open for the lifetime of the turn.
private let perryTag: Int64 = 0x5045525259

private struct Hint: Decodable {
    let app: String
    let x, y, width, height: CGFloat
    var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
}

// Window metadata only. Do not activate an app or read titles, controls
// or pixels to keep a hint in place. Invalidate on move, resize or cover.
private struct Target: Equatable {
    let id: CGWindowID
    let frame: CGRect

    static func current(_ hint: Hint, at click: CGPoint? = nil) -> Target? {
        guard let app = NSWorkspace.shared.frontmostApplication, matches(app, hint.app),
              app.processIdentifier != getppid(),
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [Object]
        else { return nil }
        let center = CGPoint(x: hint.rect.midX, y: hint.rect.midY)
        for w in list where w[kCGWindowLayer as String] as? Int == 0 {
            guard let raw = w[kCGWindowBounds as String] as? [String: Any],
                  let frame = CGRect(dictionaryRepresentation: raw as CFDictionary),
                  frame.contains(center) || click.map(frame.contains) == true else { continue }
            guard w[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier,
                  let id = w[kCGWindowNumber as String] as? CGWindowID,
                  frame.contains(center), click.map(frame.contains) != false else { return nil }
            return Target(id: id, frame: frame)
        }
        return nil
    }
}

private final class Pointing {
    let hint: Hint
    let window: Target

    init?() {
        guard let line = readLine(), let decoded = try? JSONDecoder().decode(Hint.self, from: Data(line.utf8)),
              let current = Target.current(decoded) else { return nil }
        hint = decoded
        window = current
    }
}

private func watch(pointing: Bool) {
    // Use a passive tap with existing Input Monitoring. Otherwise use the same
    // Accessibility-authorized tap as the pet's voice shortcut, passing every
    // event through unchanged. Never request another permission here.
    guard AXIsProcessTrusted() else { return }
    let guide = pointing ? Pointing() : nil
    if pointing && guide == nil {
        FileHandle.standardOutput.write(Data([87])) // W: wrong window
        return
    }
    let options: CGEventTapOptions = CGPreflightListenEventAccess() ? .listenOnly : .defaultTap
    guard fcntl(STDOUT_FILENO, F_SETFL, O_NONBLOCK) != -1 else { return }
    let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown,
                                .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
                                .scrollWheel, .keyDown, .flagsChanged]
    let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    let context = guide.map { Unmanaged.passUnretained($0).toOpaque() }
    defer { withExtendedLifetime(guide) {} }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
        options: options, eventsOfInterest: mask, callback: { _, type, event, context in
            if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                CFRunLoopStop(CFRunLoopGetCurrent())
            } else if event.getIntegerValueField(.eventSourceUserData) != perryTag {
                var byte: UInt8
                if let context {
                    let guide = Unmanaged<Pointing>.fromOpaque(context).takeUnretainedValue()
                    if type == .mouseMoved { return Unmanaged.passUnretained(event) }
                    if type == .leftMouseDown {
                        if !guide.hint.rect.contains(event.location) { byte = 88 } // X: miss
                        else { byte = Target.current(guide.hint, at: event.location) == guide.window ? 67 : 73 }
                    } else { byte = 73 } // Scroll, drag or key dismisses the hint.
                } else {
                    let escape = type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == 53
                        && event.getIntegerValueField(.keyboardEventAutorepeat) == 0
                    byte = escape ? 69 : (type == .mouseMoved ? 77 : 73) // E, M or I
                }
                if write(STDOUT_FILENO, &byte, 1) != 1 { CFRunLoopStop(CFRunLoopGetCurrent()) }
            }
            return Unmanaged.passUnretained(event)
        }, userInfo: context) else { return }
    let loop = CFRunLoopGetCurrent()
    let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
    CFRunLoopAddSource(loop, source, .commonModes)
    var timer: Timer?
    if let guide {
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
            if Target.current(guide.hint) != guide.window { CFRunLoopStop(loop) }
        }
    }
    FileHandle.standardInput.readabilityHandler = { pipe in
        if pipe.availableData.isEmpty { CFRunLoopStop(loop) }
    }
    defer {
        timer?.invalidate()
        FileHandle.standardInput.readabilityHandler = nil
        CFRunLoopRemoveSource(loop, source, .commonModes)
        CFMachPortInvalidate(tap)
    }
    FileHandle.standardOutput.write(Data([82])) // ready
    CFRunLoopRun()
}

@main
struct Computer {
    @MainActor static func activate(_ app: NSRunningApplication) async throws {
        let failure = Failure("Could not activate the app. Bring it to the front and try again.")
        if app.isActive { return }
        guard app.activate(options: []) else { throw failure }
        for _ in 0..<30 {
            try await Task.sleep(nanoseconds: 50_000_000)
            if app.isActive { return }
            if app.isTerminated { break }
        }
        throw failure
    }

    @MainActor static func perform(_ r: Request) async throws -> Object {
        let workspace = NSWorkspace.shared
        let named = r.app.flatMap { name in workspace.runningApplications.first { matches($0, name) } }
        if r.action == "open_app", let name = r.app {
            let running: NSRunningApplication
            if let named {
                try await activate(named)
                running = named
            }
            else {
                let urls = ["/Applications", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
                    .map { URL(fileURLWithPath: $0).appendingPathComponent(name + ".app") }
                guard let url = workspace.urlForApplication(withBundleIdentifier: name) ?? urls.first(where: { FileManager.default.fileExists(atPath: $0.path) }) else { throw Failure("App not found.") }
                running = try await workspace.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
            }
            return ["app": describe(running)]
        }
        let target = r.app == nil ? workspace.frontmostApplication : named
        if r.action == "screenshot" {
            guard #available(macOS 14.0, *) else { throw Failure("Desktop screenshots require macOS 14 or later.") }
            if r.which == "screen" && r.app == nil { return try await screenshot(nil, region: r.region) }
            guard let target, target.processIdentifier != getppid() else { throw Failure("Select a visible app window other than Perry.") }
            return try await screenshot(target, region: r.region)
        }
        guard let app = target, app.processIdentifier != getppid() else { throw Failure("Select a running app other than Perry.") }
        if r.action == "read_ui" {
            let data = readUI(app)
            guard let nodes = data["nodes"] as? [Object], !nodes.isEmpty else { throw Failure("No accessible controls. Check Accessibility in System Settings.") }
            return data
        }
        guard r.app != nil, AXIsProcessTrusted() else { throw Failure("Enable Accessibility for Perry in System Settings.") }
        try await activate(app)
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.3)
        let pid = app.processIdentifier
        if let x = r.x, let y = r.y {
            func checkTarget() throws {
                var hit: AXUIElement?
                var owner: pid_t = 0
                AXUIElementCopyElementAtPosition(system, Float(x), Float(y), &hit)
                guard let hit, AXUIElementGetPid(hit, &owner) == .success, owner == pid else { throw Failure("The point is outside the requested app. Check the screen again.") }
            }
            try checkTarget()
            if let frames = r.frames, frames > 0, let start = CGEvent(source: nil)?.location {
                for i in 1...frames {
                    let t = CGFloat(i) / CGFloat(frames)
                    let point = CGPoint(x: start.x + (CGFloat(x) - start.x) * t, y: start.y + (CGFloat(y) - start.y) * t)
                    guard getppid() != 1, app.isActive, let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) else { throw Failure("Pointer movement interrupted.") }
                    move.setIntegerValueField(.eventSourceUserData, value: perryTag)
                    move.post(tap: .cghidEventTap)
                    try await Task.sleep(nanoseconds: 16_000_000)
                }
                try checkTarget()
            }
        }
        try input(r) { events in
            // NSRunningApplication caches state until the run loop turns. Query live focus between event pairs.
            var owner: pid_t = 0
            guard getppid() != 1, let front = attr(system, kAXFocusedApplicationAttribute),
                  CFGetTypeID(front) == AXUIElementGetTypeID(),
                  AXUIElementGetPid(front as! AXUIElement, &owner) == .success, owner == pid else {
                throw Failure("The active app changed. Check the result before retrying.")
            }
            for event in events {
                event.setIntegerValueField(.eventSourceUserData, value: perryTag)
                event.postToPid(pid)
            }
            if r.action == "type" { usleep(5000) }
        }
        return ["ok": true]
    }

    static func main() async {
        if let mode = CommandLine.arguments.dropFirst().first, mode == "--watch" || mode == "--point" {
            watch(pointing: mode == "--point")
            return
        }
        do {
            let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
            let response = try await perform(request)
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: response))
        } catch {
            let message = ["error": error.localizedDescription]
            if let json = try? JSONEncoder().encode(message) { FileHandle.standardOutput.write(json) }
        }
    }
}
#endif
