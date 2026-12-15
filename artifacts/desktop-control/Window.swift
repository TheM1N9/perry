import AppKit
import ScreenCaptureKit

@main struct Fixture {
    @MainActor static func main() async throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.finishLaunching()
        let window = NSWindow(contentRect: NSRect(x: 120, y: 160, width: 520, height: 190), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Perry desktop verification"
        let field = NSTextField(labelWithString: "Synthetic input only")
        field.frame = NSRect(x: 40, y: 120, width: 460, height: 34)
        field.font = .systemFont(ofSize: 23, weight: .medium)
        window.contentView!.addSubview(field)
        let button = NSButton(title: "Verify", target: nil, action: nil)
        button.frame = NSRect(x: 40, y: 35, width: 112, height: 42)
        window.contentView!.addSubview(button)
        let offline = CommandLine.arguments.contains("--offline")
        if !offline { window.orderFrontRegardless() }
        window.display()
        try await Task.sleep(nanoseconds: 350_000_000)
        let here = NSRunningApplication.current
        var tree: Object = offline ? [:] : readUI(here)
        let points = window.convertPoint(toScreen: button.frame.origin)
        let x = Int(points.x) + 50
        let y = Int(NSScreen.screens[0].frame.height - points.y) - 20
        var count = 0
        var typed = ""
        for r in [Request(action:"click", button:"left", x:x, y:y), Request(action:"key",key:"cmd+a"), Request(action:"type", text:"Hello π"), Request(action:"scroll", x:x,y:y,lines:3)] {
            try input(r) { events in
                let event = events.first!
                switch r.action {
                case "click":
                    precondition(event.location.x == CGFloat(x) && event.location.y == CGFloat(y))
                    precondition(events.map { $0.type } == [.leftMouseDown,.leftMouseUp])
                    precondition(events.allSatisfy { $0.getIntegerValueField(.mouseEventClickState) == 1 })
                    let local = window.convertPoint(fromScreen: NSPoint(x:event.location.x,y:NSScreen.screens[0].frame.height-event.location.y))
                    precondition(button.frame.contains(local))
                    button.title = "Verified"
                case "scroll":
                    precondition(event.type == .scrollWheel && event.getIntegerValueField(.scrollWheelEventDeltaAxis1) == -3)
                case "key":
                    precondition(event.flags.contains(.maskCommand) && event.getIntegerValueField(.keyboardEventKeycode) == 0)
                case "type":
                    var chars = [UniChar](repeating:0,count:20)
                    var n = 0
                    event.keyboardGetUnicodeString(maxStringLength:20,actualStringLength:&n,unicodeString:&chars)
                    typed += String(decoding: chars.prefix(n), as: UTF16.self)
                default: fatalError()
                }
                count += events.count
            }
        }
        precondition(typed == "Hello π" && count == 19)
        field.stringValue = "Synthetic input only · " + typed
        window.display()
        try await Task.sleep(nanoseconds: 250_000_000)
        var png: Data?
        var method = "NSView"
        if #available(macOS 14.0, *), !offline, CGDisplayIsAsleep(CGMainDisplayID()) == 0, CGPreflightScreenCaptureAccess() {
            let shot = try await screenshot(here)
            precondition(shot["width"] as? Int == Int(window.frame.width))
            let jpeg = Data(base64Encoded: shot["image"] as! String)!
            precondition(jpeg.starts(with: [0xff, 0xd8]))
            png = NSBitmapImageRep(data: jpeg)?.representation(using: .png, properties: [:])
            method = "ScreenCaptureKit"
        } else {
            tree["captureSkipped"] = offline ? "offline fixture" : CGDisplayIsAsleep(CGMainDisplayID()) != 0 ? "display asleep" : "ScreenCaptureKit unavailable or not authorized"
            let view = window.contentView!
            let image = view.bitmapImageRepForCachingDisplay(in:view.bounds)!
            view.cacheDisplay(in:view.bounds,to:image)
            png = image.representation(using:.png,properties:[:])
        }
        precondition(png!.count > 2000)
        try png!.write(to: URL(fileURLWithPath:CommandLine.arguments[1]))
        tree["capture"] = method
        tree["events"] = count
        tree["accessibility"] = field.accessibilityValue()
        tree["button"] = button.accessibilityLabel()
        print(String(data:try JSONSerialization.data(withJSONObject:tree),encoding:.utf8)!)
        window.orderOut(nil)
    }
}
