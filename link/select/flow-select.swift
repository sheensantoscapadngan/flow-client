// flow-select reads the text highlighted in the app in front, and takes a picture of its window, for asking Flow about
// it from anywhere.
//
//   flow-select                 -> {"app":"<name>","text":"<the highlighted text, or empty>","allowed":<Accessibility>,
//                                   "window":<the window in front, 0 for none>,"pictures":<Screen Recording>}
//   flow-select --picture <id>  -> that window as it is on the screen, a PNG (a JPEG when it would be large)
//   flow-select --pictures      exit 0 when macOS lets Flow take pictures (Screen Recording), 3 when not; never asks
//   flow-select --ask-pictures  has macOS ask the person for that, which it does once
//   flow-select --screenshots   each screenshot the person takes to the clipboard, as its length (4 bytes, the largest
//                               first) and the PNG, until its input closes
//
// It runs once for each press of the shortcut and ends; only --screenshots stays. It asks the app in front for its selection, and when the app
// does not say (many draw their own text), it copies as ⌘C does, reads what was copied and puts the clipboard back as
// it was. A copied file is not text, and is left out. It reads no text while a password field has the keyboard.
// A picture is of the one window, with the sheets and menus that belong to it, never of the rest of the screen or of
// another app in front of it.
// For screenshots it sleeps until macOS starts its screenshot tool, and looks at the clipboard only while that runs, a
// minute at most: at whether it changed, and then at a picture that is all there is on it. Anything else copied
// meanwhile is not read, nor is what this program itself put back.
// Nothing is kept, logged or sent anywhere: all of it goes to the app that ran it, on stdout.
//
// Exit codes: 0 done (the text may be empty), 1 no picture, 3 not allowed, 64 usage.

import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// How long an app has to answer the copy. One with nothing highlighted never does, so this is also the wait then.
let copyWait: TimeInterval = 0.5
/// A copy that comes later still, from an app that was busy, has the clipboard put back for this long after the answer.
let lateWait: TimeInterval = 1
/// The longest text sent on: more than a message takes (app/src/shared/overlay.ts MAX_QUOTE), which then says it was cut.
let longest = 100_000
/// How long it then has to write the text: the clipboard counts as changed from the moment the app empties it.
let writeWait: TimeInterval = 0.15

let front = NSWorkspace.shared.frontmostApplication
let allowed = AXIsProcessTrusted()

/// The answer, whole once stdout closes; what is left to do comes after it, so nobody waits for that.
func answer(_ text: String, then rest: () -> Void = {}) -> Never {
    let app: String = front?.localizedName ?? ""
    let window: CGWindowID = front.flatMap { windowInFront($0.processIdentifier) } ?? 0
    let data = try! JSONSerialization.data(withJSONObject: [
        "app": app, "text": String(text.prefix(longest)), "allowed": allowed, "window": window, "pictures": CGPreflightScreenCaptureAccess()])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.closeFile()
    rest()
    exit(0)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func elementOf(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

/// Whether an element is part of a web page (a browser, Slack): text highlighted there can be outside the box that has
/// the cursor, so the box saying it has none says nothing of the page.
func inPage(_ element: AXUIElement) -> Bool {
    var at: AXUIElement? = element
    for _ in 0..<40 {
        guard let here = at else { return false }
        if attribute(here, kAXRoleAttribute) as? String == "AXWebArea" { return true }
        at = elementOf(attribute(here, kAXParentAttribute))
    }
    return true
}

/// What the app says is highlighted: empty when nothing is, nil when it does not say.
func said(_ pid: pid_t) -> String? {
    guard let element = elementOf(attribute(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute)),
          let text = attribute(element, kAXSelectedTextAttribute) as? String else { return nil }
    // Believed, a copy with nothing to copy is not tried: the app would beep.
    return text.isEmpty && inPage(element) ? nil : text
}

/// The key that is C with ⌘ held on the person's keyboard: another one than on a US keyboard with, say, Dvorak.
func copyKey() -> CGKeyCode {
    let usual = CGKeyCode(kVK_ANSI_C)
    guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
          let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return usual }
    let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
    return data.withUnsafeBytes { raw -> CGKeyCode in
        guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return usual }
        for key in [usual] + (0..<CGKeyCode(50)).filter({ $0 != usual }) {
            var dead: UInt32 = 0
            var length = 0
            var typed = [UniChar](repeating: 0, count: 4)
            let held = UInt32((cmdKey >> 8) & 0xff)
            guard UCKeyTranslate(layout, key, UInt16(kUCKeyActionDown), held, UInt32(LMGetKbdType()),
                                 OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, typed.count, &length, &typed) == noErr else { continue }
            if length == 1 && typed[0] == UniChar(UInt8(ascii: "c")) { return key }
        }
        return usual
    }
}

