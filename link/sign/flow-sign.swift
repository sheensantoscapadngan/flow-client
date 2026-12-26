// flow-sign keeps the key that signs Flow's list of approved devices in this Mac's Secure Enclave.
// The key can't be copied off the Mac, and every signature asks for Touch ID (or the account
// password where there is no sensor).
//
//   flow-sign available            exit 0 when this Mac has a Secure Enclave
//   flow-sign create               -> {"key":"<base64>","pub":"<hex, SEC1 compressed P-256>"}
//   flow-sign sign --key <base64>  message on stdin -> base64 of the raw 64-byte signature (r then s)
//
// "key" is what the Secure Enclave hands back for storage. It is useless anywhere but in this Mac's
// Secure Enclave. Errors are one line on stderr; the first word says what kind:
// usage (64), unavailable (3), cancelled (2), failed (1).
//
// Built with -D FLOW_SIGN_TESTING, "create --no-presence" makes a key that signs without asking, and
// "verify" checks a signature, so the tests can run unattended. The helper Flow ships is built
// without it.

import CryptoKit
import Foundation
import LocalAuthentication
import Security

let reason = "approve a change to the devices that can reach your machines"
let maxMessage = 2 * 1024 * 1024
let promptSeconds: TimeInterval = 110

func fail(_ kind: String, _ words: String, _ code: Int32) -> Never {
    FileHandle.standardError.write("\(kind): \(words)\n".data(using: .utf8)!)
    exit(code)
}

func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
}

func unhex(_ text: String) -> Data? {
    let chars = Array(text.utf8)
    guard chars.count % 2 == 0 else { return nil }
    var out = Data(capacity: chars.count / 2)
    func nibble(_ c: UInt8) -> UInt8? {
        switch c {
        case 48...57: return c - 48
        case 97...102: return c - 87
        case 65...70: return c - 55
        default: return nil
        }
    }
    var i = 0
    while i < chars.count {
        guard let hi = nibble(chars[i]), let lo = nibble(chars[i + 1]) else { return nil }
        out.append(hi << 4 | lo)
        i += 2
    }
    return out
}

/// SEC1 compressed form (33 bytes) of a P-256 public key, from its 65-byte X9.63 form.
func compressed(_ key: P256.Signing.PublicKey) -> Data {
    let full = key.x963Representation  // 0x04, X (32), Y (32)
    var out = Data([full[full.startIndex + 64] & 1 == 0 ? 0x02 : 0x03])
    out.append(full.subdata(in: (full.startIndex + 1)..<(full.startIndex + 33)))
    return out
}

func value(after flag: String, in args: [String]) -> String? {
    guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
    return args[i + 1]
}

func readMessage() -> Data {
    var message = Data()
    while true {
        let chunk = FileHandle.standardInput.availableData
        if chunk.isEmpty { break }
        message.append(chunk)
        if message.count > maxMessage { fail("usage", "the message is too long", 64) }
    }
    if message.isEmpty { fail("usage", "no message on stdin", 64) }
    return message
}

func requireEnclave() {
    if !SecureEnclave.isAvailable { fail("unavailable", "this Mac has no Secure Enclave", 3) }
}

var watchers: [DispatchSourceProtocol] = []

/// The system's prompt outlives this program unless it is told to close. So when Flow stops waiting
/// (a signal), goes away (this program gets a new parent), or nobody answers for `promptSeconds`,
/// the prompt is closed before leaving.
func closePromptWhenStopped(_ context: LAContext) {
    let stop: (String) -> Void = { why in
        context.invalidate()
        fail("cancelled", why, 2)
    }
    for sig in [SIGTERM, SIGINT, SIGHUP] {
        signal(sig, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: sig, queue: .global())
        source.setEventHandler { stop("the approval was stopped") }
        source.resume()
        watchers.append(source)
    }
    let parent = getppid()
    let started = Date()
    let timer = DispatchSource.makeTimerSource(queue: .global())
    timer.schedule(deadline: .now() + 1, repeating: 1)
    timer.setEventHandler {
        if getppid() != parent { stop("Flow went away") }
        if Date().timeIntervalSince(started) > promptSeconds { stop("nobody answered in time") }
    }
    timer.resume()
    watchers.append(timer)
}

func create(_ args: [String]) {
    requireEnclave()
    var flags: SecAccessControlCreateFlags = [.privateKeyUsage, .userPresence]
    #if FLOW_SIGN_TESTING
    if args.contains("--no-presence") { flags = [.privateKeyUsage] }
    #endif
    var problem: Unmanaged<CFError>?
    guard
        let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, flags, &problem)
    else {
        fail("failed", "the key's rules could not be made", 1)
    }
    do {
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        let out: [String: String] = [
            "key": key.dataRepresentation.base64EncodedString(),
            "pub": hex(compressed(key.publicKey)),
        ]
        let json = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
        FileHandle.standardOutput.write(json)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    } catch {
        fail("failed", "the Secure Enclave made no key (\(error.localizedDescription))", 1)
    }
}

func sign(_ args: [String]) {
    requireEnclave()
    guard let text = value(after: "--key", in: args), let stored = Data(base64Encoded: text), !stored.isEmpty
    else {
        fail("usage", "sign needs --key <base64>", 64)
    }
    let message = readMessage()
    let context = LAContext()
    context.localizedReason = reason
    closePromptWhenStopped(context)
    do {
        let key = try SecureEnclave.P256.Signing.PrivateKey(
            dataRepresentation: stored, authenticationContext: context)
        let signature = try key.signature(for: message)
        print(signature.rawRepresentation.base64EncodedString())
    } catch let error as LAError where error.code == .userCancel || error.code == .appCancel || error.code == .systemCancel {
        fail("cancelled", "the approval was cancelled", 2)
    } catch {
        let ns = error as NSError
        // CryptoKit reports a cancelled prompt as a plain keychain error.
        if ns.domain == LAError.errorDomain && [LAError.userCancel.rawValue, LAError.appCancel.rawValue, LAError.systemCancel.rawValue].contains(ns.code) {
            fail("cancelled", "the approval was cancelled", 2)
        }
        if ns.code == Int(errSecUserCanceled) { fail("cancelled", "the approval was cancelled", 2) }
        fail("failed", "the Secure Enclave made no signature (\(ns.domain) \(ns.code))", 1)
    }
}

#if FLOW_SIGN_TESTING
func verify(_ args: [String]) {
    guard let pubText = value(after: "--pub", in: args), let pub = unhex(pubText),
        let sigText = value(after: "--sig", in: args), let sig = Data(base64Encoded: sigText)
    else {
        fail("usage", "verify needs --pub <hex> --sig <base64>", 64)
    }
    let message = readMessage()
    guard #available(macOS 13.0, *) else { fail("unavailable", "verify needs macOS 13", 3) }
    do {
        let key = try P256.Signing.PublicKey(compressedRepresentation: pub)
        let signature = try P256.Signing.ECDSASignature(rawRepresentation: sig)
        if key.isValidSignature(signature, for: message) {
            print("ok")
        } else {
            fail("failed", "the signature does not match", 1)
        }
    } catch {
        fail("failed", "not a key or not a signature", 1)
    }
}
#endif

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "available":
    requireEnclave()
case "create":
    create(args)
case "sign":
    sign(args)
#if FLOW_SIGN_TESTING
case "verify":
    verify(args)
#endif
default:
    fail("usage", "flow-sign available | create | sign --key <base64>", 64)
}
