// flow-select reads the text highlighted in the app in front, for asking Flow about it from anywhere.
//
//   flow-select            -> {"app":"<name>","text":"<the highlighted text, or empty>"}
//   flow-select --allowed  exit 0 when macOS lets Flow do this (Accessibility), 3 when not; never asks
//
// It runs once for each press of the shortcut and ends. It asks the app in front for its selection, and when the app
// does not say (many draw their own text), it copies as ⌘C does, reads what was copied and puts the clipboard back as
// it was. A copied file is not text, and is left out. It reads nothing while a password field has the keyboard.
// Nothing is kept, logged or sent anywhere: the text goes to the app that ran it, on stdout.
//
// Exit codes: 0 read (the text may be empty), 3 not allowed, 64 usage.

import AppKit
import ApplicationServices
import Carbon.HIToolbox

/// How long an app has to answer the copy. One with nothing highlighted never does, so this is also the wait then.
let copyWait: TimeInterval = 0.5
/// A copy that comes later still, from an app that was busy, has the clipboard put back for this long after the answer.
let lateWait: TimeInterval = 1
/// The longest text sent on: more than a message takes (app/src/shared/overlay.ts MAX_QUOTE), which then says it was cut.
let longest = 100_000
/// How long it then has to write the text: the clipboard counts as changed from the moment the app empties it.
let writeWait: TimeInterval = 0.15

/// The answer, whole once stdout closes; what is left to do comes after it, so nobody waits for that.
func answer(_ app: String, _ text: String, then rest: () -> Void = {}) -> Never {
    let data = try! JSONSerialization.data(withJSONObject: ["app": app, "text": String(text.prefix(longest))])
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
        board.clearContents()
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

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments == ["--allowed"] { exit(AXIsProcessTrusted() ? 0 : 3) }
guard arguments.isEmpty else {
    FileHandle.standardError.write("usage: flow-select [--allowed]\n".data(using: .utf8)!)
    exit(64)
}
guard AXIsProcessTrusted() else { exit(3) }
guard let front = NSWorkspace.shared.frontmostApplication else { answer("", "") }
let name = front.localizedName ?? ""
// An app that is stuck is not waited for.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.2)
if IsSecureEventInputEnabled() { answer(name, "") }
if let text = said(front.processIdentifier) { answer(name, text) }
let copy = copied()
answer(name, copy.text, then: copy.rest)