/// Everything on the clipboard, in every form it is there.
func kept(_ board: NSPasteboard) -> [NSPasteboardItem] {
    (board.pasteboardItems ?? []).map { item in
        let copy = NSPasteboardItem()
        for type in item.types {
            if let data = item.data(forType: type) { copy.setData(data, forType: type) }
        }
        return copy
    }
}

/// VS Code and the editors made from it copy the whole line when nothing is highlighted, and say so beside the text.
func wholeLine(_ board: NSPasteboard) -> Bool {
    guard let data = board.data(forType: NSPasteboard.PasteboardType("org.chromium.web-custom-data")) else { return false }
    return data.range(of: "\"isFromEmptySelection\":true".data(using: .utf16LittleEndian)!) != nil
}

/// What ⌘C copies in the app in front, with the clipboard put back; and what is left to do once it is answered.
func copied() -> (text: String, rest: () -> Void) {
    let board = NSPasteboard.general
    let before = kept(board)
    let count = board.changeCount
    func changed(within wait: TimeInterval) -> Bool {
        let until = Date().addingTimeInterval(wait)
        while board.changeCount == count && Date() < until { usleep(10_000) }
        guard board.changeCount != count else { return false }
        let written = Date().addingTimeInterval(writeWait)
        while (board.types ?? []).isEmpty && Date() < written { usleep(5_000) }
        // The app may still be writing the other forms of it.
        usleep(20_000)
        return true
    }
    func putBack() {
        // A screenshot the person takes right then is theirs to keep.
        if !NSRunningApplication.runningApplications(withBundleIdentifier: screenshotTool).isEmpty, lonePicture(board) != nil { return }
        board.clearContents()
        before.first?.setData(Data(), forType: putBackMark)
        if !before.isEmpty { board.writeObjects(before) }
    }
    // A source of its own, so the shortcut's keys still held down are not part of the ⌘C.
    let source = CGEventSource(stateID: .privateState)
    let c = copyKey()
    for down in [true, false] {
        let key = CGEvent(keyboardEventSource: source, virtualKey: c, keyDown: down)
        key?.flags = .maskCommand
        key?.post(tap: .cghidEventTap)
    }
    guard changed(within: copyWait) else { return ("", { if changed(within: lateWait) { putBack() } }) }
    let text = (board.types ?? []).contains(.fileURL) || wholeLine(board) ? "" : board.string(forType: .string) ?? ""
    putBack()
    return (text, {})
}

/// One window on the screen.
struct OnScreen {
    let id: CGWindowID
    let pid: pid_t
    let frame: CGRect
}

/// The windows on the screen, front first: none of the desktop, the menu bar or the Dock.
func onScreen() -> [OnScreen] {
    let listed = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return listed.compactMap { w in
        guard w[kCGWindowLayer as String] as? Int == 0, w[kCGWindowAlpha as String] as? Double ?? 1 > 0,
              let id = w[kCGWindowNumber as String] as? CGWindowID, let pid = w[kCGWindowOwnerPID as String] as? pid_t,
              let bounds = w[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds) else { return nil }
        return OnScreen(id: id, pid: pid, frame: frame)
    }
}

