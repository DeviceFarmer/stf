import Foundation
import ObjectiveC
import Darwin
import IOKit

private let digitizerService = "com.apple.coredevice.feature.remote.hid.digitizer"
private let vendorService = "com.apple.coredevice.feature.remote.hid.vendordefined"

private enum HidError: Error, CustomStringConvertible {
  case message(String)
  var description: String {
    switch self {
    case .message(let text): return text
    }
  }
}

private func fail(_ text: String) -> Never {
  fputs("\(text)\n", stderr)
  exit(1)
}

private func developerDir() -> String {
  if let env = ProcessInfo.processInfo.environment["DEVELOPER_DIR"], !env.isEmpty {
    return env
  }
  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
  proc.arguments = ["-p"]
  let pipe = Pipe()
  proc.standardOutput = pipe
  try? proc.run()
  proc.waitUntilExit()
  let data = pipe.fileHandleForReading.readDataToEndOfFile()
  return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
    ?? "/Applications/Xcode.app/Contents/Developer"
}

private func loadCoreSimulator() throws {
  let paths = [
    "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
    "\(developerDir())/Library/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
    "\(developerDir())/Platforms/iPhoneSimulator.platform/Library/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
  ]
  for path in paths where dlopen(path, RTLD_NOW) != nil {
    return
  }
  throw HidError.message("Unable to load CoreSimulator")
}

private func sharedContext() throws -> NSObject {
  guard let cls = NSClassFromString("SimServiceContext") else {
    throw HidError.message("SimServiceContext is unavailable")
  }
  let selector = NSSelectorFromString("sharedServiceContextForDeveloperDir:error:")
  guard let method = class_getClassMethod(cls, selector) else {
    throw HidError.message("SimServiceContext selector missing")
  }
  typealias Fn = @convention(c) (AnyClass, Selector, NSString, AutoreleasingUnsafeMutablePointer<NSError?>) -> AnyObject?
  let fn = unsafeBitCast(method_getImplementation(method), to: Fn.self)
  var error: NSError?
  guard let context = fn(cls, selector, developerDir() as NSString, &error) as? NSObject else {
    throw HidError.message(error?.localizedDescription ?? "Unable to open simulator service context")
  }
  return context
}

private func findDevice(udid: String) throws -> NSObject {
  let context = try sharedContext()
  let selector = NSSelectorFromString("defaultDeviceSetWithError:")
  guard let method = class_getInstanceMethod(type(of: context), selector) else {
    throw HidError.message("defaultDeviceSetWithError: missing")
  }
  typealias Fn = @convention(c) (AnyObject, Selector, AutoreleasingUnsafeMutablePointer<NSError?>) -> AnyObject?
  let fn = unsafeBitCast(method_getImplementation(method), to: Fn.self)
  var error: NSError?
  guard let deviceSet = fn(context, selector, &error) as? NSObject else {
    throw HidError.message(error?.localizedDescription ?? "Unable to list simulators")
  }
  let devices = deviceSet.value(forKey: "devices") as? [NSObject] ?? []
  let wanted = udid.uppercased()
  for device in devices {
    let value = device.value(forKey: "UDID")
    let current: String
    if let uuid = value as? UUID {
      current = uuid.uuidString
    } else if let uuid = value as? NSUUID {
      current = uuid.uuidString
    } else {
      current = String(describing: value ?? "")
    }
    if current.uppercased() == wanted {
      let state = device.value(forKey: "state") as? UInt ?? 0
      if state != 3 {
        throw HidError.message("Simulator \(udid) is not booted")
      }
      return device
    }
  }
  throw HidError.message("Unknown simulator \(udid)")
}

