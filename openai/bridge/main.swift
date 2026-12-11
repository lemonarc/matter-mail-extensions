// Matter Mail plugin bridge: passes the assistant's MCP messages (newline-delimited JSON-RPC on stdin/stdout) to Matter
// Mail's server on this Mac (Streamable HTTP at http://127.0.0.1:<port>/mcp).
//
// The first time, there is no key: the bridge offers one tool, connect_matter_mail, which asks Matter Mail for a
// connection. Matter Mail shows the request on screen; when the user chooses Allow it hands this bridge its own key,
// which is kept in a file only this user can read. If Matter Mail later forgets the connection (removed in Settings),
// the bridge drops the key and offers connect_matter_mail again.
//
// Foundation only. Nothing is logged except errors, and never a message's content or a key.

import Foundation

let version = "1.0.0"
let supportedProtocols = ["2025-06-18", "2025-03-26", "2024-11-05"]
let connectTool = "connect_matter_mail"
let environment = ProcessInfo.processInfo.environment

func envInt(_ name: String, _ fallback: Int) -> Int {
    if let raw = environment[name], let value = Int(raw), value > 0 { return value }
    return fallback
}

let port = envInt("MATTER_MAIL_PORT", 47831)
let base = "http://127.0.0.1:\(port)"
let envKey = (environment["MATTER_MAIL_KEY"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
/// How long one connect_matter_mail call waits for the user to answer in Matter Mail before it returns.
let waitMs = envInt("MATTER_MAIL_CONNECT_WAIT_MS", 45_000)
let pollMs = envInt("MATTER_MAIL_POLL_MS", 1_000)

enum Text {
    static let notOpen =
        "Matter Mail isn't answering. Open Matter Mail on this Mac and check that AI assistants is switched on in Settings ▸ Integrations, then try again."
    static let tooOld = "This version of Matter Mail can't connect assistants this way yet. Update Matter Mail, then try again."
    static let busy = "Matter Mail is already asking about another connection. Answer that one in Matter Mail first, then try again."
    static let denied = "You chose Don't Allow in Matter Mail, so it isn't connected. Ask again whenever you like."
    static let expired = "The request in Matter Mail timed out before anyone answered it. Call connect_matter_mail to ask again."
    static let notConnected =
        "Matter Mail isn't connected to this assistant yet. Call connect_matter_mail; Matter Mail will ask the user to allow it."
    static let forgotten =
        "Matter Mail no longer has this connection (it was removed in Matter Mail's settings). Call connect_matter_mail to connect again."
    static let envKeyRefused =
        "Matter Mail didn't accept the key in MATTER_MAIL_KEY. Remove that setting to connect with connect_matter_mail instead."
    static let unreadable = "Matter Mail sent a reply this plugin couldn't read."
}

typealias JSON = [String: Any]

// MARK: - Output

let outputLock = NSLock()

func write(_ message: Any) {
    guard let data = try? JSONSerialization.data(withJSONObject: message, options: [.withoutEscapingSlashes]) else { return }
    outputLock.lock()
    FileHandle.standardOutput.write(data + Data("\n".utf8))
    outputLock.unlock()
}

func reply(_ id: Any?, _ result: Any) {
    write(["jsonrpc": "2.0", "id": id ?? NSNull(), "result": result])
}

func replyError(_ id: Any?, _ code: Int, _ message: String) {
    write(["jsonrpc": "2.0", "id": id ?? NSNull(), "error": ["code": code, "message": message]])
}

func toolText(_ id: Any?, _ text: String, isError: Bool = false) {
    reply(id, ["content": [["type": "text", "text": text]], "isError": isError])
}

func toolsChanged() {
    write(["jsonrpc": "2.0", "method": "notifications/tools/list_changed"])
}

func logError(_ text: String) {
    FileHandle.standardError.write(Data("Matter Mail plugin: \(text)\n".utf8))
}

// MARK: - HTTP

let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.connectionProxyDictionary = [:]
    configuration.timeoutIntervalForRequest = 600
    configuration.timeoutIntervalForResource = 3600
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    return URLSession(configuration: configuration)
}()

/// Status 0 when Matter Mail couldn't be reached.
func fetch(_ method: String, _ path: String, headers: [String: String], body: Data?) async -> (status: Int, data: Data) {
    var request = URLRequest(url: URL(string: base + path)!)
    request.httpMethod = method
    request.httpBody = body
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    do {
        let (data, response) = try await session.data(for: request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    } catch {
        return (0, Data())
    }
}

func parse(_ data: Data) -> Any? {
    guard !data.isEmpty else { return nil }
    return try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
}

enum PostResult {
    case ok(Any?)
    case accepted
    case unreachable
    case unauthorized
    case error(status: Int, json: Any?)
}

final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func run(_ action: () -> Void) {
        lock.lock()
        let first = !done
        done = true
        lock.unlock()
        if first { action() }
    }
}

// MARK: - The bridge

actor Bridge {
    var clientInfo: JSON?
    var protocolVersion: String?
    var key: String? = envKey.isEmpty ? nil : envKey
    var keyFromEnv = !envKey.isEmpty
    var pairing: Pairing?
    var offeredConnectTool = false

    final class Pairing: @unchecked Sendable {
        let request: String
        let code: String?
        let expiresAt: Date
        var outcome: String?
        var settled: Task<String, Never>!

        init(request: String, code: String?, expiresAt: Date) {
            self.request = request
            self.code = code
            self.expiresAt = expiresAt
        }
    }

    // MARK: Key file

    func keyFile() -> URL {
        if let file = environment["MATTER_MAIL_KEY_FILE"], !file.isEmpty { return URL(fileURLWithPath: file) }
        let dir: URL
        if let data = environment["PLUGIN_DATA"], !data.isEmpty {
            dir = URL(fileURLWithPath: data)
        } else {
            let config = environment["XDG_CONFIG_HOME"].flatMap { $0.isEmpty ? nil : $0 }
                ?? (NSHomeDirectory() as NSString).appendingPathComponent(".config")
            dir = URL(fileURLWithPath: config).appendingPathComponent("matter-mail")
        }
        return dir.appendingPathComponent("assistant-keys.json")
    }

    func clientSlug() -> String {
        let name = (clientInfo?["name"] as? String) ?? (clientInfo?["title"] as? String) ?? "assistant"
        var slug = ""
        var lastWasDash = false
        for scalar in name.lowercased().unicodeScalars {
            if (scalar >= "a" && scalar <= "z") || (scalar >= "0" && scalar <= "9") {
                slug.unicodeScalars.append(scalar)
                lastWasDash = false
            } else if !lastWasDash {
                slug += "-"
                lastWasDash = true
            }
        }
        slug = slug.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        return slug.isEmpty ? "assistant" : slug
    }

    func readKeys() -> JSON {
        guard let data = try? Data(contentsOf: keyFile()),
              let json = parse(data) as? JSON, json["connections"] is JSON
        else { return ["version": 1, "connections": JSON()] }
        return json
    }

    func writeKeys(_ data: JSON) throws {
        let file = keyFile()
        let manager = FileManager.default
        try manager.createDirectory(
            at: file.deletingLastPathComponent(),
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let temp = file.deletingLastPathComponent()
            .appendingPathComponent("\(file.lastPathComponent).\(ProcessInfo.processInfo.processIdentifier).tmp")
        var bytes = try JSONSerialization.data(withJSONObject: data, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        bytes.append(Data("\n".utf8))
        // Created 0600 before anything is written, so the key is never readable by others, even for a moment.
        let fd = open(temp.path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission) }
        fchmod(fd, 0o600)
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        try handle.write(contentsOf: bytes)
        try handle.close()
        guard rename(temp.path, file.path) == 0 else {
            unlink(temp.path)
            throw CocoaError(.fileWriteUnknown)
        }
    }

    func loadKey() {
        guard !keyFromEnv else { return }
        let saved = (readKeys()["connections"] as? JSON)?[clientSlug()] as? JSON
        let value = (saved?["key"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        key = value.isEmpty ? nil : value
    }

    func saveKey(_ newKey: String) {
        key = newKey
        keyFromEnv = false
        do {
            var data = readKeys()
            var connections = data["connections"] as? JSON ?? [:]
            connections[clientSlug()] = ["key": newKey, "savedAt": ISO8601DateFormatter().string(from: Date())]
            data["connections"] = connections
            try writeKeys(data)
        } catch {
            logError("couldn't save the connection (\(error.localizedDescription)); it lasts until the assistant restarts.")
        }
    }

    func forgetKey() {
        key = nil
        guard !keyFromEnv else { return }
        var data = readKeys()
        var connections = data["connections"] as? JSON ?? [:]
        guard connections[clientSlug()] != nil else { return }
        connections[clientSlug()] = nil
        data["connections"] = connections
        try? writeKeys(data)
    }

    // MARK: Matter Mail's server

    /// POSTs one JSON-RPC message to /mcp.
    func post(_ body: Data) async -> PostResult {
        var headers = [
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Authorization": "Bearer \(key ?? "")",
        ]
        if let protocolVersion { headers["MCP-Protocol-Version"] = protocolVersion }
        let response = await fetch("POST", "/mcp", headers: headers, body: body)
        switch response.status {
        case 0: return .unreachable
        case 401: return .unauthorized
        case 202, 204: return .accepted
        case 200..<300: return .ok(parse(response.data))
        default: return .error(status: response.status, json: parse(response.data))
        }
    }

    func post(_ message: Any) async -> PostResult {
        guard let data = try? JSONSerialization.data(withJSONObject: message, options: [.withoutEscapingSlashes]) else {
            return .error(status: 0, json: nil)
        }
        return await post(data)
    }

    // MARK: Connecting

    /// Asks Matter Mail for a connection, or says why it can't.
    func startPairing() async -> Result<Pairing, PairingFailure> {
        let body: JSON = [
            "client": [
                "name": clientInfo?["name"] as? String ?? "assistant",
                "title": clientInfo?["title"] as? String ?? clientInfo?["name"] as? String ?? "An AI assistant",
                "version": clientInfo?["version"] as? String ?? NSNull(),
            ] as JSON,
            "plugin": ["name": "matter-mail", "version": version],
        ]
        let data = try? JSONSerialization.data(withJSONObject: body)
        let started = await fetch(
            "POST", "/pair",
            headers: ["Content-Type": "application/json", "Accept": "application/json"],
            body: data
        )
        switch started.status {
        case 0: return .failure(PairingFailure(Text.notOpen))
        case 404, 405: return .failure(PairingFailure(Text.tooOld))
        case 429: return .failure(PairingFailure(Text.busy))
        case 403, 503: return .failure(PairingFailure(Text.notOpen))
        default: break
        }
        let json = parse(started.data) as? JSON
        guard started.status == 200 || started.status == 202, let request = json?["request"] as? String else {
            return .failure(PairingFailure("Matter Mail answered \(started.status) when asked to connect."))
        }
        let expiresIn = (json?["expiresIn"] as? NSNumber)?.doubleValue ?? 120
        let pairing = Pairing(request: request, code: json?["code"] as? String, expiresAt: Date().addingTimeInterval(expiresIn))
        pairing.settled = Task { await self.poll(pairing) }
        return .success(pairing)
    }

    struct PairingFailure: Error {
        let text: String
        init(_ text: String) { self.text = text }
    }

    private func poll(_ pairing: Pairing) async -> String {
        let escaped = pairing.request.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? pairing.request
        while Date() < pairing.expiresAt.addingTimeInterval(5) {
            try? await Task.sleep(nanoseconds: UInt64(pollMs) * 1_000_000)
            let polled = await fetch("GET", "/pair/\(escaped)", headers: ["Accept": "application/json"], body: nil)
            let json = parse(polled.data) as? JSON
            let status = json?["status"] as? String
            if polled.status == 200, status == "approved",
               let newKey = (json?["key"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !newKey.isEmpty
            {
                saveKey(newKey)
                toolsChanged()
                pairing.outcome = "approved"
                return "approved"
            }
            if polled.status == 200, status == "denied" {
                pairing.outcome = "denied"
                return "denied"
            }
            if polled.status == 404 || polled.status == 410 || (polled.status == 200 && status == "expired") {
                pairing.outcome = "expired"
                return "expired"
            }
            // Pending, or Matter Mail was busy or quit for a moment: keep asking until the request runs out.
        }
        pairing.outcome = "expired"
        return "expired"
    }

    enum ToolNames {
        case ok([String])
        case failed(PostResult)
    }

    func listRemoteToolNames() async -> ToolNames {
        let result = await post(["jsonrpc": "2.0", "id": "matter-mail-plugin-check", "method": "tools/list"] as JSON)
        guard case .ok(let json) = result else { return .failed(result) }
        let tools = ((json as? JSON)?["result"] as? JSON)?["tools"] as? [JSON] ?? []
        return .ok(tools.compactMap { $0["name"] as? String })
    }

    func connectedText(_ names: [String]) -> String {
        let list = names.isEmpty ? "" : " Its tools: \(names.joined(separator: ", "))."
        return "Matter Mail is connected.\(list) If they don't show up yet, start a new conversation."
    }

    func connect(_ id: Any?, _ params: JSON?) async {
        if key != nil {
            switch await listRemoteToolNames() {
            case .ok(let names):
                toolsChanged()
                toolText(id, connectedText(names))
                return
            case .failed(.unreachable):
                toolText(id, Text.notOpen, isError: true)
                return
            case .failed(.unauthorized):
                if keyFromEnv {
                    toolText(id, Text.envKeyRefused, isError: true)
                    return
                }
                forgetKey()
            case .failed(.error(let status, _)):
                toolText(id, "Matter Mail answered \(status).", isError: true)
                return
            case .failed:
                toolText(id, Text.unreadable, isError: true)
                return
            }
        }

        if pairing == nil || pairing?.outcome != nil || Date() > pairing!.expiresAt {
            switch await startPairing() {
            case .failure(let failure):
                pairing = nil
                toolText(id, failure.text, isError: true)
                return
            case .success(let started):
                pairing = started
            }
        }
        guard let current = pairing else { return }
        let codeNote = current.code.map { " It shows the code \($0); check it matches before choosing Allow." } ?? ""

        if let meta = params?["_meta"] as? JSON, let progressToken = meta["progressToken"] {
            write([
                "jsonrpc": "2.0",
                "method": "notifications/progress",
                "params": [
                    "progressToken": progressToken,
                    "progress": 0,
                    "message": "Matter Mail is asking you to allow this connection.\(codeNote)",
                ] as JSON,
            ])
        }

        // Whichever comes first: the user's answer, or the time one call may wait (the request itself keeps going).
        let settled = current.settled!
        let outcome: String? = await withCheckedContinuation { continuation in
            let once = Once()
            Task { let value = await settled.value; once.run { continuation.resume(returning: value) } }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(waitMs) * 1_000_000)
                once.run { continuation.resume(returning: nil) }
            }
        }
        switch outcome {
        case "approved":
            if case .ok(let names) = await listRemoteToolNames() {
                toolText(id, connectedText(names))
            } else {
                toolText(id, connectedText([]))
            }
        case "denied":
            toolText(id, Text.denied, isError: true)
        case "expired":
            toolText(id, Text.expired, isError: true)
        default:
            toolText(
                id,
                "Matter Mail is showing a request to connect this assistant.\(codeNote) Ask the user to choose Allow there, then call connect_matter_mail again to finish."
            )
        }
    }

    static let connectToolDefinition: JSON = [
        "name": connectTool,
        "title": "Connect Matter Mail",
        "description":
            "Connect this assistant to the Matter Mail app on this Mac. Matter Mail asks the user to allow the connection; once they do, Matter Mail's mail and matter tools become available. Call it when the user wants to use Matter Mail and its other tools aren't listed, or after Matter Mail says it isn't connected.",
        "inputSchema": ["type": "object", "properties": JSON(), "additionalProperties": false] as JSON,
        "annotations": ["readOnlyHint": false, "destructiveHint": false, "openWorldHint": false, "idempotentHint": true],
    ]

    // MARK: Messages

    func localInitialize(_ id: Any?, _ params: JSON?) {
        let requested = params?["protocolVersion"] as? String
        let chosen = requested.flatMap { supportedProtocols.contains($0) ? $0 : nil } ?? supportedProtocols[0]
        protocolVersion = chosen
        reply(id, [
            "protocolVersion": chosen,
            "capabilities": ["tools": ["listChanged": true]],
            "serverInfo": ["name": "Matter Mail", "version": version],
            "instructions": key != nil
                ? "Matter Mail is installed but isn't answering right now. If a tool says so, ask the user to open Matter Mail."
                : Text.notConnected,
        ] as JSON)
    }

    /// Writes a forwarded reply, passing on Matter Mail's own JSON-RPC errors (for example an unsupported protocol version).
    func relay(_ id: Any?, _ result: PostResult, isInitialize: Bool) {
        switch result {
        case .accepted:
            return
        case .error(let status, let json):
            guard id != nil else { return }
            if let error = (json as? JSON)?["error"] {
                write(["jsonrpc": "2.0", "id": id!, "error": error])
            } else {
                replyError(id, -32000, "Matter Mail answered \(status).")
            }
        case .ok(let json):
            guard let json else {
                if id != nil { replyError(id, -32000, Text.unreadable) }
                return
            }
            var replies: [Any] = (json as? [Any]) ?? [json]
            for index in replies.indices {
                guard var object = replies[index] as? JSON, var value = object["result"] as? JSON else { continue }
                if let version = value["protocolVersion"] as? String { protocolVersion = version }
                if isInitialize, var capabilities = value["capabilities"] as? JSON {
                    // The bridge itself may change the tool list (when the connection is removed), so say it can.
                    var tools = capabilities["tools"] as? JSON ?? [:]
                    tools["listChanged"] = true
                    capabilities["tools"] = tools
                    value["capabilities"] = capabilities
                    object["result"] = value
                    replies[index] = object
                }
            }
            write(json is [Any] ? replies : replies[0])
        case .unreachable, .unauthorized:
            return
        }
    }

    func answerUnconnected(_ id: Any?, _ method: String, _ text: String) {
        switch method {
        case "tools/list":
            offeredConnectTool = true
            reply(id, ["tools": [Self.connectToolDefinition]])
        case "tools/call":
            toolText(id, text, isError: true)
        case "resources/list":
            reply(id, ["resources": [Any]()])
        case "resources/templates/list":
            reply(id, ["resourceTemplates": [Any]()])
        case "prompts/list":
            reply(id, ["prompts": [Any]()])
        default:
            replyError(id, -32000, text)
        }
    }

    func handle(_ message: Any) async {
        guard let message = message as? JSON else {
            replyError(nil, -32600, "Invalid Request")
            return
        }
        let id = message["id"]
        let method = message["method"] as? String
        let params = message["params"] as? JSON
        let isRequest = id != nil && method != nil
        let isNotification = id == nil && method != nil

        if method == "initialize" {
            clientInfo = params?["clientInfo"] as? JSON
            loadKey()
            if key != nil {
                let result = await post(message)
                if case .unauthorized = result, !keyFromEnv { forgetKey() }
                switch result {
                case .unreachable, .unauthorized: break
                default:
                    relay(id, result, isInitialize: true)
                    return
                }
            }
            localInitialize(id, params)
            return
        }

        if isNotification {
            if key != nil { _ = await post(message) }
            return
        }
        guard isRequest, let method else {
            // A reply from the assistant to a request the server made: Matter Mail makes none, so there's nothing to pass on.
            if key != nil, message["result"] != nil || message["error"] != nil { _ = await post(message) }
            return
        }

        if method == "ping" {
            reply(id, JSON())
            return
        }
        if method == "tools/call", params?["name"] as? String == connectTool {
            await connect(id, params)
            return
        }
        guard key != nil else {
            answerUnconnected(id, method, Text.notConnected)
            return
        }

        let result = await post(message)
        switch result {
        case .unreachable:
            answerUnconnected(id, method, Text.notOpen)
            return
        case .unauthorized:
            if keyFromEnv {
                answerUnconnected(id, method, Text.envKeyRefused)
                return
            }
            forgetKey()
            toolsChanged()
            answerUnconnected(id, method, Text.forgotten)
            return
        case .ok:
            if method == "tools/list" { offeredConnectTool = false }
        default:
            break
        }
        relay(id, result, isInitialize: false)
    }
}

// MARK: - Main loop

// Messages are handled side by side, so a connect_matter_mail call waiting for the user doesn't hold up anything
// else; replies carry the request's id.
let bridge = Bridge()
let inFlight = DispatchGroup()

func dispatch(_ line: Data) {
    guard !line.allSatisfy({ $0 == 0x20 || $0 == 0x09 || $0 == 0x0D }) else { return }
    guard let parsed = try? JSONSerialization.jsonObject(with: line, options: [.fragmentsAllowed]) else {
        replyError(nil, -32700, "Parse error")
        return
    }
    let messages = (parsed as? [Any]) ?? [parsed]
    for message in messages {
        inFlight.enter()
        Task {
            await bridge.handle(message)
            inFlight.leave()
        }
    }
}

Thread.detachNewThread {
    var buffer = Data()
    let input = FileHandle.standardInput
    while true {
        let chunk = input.availableData
        if chunk.isEmpty { break }
        buffer.append(chunk)
        while let newline = buffer.firstIndex(of: 0x0A) {
            dispatch(buffer[buffer.startIndex..<newline])
            buffer.removeSubrange(buffer.startIndex...newline)
        }
    }
    if !buffer.isEmpty { dispatch(buffer) }
    inFlight.notify(queue: .main) { exit(0) }
}

dispatchMain()