/// Where the window the person is in is, as its app says; a sheet is a part of the window it hangs on.
func focusedFrame(_ pid: pid_t) -> CGRect? {
    guard allowed, var window = elementOf(attribute(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute)) else { return nil }
    if attribute(window, kAXRoleAttribute) as? String == kAXSheetRole, let parent = elementOf(attribute(window, kAXParentAttribute)) { window = parent }
    var origin = CGPoint.zero
    var size = CGSize.zero
    guard let p = attribute(window, kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(), AXValueGetValue(p as! AXValue, .cgPoint, &origin),
          let s = attribute(window, kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID(), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: origin, size: size)
}

/// The app's window the person is in; when it does not say, its front one that is no tooltip or menu.
func windowInFront(_ pid: pid_t) -> CGWindowID? {
    let windows = onScreen().filter { $0.pid == pid }
    if let at = focusedFrame(pid), let window = windows.first(where: {
        abs($0.frame.minX - at.minX) <= 2 && abs($0.frame.minY - at.minY) <= 2 && abs($0.frame.width - at.width) <= 2 && abs($0.frame.height - at.height) <= 2
    }) { return window.id }
    return windows.first { $0.frame.width >= 200 && $0.frame.height >= 120 }?.id
}

/// How many pixels a picture is, for a window of this size: each point of it at least one, so its text can be read, up
/// to what is worth sending; and no more than the screen has.
func pixels(_ size: CGSize, scale: CGFloat) -> CGSize {
    let long = max(size.width, size.height)
    let wanted = min(long * scale, max(1568, min(long, 2000)))
    return CGSize(width: max(1, (size.width * wanted / long).rounded()), height: max(1, (size.height * wanted / long).rounded()))
}

/// The window as it is on the screen, with the sheets and menus that belong to it.
@available(macOS 14.0, *)
func captured(_ id: CGWindowID) -> CGImage? {
    let done = DispatchSemaphore(value: 0)
    var image: CGImage?
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, _ in
        guard let window = content?.windows.first(where: { $0.windowID == id }) else { return _ = done.signal() }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let how = SCStreamConfiguration()
        let size = pixels(filter.contentRect.size, scale: CGFloat(filter.pointPixelScale))
        how.width = Int(size.width)
        how.height = Int(size.height)
        how.showsCursor = false
        how.ignoreShadowsSingleWindow = true
        how.captureResolution = .best
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: how) { taken, _ in
            image = taken
            done.signal()
        }
    }
    done.wait()
    return image
}

/// The same before macOS 14, which has no word for what belongs to a window: it is what the app has in front of it.
/// The picture is taken whole, and made smaller here.
func capturedBefore14(_ id: CGWindowID) -> CGImage? {
    let all = onScreen()
    guard let at = all.firstIndex(where: { $0.id == id }) else { return nil }
    let window = all[at]
    // Front to back, as macOS draws them.
    let drawn = all[..<at].filter { $0.pid == window.pid && $0.frame.intersects(window.frame) } + [window]
    var ids = drawn.map { UnsafeRawPointer(bitPattern: UInt($0.id)) }
    guard let listed = CFArrayCreate(nil, &ids, ids.count, nil),
          let whole = CGImage(windowListFromArrayScreenBounds: window.frame, windowArray: listed, imageOption: [.boundsIgnoreFraming, .bestResolution]) else { return nil }
    let size = pixels(CGSize(width: whole.width, height: whole.height), scale: 1)
    guard Int(size.width) < whole.width, let space = CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
                                                               bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return whole }
    space.interpolationQuality = .high
    space.draw(whole, in: CGRect(origin: .zero, size: size))
    return space.makeImage()
}

func encoded(_ image: CGImage, _ type: UTType, _ options: [CFString: Any] = [:]) -> Data? {
    let data = NSMutableData()
    guard let to = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(to, image, options as CFDictionary)
    return CGImageDestinationFinalize(to) ? data as Data : nil
}

func picture(_ id: CGWindowID) -> Never {
    guard CGPreflightScreenCaptureAccess() else { exit(3) }
    // A program without windows of its own is not connected to the screen until it asks something of it, and macOS ends
    // one that takes a picture before that.
    _ = CGMainDisplayID()
    let image: CGImage?
    if #available(macOS 14.0, *) { image = captured(id) } else { image = capturedBefore14(id) }
    guard let image = image, var data = encoded(image, .png) else { exit(1) }
    // A message takes pictures of up to 5 MB (lib/flowattach.py), and one full of photographs can be more.
    if data.count > 4_000_000, let smaller = encoded(image, .jpeg, [kCGImageDestinationLossyCompressionQuality: 0.85]) { data = smaller }
    FileHandle.standardOutput.write(data)
    exit(0)
}