private func lookupPort(device: NSObject, service: String) throws -> mach_port_t {
  let selector = NSSelectorFromString("lookup:error:")
  guard let method = class_getInstanceMethod(type(of: device), selector) else {
    throw HidError.message("SimDevice lookup:error: missing")
  }
  typealias Fn = @convention(c) (AnyObject, Selector, NSString, AutoreleasingUnsafeMutablePointer<NSError?>) -> mach_port_t
  let fn = unsafeBitCast(method_getImplementation(method), to: Fn.self)
  var error: NSError?
  let port = fn(device, selector, service as NSString, &error)
  if port == MACH_PORT_NULL {
    throw HidError.message(error?.localizedDescription ?? "Simulator HID service \(service) is unavailable")
  }
  return port
}

private typealias XPCObject = AnyObject
private typealias EndpointFromPort = @convention(c) (mach_port_t, UInt64, UInt64) -> Unmanaged<XPCObject>?
private typealias ConnectionFromEndpoint = @convention(c) (XPCObject) -> Unmanaged<XPCObject>?
private typealias EnableSim2Host = @convention(c) (XPCObject) -> Void
private typealias ConnectionSetHandler = @convention(c) (XPCObject, @escaping (XPCObject) -> Void) -> Void
private typealias ConnectionResume = @convention(c) (XPCObject) -> Void
private typealias ConnectionSend = @convention(c) (XPCObject, XPCObject) -> Void
private typealias ConnectionSendReply = @convention(c) (XPCObject, XPCObject) -> XPCObject?
private typealias ConnectionCancel = @convention(c) (XPCObject) -> Void
private typealias DictCreate = @convention(c) (UnsafePointer<UnsafePointer<CChar>?>?, UnsafePointer<XPCObject>?, Int) -> XPCObject
private typealias DictSetString = @convention(c) (XPCObject, UnsafePointer<CChar>, UnsafePointer<CChar>) -> Void
private typealias DictSetBool = @convention(c) (XPCObject, UnsafePointer<CChar>, Bool) -> Void
private typealias DictSetDouble = @convention(c) (XPCObject, UnsafePointer<CChar>, Double) -> Void
private typealias DictSetUInt64 = @convention(c) (XPCObject, UnsafePointer<CChar>, UInt64) -> Void
private typealias DictSetValue = @convention(c) (XPCObject, UnsafePointer<CChar>, XPCObject) -> Void
private typealias DataCreate = @convention(c) (UnsafeRawPointer?, Int) -> XPCObject
private typealias GetType = @convention(c) (XPCObject) -> UnsafeRawPointer
private typealias ErrorDesc = @convention(c) (XPCObject) -> UnsafePointer<CChar>?

private struct XPC {
  let endpointFromPort: EndpointFromPort
  let connectionFromEndpoint: ConnectionFromEndpoint
  let enableSim2Host: EnableSim2Host
  let setHandler: ConnectionSetHandler
  let resume: ConnectionResume
  let send: ConnectionSend
  let sendReply: ConnectionSendReply
  let cancel: ConnectionCancel
  let dictCreate: DictCreate
  let dictSetString: DictSetString
  let dictSetBool: DictSetBool
  let dictSetDouble: DictSetDouble
  let dictSetUInt64: DictSetUInt64
  let dictSetValue: DictSetValue
  let dataCreate: DataCreate
  let getType: GetType
  let errorType: UnsafeRawPointer
  let errorDescription: ErrorDesc