/// macOS's own screenshot tool: it runs from the keys until a moment after the picture is taken.
let screenshotTool = "com.apple.screencaptureui"
/// A screenshot is at most this large; the app has no use for more.
let largest = 60_000_000

/// On what this program put back on the clipboard: a screenshot that was there before is no new one.
let putBackMark = NSPasteboard.PasteboardType("dev.flow.put-back")

/// What the clipboard holds when it is a picture and nothing else, as a screenshot is. A picture copied from a page or a
/// document comes with where it is from, a copied file with its name.
func lonePicture(_ board: NSPasteboard) -> NSPasteboardItem? {
    let items = board.pasteboardItems ?? []
    guard items.count == 1, let item = items.first else { return nil }
    let picture: Set<String> = ["public.png", "public.tiff", "Apple PNG pasteboard type", "NeXT TIFF v4.0 pasteboard type"]
    return !item.types.isEmpty && item.types.allSatisfy({ picture.contains($0.rawValue) }) ? item : nil
}

func screenshot(_ board: NSPasteboard) -> Data? {
    // Where macOS may ask the person when an app reads the clipboard, a screenshot is not worth the question: only
    // "always allow" (2) is read. An app gets that wherever macOS has no such rule yet.
    if board.responds(to: Selector(("accessBehavior"))), let may = board.value(forKey: "accessBehavior") as? Int, may != 2 { return nil }
    guard let item = lonePicture(board) else { return nil }
    if let png = item.data(forType: .png) { return png }
    return item.data(forType: .tiff).flatMap { NSBitmapImageRep(data: $0) }?.representation(using: .png, properties: [:])
}

/// How long the clipboard is looked at once the tool has started, and again from each screenshot: it stays for a whole
/// screen recording.
let lookFor: TimeInterval = 60

func watchScreenshots() -> Never {
    let board = NSPasteboard.general
    var count = board.changeCount
    var until = Date()
    var looking: Timer?
    func stop() {
        looking?.invalidate()
        looking = nil
    }
    func look() {
        guard Date() < until else { return stop() }
        guard board.changeCount != count else { return }
        count = board.changeCount
        guard !(board.types ?? []).isEmpty else { return count -= 1 }
        guard let png = screenshot(board), png.count <= largest else { return }
        until = Date().addingTimeInterval(lookFor)
        var length = UInt32(png.count).bigEndian
        FileHandle.standardOutput.write(Data(bytes: &length, count: 4))
        FileHandle.standardOutput.write(png)
    }
    func isTool(_ a: NSRunningApplication) -> Bool { a.bundleIdentifier == screenshotTool }
    // What runs already counts as started: the tool may be up when Flow opens.
    let watching = NSWorkspace.shared.observe(\.runningApplications, options: [.initial, .old, .new]) { _, change in
        if (change.newValue ?? []).contains(where: isTool) {
            count = board.changeCount
            until = Date().addingTimeInterval(lookFor)
            stop()
            looking = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in look() }
        } else if (change.oldValue ?? []).contains(where: isTool) {
            look()
            stop()
        }
    }
    // The app that ran it has quit, or wants no more of them.
    FileHandle.standardInput.readabilityHandler = { if $0.availableData.isEmpty { exit(0) } }
    withExtendedLifetime(watching) { RunLoop.main.run() }
    exit(0)
}

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments == ["--pictures"] { exit(CGPreflightScreenCaptureAccess() ? 0 : 3) }
if arguments == ["--ask-pictures"] { exit(CGRequestScreenCaptureAccess() ? 0 : 3) }
if arguments.count == 2, arguments[0] == "--picture", let id = CGWindowID(arguments[1]) { picture(id) }
if arguments == ["--screenshots"] { watchScreenshots() }
guard arguments.isEmpty else {
    FileHandle.standardError.write("usage: flow-select [--picture <window> | --pictures | --ask-pictures | --screenshots]\n".data(using: .utf8)!)
    exit(64)
}
// An app that is stuck is not waited for.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.2)
guard let front = front, allowed else { answer("") }
if IsSecureEventInputEnabled() { answer("") }
if let text = said(front.processIdentifier) { answer(text) }
let copy = copied()
answer(copy.text, then: copy.rest)