  static func load() throws -> XPC {
    let handles = [
      dlopen(nil, RTLD_NOW),
      dlopen("/usr/lib/system/libxpc.dylib", RTLD_NOW),
    ].compactMap { $0 }
    func lookup(_ name: String) -> UnsafeMutableRawPointer? {
      for handle in handles {
        if let pointer = dlsym(handle, name) {
          return pointer
        }
      }
      return dlsym(UnsafeMutableRawPointer(bitPattern: -2), name)
    }
    func sym<T>(_ name: String, as type: T.Type) throws -> T {
      guard let pointer = lookup(name) else {
        throw HidError.message("Missing symbol \(name)")
      }
      return unsafeBitCast(pointer, to: type)
    }
    guard let errorTypePtr = lookup("_xpc_type_error") ?? lookup("XPC_TYPE_ERROR") else {
      throw HidError.message("Missing XPC error type")
    }
    return XPC(
      endpointFromPort: try sym("xpc_endpoint_create_mach_port_4sim", as: EndpointFromPort.self),
      connectionFromEndpoint: try sym("xpc_connection_create_from_endpoint", as: ConnectionFromEndpoint.self),
      enableSim2Host: try sym("xpc_connection_enable_sim2host_4sim", as: EnableSim2Host.self),
      setHandler: try sym("xpc_connection_set_event_handler", as: ConnectionSetHandler.self),
      resume: try sym("xpc_connection_resume", as: ConnectionResume.self),
      send: try sym("xpc_connection_send_message", as: ConnectionSend.self),
      sendReply: try sym("xpc_connection_send_message_with_reply_sync", as: ConnectionSendReply.self),
      cancel: try sym("xpc_connection_cancel", as: ConnectionCancel.self),
      dictCreate: try sym("xpc_dictionary_create", as: DictCreate.self),
      dictSetString: try sym("xpc_dictionary_set_string", as: DictSetString.self),
      dictSetBool: try sym("xpc_dictionary_set_bool", as: DictSetBool.self),
      dictSetDouble: try sym("xpc_dictionary_set_double", as: DictSetDouble.self),
      dictSetUInt64: try sym("xpc_dictionary_set_uint64", as: DictSetUInt64.self),
      dictSetValue: try sym("xpc_dictionary_set_value", as: DictSetValue.self),
      dataCreate: try sym("xpc_data_create", as: DataCreate.self),
      getType: try sym("xpc_get_type", as: GetType.self),
      errorType: UnsafeRawPointer(errorTypePtr),
      errorDescription: try sym("xpc_dictionary_get_string", as: ErrorDesc.self)
    )
  }
}

private let hidMap: [Character: (UInt64, Bool)] = {
  var map: [Character: (UInt64, Bool)] = [:]
  let letters = Array("abcdefghijklmnopqrstuvwxyz")
  for (index, letter) in letters.enumerated() {
    map[letter] = (UInt64(0x04 + index), false)
    map[Character(letter.uppercased())] = (UInt64(0x04 + index), true)
  }
  let digits = Array("1234567890")
  for (index, digit) in digits.enumerated() {
    map[digit] = (UInt64(0x1E + index), false)
  }
  let shifted: [(Character, UInt64)] = [
    ("!", 0x1E), ("@", 0x1F), ("#", 0x20), ("$", 0x21), ("%", 0x22),
    ("^", 0x23), ("&", 0x24), ("*", 0x25), ("(", 0x26), (")", 0x27),
  ]
  for (char, code) in shifted {
    map[char] = (code, true)
  }
  map[" "] = (0x2C, false)
  map["\n"] = (0x28, false)
  map["\t"] = (0x2B, false)
  map["-"] = (0x2D, false)
  map["_"] = (0x2D, true)
  map["="] = (0x2E, false)
  map["+"] = (0x2E, true)
  map["["] = (0x2F, false)
  map["{"] = (0x2F, true)
  map["]"] = (0x30, false)
  map["}"] = (0x30, true)
  map["\\"] = (0x31, false)
  map["|"] = (0x31, true)
  map[";"] = (0x33, false)
  map[":"] = (0x33, true)
  map["'"] = (0x34, false)
  map["\""] = (0x34, true)
  map["`"] = (0x35, false)
  map["~"] = (0x35, true)
  map[","] = (0x36, false)
  map["<"] = (0x36, true)
  map["."] = (0x37, false)
  map[">"] = (0x37, true)
  map["/"] = (0x38, false)
  map["?"] = (0x38, true)
  return map
}()

private final class DigitizerClient {
  let xpc: XPC
  let connection: XPCObject
  let service: String

  init(device: NSObject, service: String = digitizerService) throws {
    self.xpc = try XPC.load()
    self.service = service
    let port = try lookupPort(device: device, service: service)
    guard let endpoint = xpc.endpointFromPort(port, 0, 0)?.takeRetainedValue(),
          let connection = xpc.connectionFromEndpoint(endpoint)?.takeRetainedValue()
    else {
      throw HidError.message("Unable to open simulator HID connection")
    }
    xpc.enableSim2Host(connection)
    xpc.setHandler(connection) { _ in }
    xpc.resume(connection)
    self.connection = connection
    try confirmLiveness()
  }

  deinit {
    xpc.cancel(connection)
  }

  private func dictionary() -> XPCObject {
    xpc.dictCreate(nil, nil, 0)
  }

  private func envelope(messageType: String, payload: XPCObject, barrier: Bool) -> XPCObject {
    let message = dictionary()
    xpc.dictSetString(message, "messageType", messageType)
    xpc.dictSetBool(message, "isBarrier", barrier)
    xpc.dictSetString(message, "featureIdentifier", service)
    xpc.dictSetValue(message, "payload", payload)
    return message
  }

  private func confirmLiveness() throws {
    let payload = dictionary()
    xpc.dictSetUInt64(payload, "usageCode", 0)
    xpc.dictSetUInt64(payload, "state", 2)
    let message = envelope(messageType: "IndigoKeyboardButtonEvent", payload: payload, barrier: true)
    guard let reply = xpc.sendReply(connection, message) else {
      throw HidError.message("Simulator HID daemon did not answer")
    }
    if xpc.getType(reply) == xpc.errorType {
      throw HidError.message("Simulator HID daemon rejected the connection")
    }
    usleep(30_000)
  }

  func touch(nx: Double, ny: Double, eventType: UInt64) {
    let point = dictionary()
    xpc.dictSetDouble(point, "x", min(1, max(0, nx)))
    xpc.dictSetDouble(point, "y", min(1, max(0, ny)))
    let payload = dictionary()
    xpc.dictSetValue(payload, "pointOne", point)
    xpc.dictSetUInt64(payload, "eventType", eventType)
    xpc.dictSetUInt64(payload, "edge", 0)
    xpc.dictSetUInt64(payload, "target", 0)
    post(envelope(messageType: "IndigoDigitizerEvent", payload: payload, barrier: false))
  }

  private func post(_ message: XPCObject) {
    xpc.send(connection, message)
  }

  func flush() {
    let payload = dictionary()
    xpc.dictSetUInt64(payload, "usageCode", 0)
    xpc.dictSetUInt64(payload, "state", 2)
    _ = xpc.sendReply(connection, envelope(messageType: "IndigoKeyboardButtonEvent", payload: payload, barrier: true))
    usleep(40_000)
  }

  func button(page: UInt64, code: UInt64) {
    func send(_ state: UInt64) {
      let payload = dictionary()
      xpc.dictSetUInt64(payload, "usagePage", page)
      xpc.dictSetUInt64(payload, "usageCode", code)
      xpc.dictSetUInt64(payload, "state", state)
      post(envelope(messageType: "IndigoButtonEvent", payload: payload, barrier: false))
    }
    send(1)
    usleep(40_000)
    send(2)
  }

  func keyboard(code: UInt64, shift: Bool) {
    func send(code: UInt64, state: UInt64) {
      let payload = dictionary()
      xpc.dictSetUInt64(payload, "usagePage", 0x07)
      xpc.dictSetUInt64(payload, "usageCode", code)
      xpc.dictSetUInt64(payload, "state", state)
      post(envelope(messageType: "IndigoKeyboardButtonEvent", payload: payload, barrier: false))
    }
    if shift {
      send(code: 0xE1, state: 1)
    }
    send(code: code, state: 1)
    usleep(12_000)
    send(code: code, state: 2)
    if shift {
      send(code: 0xE1, state: 2)
    }
    usleep(8_000)
  }

  func type(_ text: String) {
    for scalar in text {
      if let mapped = hidMap[scalar] {
        keyboard(code: mapped.0, shift: mapped.1)
      }
    }
  }

  func tap(nx: Double, ny: Double) {
    touch(nx: nx, ny: ny, eventType: 0)
    usleep(30_000)
    touch(nx: nx, ny: ny, eventType: 2)
    usleep(20_000)
  }

  // The orientation picker of a runtime that reports device motion; value is portrait, pud,
  // landscape-left or landscape-right in the physical device convention.
  func vendorOrientation(_ value: String) throws {
    let report: [String: Any] = [
      "provider": "com.apple.Virtualization.VirtualMachines",
      "source": "orientation-picker-control",
      "type": "enum",
      "value": value,
    ]
    guard let serialized = IOCFSerialize(report as CFDictionary, 1) as Data? else {
      throw HidError.message("Unable to serialize orientation report")
    }
    let payload = dictionary()
    xpc.dictSetUInt64(payload, "usagePage", 0xff61)
    xpc.dictSetUInt64(payload, "usage", 0x5b)
    xpc.dictSetUInt64(payload, "version", 0)
    let data = serialized.withUnsafeBytes { xpc.dataCreate($0.baseAddress, $0.count) }
    xpc.dictSetValue(payload, "data", data)
    post(envelope(messageType: "IndigoVendorDefinedEvent", payload: payload, barrier: false))
  }

  func swipe(nx1: Double, ny1: Double, nx2: Double, ny2: Double, durationMs: Int) {
    let steps = max(4, durationMs / 16)
    touch(nx: nx1, ny: ny1, eventType: 0)
    for step in 1...steps {
      let t = Double(step) / Double(steps)
      touch(nx: nx1 + (nx2 - nx1) * t, ny: ny1 + (ny2 - ny1) * t, eventType: 1)
      usleep(useconds_t((durationMs * 1000) / steps))
    }
    touch(nx: nx2, ny: ny2, eventType: 2)
    usleep(20_000)
  }
}

// GSEvent orientation for runtimes without device motion, sent to SpringBoard's PurpleWorkspacePort.
// Purple numbers landscape the interface way: 3 is the device's landscape-left, 4 its landscape-right.
private func purpleOrientation(device: NSObject, value: String) throws {
  let codes = ["portrait": UInt32(1), "pud": 2, "landscape-left": 3, "landscape-right": 4]
  guard let code = codes[value] else {
    throw HidError.message("Unknown orientation \(value)")
  }
  let port = try lookupPort(device: device, service: "PurpleWorkspacePort")
  var buf = [UInt8](repeating: 0, count: 112)
  func write(_ value: UInt32, at offset: Int) {
    withUnsafeBytes(of: value.littleEndian) { buf.replaceSubrange(offset..<offset + 4, with: $0) }
  }
  write(0x13, at: 0x00)
  write(108, at: 0x04)
  write(port, at: 0x08)
  write(0x7B, at: 0x14)
  write(50 | 0x2_0000, at: 0x18)
  write(4, at: 0x48)
  write(code, at: 0x4C)
  let result = buf.withUnsafeMutableBytes { raw -> kern_return_t in
    let header = raw.baseAddress!.assumingMemoryBound(to: mach_msg_header_t.self)
    return mach_msg(header, MACH_SEND_MSG | MACH_SEND_TIMEOUT, header.pointee.msgh_size, 0,
                    mach_port_t(MACH_PORT_NULL), 2000, mach_port_t(MACH_PORT_NULL))
  }
  if result != KERN_SUCCESS {
    throw HidError.message("Orientation event failed: \(String(cString: mach_error_string(result)))")
  }
}

private final class HidRuntime {
  private var devices: [String: NSObject] = [:]
  private var clients: [String: DigitizerClient] = [:]
  private var vendorClients: [String: DigitizerClient] = [:]

  func device(for udid: String) throws -> NSObject {
    let key = udid.uppercased()
    if let existing = devices[key] {
      return existing
    }
    let found = try findDevice(udid: udid)
    devices[key] = found
    return found
  }

  func client(for udid: String) throws -> DigitizerClient {
    let key = udid.uppercased()
    if let existing = clients[key] {
      return existing
    }
    let created = try DigitizerClient(device: try device(for: udid))
    clients[key] = created
    return created
  }

  // Runtimes differ in which event they act on, and each sets an absolute orientation, so
  // send both unless one is asked for.
  func orient(udid: String, value: String, backend: String?) throws {
    let key = udid.uppercased()
    var failures: [String] = []
    if backend != "vendor" {
      do {
        try purpleOrientation(device: try device(for: udid), value: value)
      } catch {
        failures.append(String(describing: error))
      }
    }
    if backend != "purple" {
      do {
        let vendor = try vendorClients[key] ?? DigitizerClient(device: try device(for: udid), service: vendorService)
        vendorClients[key] = vendor
        try vendor.vendorOrientation(value)
        vendor.flush()
      } catch {
        failures.append(String(describing: error))
      }
    }
    let attempts = backend == nil ? 2 : 1
    if failures.count == attempts {
      throw HidError.message(failures.joined(separator: "; "))
    }
  }

  func run(command: String, udid: String, rest: [String]) throws {
    if command == "orient" {
      guard let value = rest.first else {
        throw HidError.message("Usage: orient <udid> <portrait|pud|landscape-left|landscape-right> [vendor|purple]")
      }
      try orient(udid: udid, value: value, backend: rest.count > 1 ? rest[1] : nil)
      return
    }
    let hid = try client(for: udid)
    switch command {
    case "tap":
      guard rest.count >= 2, let nx = Double(rest[0]), let ny = Double(rest[1]) else {
        throw HidError.message("Usage: tap <udid> <nx> <ny>")
      }
      hid.tap(nx: nx, ny: ny)
    case "swipe":
      guard rest.count >= 4,
            let nx1 = Double(rest[0]), let ny1 = Double(rest[1]),
            let nx2 = Double(rest[2]), let ny2 = Double(rest[3])
      else {
        throw HidError.message("Usage: swipe <udid> <nx1> <ny1> <nx2> <ny2> [durationMs]")
      }
      let duration = rest.count >= 5 ? Int(rest[4]) ?? 300 : 300
      hid.swipe(nx1: nx1, ny1: ny1, nx2: nx2, ny2: ny2, durationMs: duration)
    case "type":
      guard rest.count >= 1, let data = Data(base64Encoded: rest[0]),
            let text = String(data: data, encoding: .utf8) else {
        throw HidError.message("Usage: type <udid> <base64>")
      }
      hid.type(text)
    case "ping":
      break
    case "home":
      hid.button(page: 0x0C, code: 0x40)
    case "lock":
      hid.button(page: 0x0C, code: 0x30)
    case "delete":
      hid.keyboard(code: 0x2A, shift: false)
    case "enter":
      hid.keyboard(code: 0x28, shift: false)
    default:
      throw HidError.message("Unknown command \(command)")
    }
    hid.flush()
  }
}

do {
  try loadCoreSimulator()
  let args = CommandLine.arguments
  let runtime = HidRuntime()
  if args.count >= 2 && args[1] == "serve" {
    while let line = readLine() {
      let parts = line.split(separator: " ").map(String.init)
      guard parts.count >= 2 else {
        print("error empty command")
        fflush(stdout)
        continue
      }
      do {
        try runtime.run(command: parts[0], udid: parts[1], rest: Array(parts.dropFirst(2)))
        print("ok")
      } catch {
        print("error \(error)")
      }
      fflush(stdout)
    }
    exit(0)
  }
  guard args.count >= 3 else {
    fail("Usage: sim-hid <serve|tap|swipe|type|home|lock|ping|delete|enter|orient> <udid> ...")
  }
  try runtime.run(command: args[1], udid: args[2], rest: Array(args.dropFirst(3)))
  print("ok")
} catch {
  fail(String(describing: error))
}
