import AppKit
import Darwin
import Foundation

struct RelayClaudeStatusInput: Decodable {
    let context: RelayStateContext
    let httpPort: Int?
    let socksPort: Int?
}

struct RelayClaudeLaunchInput: Decodable {
    let context: RelayStateContext
    let httpPort: Int
    let socksPort: Int?
    let replaceUnprotected: Bool?
    let onlyIfUnprotected: Bool?
}

struct RelayClaudeSocketAudit: Encodable, Equatable {
    let inspected: Bool
    let processCount: Int
    let proxiedCount: Int
    let loopbackCount: Int
    let directExternalTcp: Int
    let directExternalUdp: Int
    let directExternalIpv6: Int

    static let empty = RelayClaudeSocketAudit(
        inspected: false,
        processCount: 0,
        proxiedCount: 0,
        loopbackCount: 0,
        directExternalTcp: 0,
        directExternalUdp: 0,
        directExternalIpv6: 0
    )

    var hasDirectExternal: Bool {
        directExternalTcp > 0 || directExternalUdp > 0 || directExternalIpv6 > 0
    }
}

struct RelayClaudeCodeAudit: Encodable, Equatable {
    let exists: Bool
    let configuredProxy: String?
    let allFourMatch: Bool
    let pinnedToDedicated: Bool
    let noProxySafe: Bool
    let allProxySafe: Bool
    let browserPinned: Bool
}

struct RelayClaudeDesktopStatus: Encodable, Equatable {
    let installed: Bool
    let desktopState: String
    let runningProxyServer: String?
    let expectedProxyServer: String?
    let matchesExpectedProxy: Bool
    let failClosedArguments: [String]
    let claudeCode: RelayClaudeCodeAudit
    let socketAudit: RelayClaudeSocketAudit
    let warnings: [String]
}

struct RelayClaudeLaunchResult: Encodable, Equatable {
    let status: String
    let proxyServer: String
    let httpPort: Int
    let socksPort: Int?
    let arguments: [String]
    let warnings: [String]
    let preLaunchSocketAudit: RelayClaudeSocketAudit?

    init(status: String, proxyServer: String, httpPort: Int, socksPort: Int?,
         arguments: [String], warnings: [String],
         preLaunchSocketAudit: RelayClaudeSocketAudit? = nil) {
        self.status = status
        self.proxyServer = proxyServer
        self.httpPort = httpPort
        self.socksPort = socksPort
        self.arguments = arguments
        self.warnings = warnings
        self.preLaunchSocketAudit = preLaunchSocketAudit
    }
}

struct RelayClaudeProcess: Equatable {
    let pid: Int32
    let executablePath: String
    let arguments: [String]
}

struct RelayClaudeEnvironment {
    var claudeInstalled: () -> Bool
    var runningProcesses: () throws -> [RelayClaudeProcess]
    var activateRunning: () -> Bool
    var terminateRunning: () -> Bool
    var launchApp: (_ arguments: [String], _ environment: [String: String]) async throws -> Void
    var inspectSockets: (_ expectedHttpPort: Int?, _ expectedSocksPort: Int?) -> RelayClaudeSocketAudit
    var pollIntervalNanoseconds: UInt64

    @MainActor static var live: Self {
        let appURL = RelayDesktopInspection.claudeURL
        let bundleID = "com.anthropic.claudefordesktop"
        let executablePath = appURL.appendingPathComponent("Contents/MacOS/Claude").path
        return Self(
            claudeInstalled: {
                guard let bundle = Bundle(url: appURL),
                      bundle.bundleIdentifier == bundleID,
                      let exec = bundle.executableURL else { return false }
                return FileManager.default.isExecutableFile(atPath: exec.path)
            },
            runningProcesses: {
                try RelayClaudeLauncher.liveClaudeProcesses(expectedExecutable: executablePath)
            },
            activateRunning: {
                guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first else {
                    return false
                }
                return app.activate(options: [.activateIgnoringOtherApps])
            },
            terminateRunning: {
                let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
                guard !apps.isEmpty else { return true }
                var requested = false
                for app in apps {
                    if app.terminate() { requested = true }
                }
                return requested
            },
            launchApp: { arguments, environment in
                let identity = RelayDesktopIdentity(bundleIdentifier: bundleID, appURL: appURL.absoluteString)
                guard RelayDesktopLive.identityAvailable(identity) else {
                    throw AssistantError("Claude 应用身份无法确认。")
                }
                let config = NSWorkspace.OpenConfiguration()
                config.activates = true
                config.createsNewApplicationInstance = false
                config.arguments = arguments
                config.environment = environment
                let launchedApp = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<NSRunningApplication, Error>) in
                    NSWorkspace.shared.openApplication(at: appURL, configuration: config) { app, error in
                        if let app, error == nil {
                            continuation.resume(returning: app)
                        } else {
                            continuation.resume(throwing: AssistantError("安全启动 Claude 桌面应用失败。"))
                        }
                    }
                }
                try? await Task.sleep(nanoseconds: 500_000_000)
                if launchedApp.isTerminated {
                    throw AssistantError("Claude 桌面应用启动后立即退出，请检查启动参数或应用日志。")
                }
            },
            inspectSockets: { expectedHttpPort, expectedSocksPort in
                RelayClaudeLauncher.liveClaudeSocketAudit(
                    appBundlePrefix: appURL.path + "/",
                    expectedHttpPort: expectedHttpPort,
                    expectedSocksPort: expectedSocksPort
                )
            },
            pollIntervalNanoseconds: 150_000_000
        )
    }
}

/// Fail-closed launcher and live argv auditor for Claude Desktop & Claude Code.
/// Without a paid Apple Developer ID Network Extension, pinning Electron/Chromium's
/// proxy (`socks5://` / `http://` single-hop with no DIRECT fallback, where Chromium
/// resolves hostnames remotely via SOCKS5 ATYP=DOMAINNAME or HTTP CONNECT), bypass
/// list, QUIC, WebRTC, and Node env variables guarantees Claude stays offline instead
/// of falling back to direct internet whenever Relay stops or the fixed proxy node
/// disconnects. Note: `--host-resolver-rules` is intentionally omitted because Claude
/// Desktop's built-in CLI switch blocklist rejects it and exits with code 1.
enum RelayClaudeLauncher {
    static let bundleIdentifier = "com.anthropic.claudefordesktop"
    static let proxyBypassList = "127.0.0.1;localhost;[::1]"
    static let disableQuicFlag = "--disable-quic"
    static let webrtcFlag = "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"

    private static let unsafeNoProxyTokens: Set<String> = [
        "*", ".*", ".com", "com", ".ai", "ai",
        "claude.ai", ".claude.ai", "*.claude.ai",
        "claude.com", ".claude.com", "*.claude.com",
        "anthropic.com", ".anthropic.com", "*.anthropic.com",
        "claudeusercontent.com", ".claudeusercontent.com", "*.claudeusercontent.com",
        "0.0.0.0/0", "::/0"
    ]

    static func isUnsafeNoProxyToken(_ rawToken: String) -> Bool {
        let lower = rawToken.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.isEmpty { return false }
        let cidr = lower.split(separator: "/", omittingEmptySubsequences: false)
        if cidr.count == 2, Int(cidr[1]) == 0 { return true }
        var host = lower
        if !host.contains("/") {
            if host.hasPrefix("["), let close = host.firstIndex(of: "]") {
                host = String(host[host.index(after: host.startIndex)..<close])
            } else if host.filter({ $0 == ":" }).count == 1 {
                host = host.components(separatedBy: ":")[0]
            }
        }
        host = host.trimmingCharacters(in: CharacterSet(charactersIn: ".*"))
        if host.isEmpty || host.contains("*") { return true }
        if unsafeNoProxyTokens.contains(host) { return true }
        return NetworkConfiguration.claudeDomains.contains { ai in
            host == ai || host.hasSuffix("." + ai) || ai.hasSuffix("." + host)
        }
    }

    static func redactProxyCredentials(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if var components = URLComponents(string: trimmed), components.scheme != nil, components.host != nil {
            let hadCreds = components.user != nil || components.password != nil
            components.user = nil
            components.password = nil
            components.query = nil
            components.fragment = nil
            if let sanitized = components.string, !sanitized.isEmpty {
                return hadCreds ? "\(sanitized)（已隐藏凭据）" : sanitized
            }
        }
        if trimmed.contains("@") {
            let stripped = trimmed.replacingOccurrences(
                of: "(://)[^/@\\s]+@",
                with: "$1***@",
                options: .regularExpression
            )
            if stripped != trimmed { return stripped }
            return "[已隐藏含认证信息的代理地址]"
        }
        return trimmed
    }

    static func validatePorts(httpPort: Int, socksPort: Int?) throws {
        guard (1024...65535).contains(httpPort) else {
            throw AssistantError("专用 HTTP 端口无效。")
        }
        if let socksPort {
            guard (1024...65535).contains(socksPort), socksPort != httpPort else {
                throw AssistantError("专用 SOCKS 端口无效。")
            }
        }
    }

    static func proxyServer(httpPort: Int, socksPort: Int?) throws -> String {
        try validatePorts(httpPort: httpPort, socksPort: socksPort)
        if let socksPort {
            return "socks5://127.0.0.1:\(socksPort)"
        }
        return "http://127.0.0.1:\(httpPort)"
    }

    static func arguments(httpPort: Int, socksPort: Int?) throws -> [String] {
        let server = try proxyServer(httpPort: httpPort, socksPort: socksPort)
        return [
            "--proxy-server=\(server)",
            "--proxy-bypass-list=\(proxyBypassList)",
            disableQuicFlag,
            webrtcFlag
        ]
    }

    static func environment(httpPort: Int, socksPort: Int?) throws -> [String: String] {
        try validatePorts(httpPort: httpPort, socksPort: socksPort)
        let httpURL = "http://127.0.0.1:\(httpPort)"
        var env: [String: String] = [
            "HTTP_PROXY": httpURL,
            "HTTPS_PROXY": httpURL,
            "http_proxy": httpURL,
            "https_proxy": httpURL,
            "NO_PROXY": "127.0.0.1,localhost,::1,[::1]",
            "no_proxy": "127.0.0.1,localhost,::1,[::1]",
            // Ensure Node.js 22+ built-in fetch/http inside Electron & MCP child processes obey HTTP(S)_PROXY.
            "NODE_USE_ENV_PROXY": "1"
        ]
        if let socksPort {
            let socksURL = "socks5h://127.0.0.1:\(socksPort)"
            env["ALL_PROXY"] = socksURL
            env["all_proxy"] = socksURL
        }
        return env
    }

    /// Inspect a single main Claude process's argv. Returns the locked proxy server
    /// ONLY when every fail-closed flag is present and no proxy bypass/override exists.
    static func verifiedProxyServer(in argv: [String]) -> String? {
        func values(for flag: String) -> [String]? {
            var found: [String] = []
            let prefix = flag + "="
            var index = 0
            while index < argv.count {
                let item = argv[index]
                if item.hasPrefix(prefix) {
                    found.append(String(item.dropFirst(prefix.count)))
                } else if item == flag {
                    guard index + 1 < argv.count else { return nil }
                    found.append(argv[index + 1])
                    index += 1
                }
                index += 1
            }
            return found
        }
        // Any disabling, auto-detection, or QUIC re-enable switch weakens fail-closed behavior.
        let forbiddenPrefixes = ["--no-proxy-server", "--proxy-pac-url", "--proxy-auto-detect", "--enable-quic"]
        if argv.contains(where: { arg in forbiddenPrefixes.contains(where: { arg == $0 || arg.hasPrefix($0 + "=") }) }) {
            return nil
        }
        if argv.contains(where: { arg in
            let lower = arg.lowercased()
            return lower == "--disable-quic=false" || lower == "--disable-quic=0"
        }) {
            return nil
        }
        guard let servers = values(for: "--proxy-server"), servers.count == 1,
              let bypasses = values(for: "--proxy-bypass-list"), bypasses == [proxyBypassList],
              let webrtcPolicies = values(for: "--force-webrtc-ip-handling-policy"),
              webrtcPolicies == ["disable_non_proxied_udp"],
              argv.contains(disableQuicFlag) else {
            return nil
        }
        let server = servers[0]
        guard server.range(of: "^(?:socks5|http)://127\\.0\\.0\\.1:[0-9]{4,5}$", options: .regularExpression) != nil,
              let port = Int(server.split(separator: ":").last ?? ""),
              (1024...65535).contains(port) else {
            return nil
        }
        return server
    }

    static func liveClaudeProcesses(expectedExecutable: String) throws -> [RelayClaudeProcess] {
        let minimum = proc_listpids(UInt32(PROC_UID_ONLY), getuid(), nil, 0)
        guard minimum > 0, minimum < 4_000_000 else { throw AssistantError("进程列表不可读取。") }
        var pids = [Int32](repeating: 0, count: Int(minimum) / 4 + 512)
        let capacity = Int32(pids.count * 4)
        let size = pids.withUnsafeMutableBytes { proc_listpids(UInt32(PROC_UID_ONLY), getuid(), $0.baseAddress, capacity) }
        guard size > 0, size < capacity, size % 4 == 0 else { throw AssistantError("进程列表不完整。") }
        let canonicalExpected = NetworkConfiguration.canonicalPath(URL(fileURLWithPath: expectedExecutable))
        var result: [RelayClaudeProcess] = []
        for pid in pids.prefix(Int(size) / 4) where pid > 0 {
            var pathBuffer = [CChar](repeating: 0, count: 4096)
            if proc_pidpath(pid, &pathBuffer, UInt32(pathBuffer.count)) <= 0 {
                if errno == ESRCH { continue }
                continue
            }
            let path = String(cString: pathBuffer)
            guard path == expectedExecutable || NetworkConfiguration.canonicalPath(URL(fileURLWithPath: path)) == canonicalExpected else {
                continue
            }
            let args: [String]
            do {
                args = try RelayBrowserProcesses.arguments(of: pid)
            } catch {
                if kill(pid, 0) != 0 && errno == ESRCH { continue }
                throw AssistantError("无法读取 Claude 进程启动参数。")
            }
            // Skip Chromium helper processes; only main Electron processes own network policy.
            if args.contains(where: { $0.hasPrefix("--type=") }) { continue }
            result.append(RelayClaudeProcess(pid: pid, executablePath: path, arguments: args))
        }
        return result.sorted { $0.pid < $1.pid }
    }

    private static func isIPv4Loopback(_ addr: in_addr) -> Bool {
        (UInt32(bigEndian: addr.s_addr) >> 24) == 127
    }

    private static func isIPv4Unspecified(_ addr: in_addr) -> Bool {
        addr.s_addr == 0
    }

    private static func isIPv6Loopback(_ addr: in6_addr) -> Bool {
        var copy = addr
        return withUnsafeBytes(of: &copy) { raw in
            guard raw.count == 16 else { return false }
            let isLocal = (0..<15).allSatisfy { raw[$0] == 0 } && raw[15] == 1
            if isLocal { return true }
            // IPv4-mapped IPv6 loopback ::ffff:127.0.0.0/104
            return (0..<10).allSatisfy { raw[$0] == 0 } && raw[10] == 0xff && raw[11] == 0xff && raw[12] == 127
        }
    }

    private static func isIPv6Unspecified(_ addr: in6_addr) -> Bool {
        var copy = addr
        return withUnsafeBytes(of: &copy) { raw in raw.allSatisfy { $0 == 0 } }
    }

    /// Pure Darwin libproc live socket audit over Claude.app and all transitive child
    /// processes owned by the current UID. Zero subprocesses and zero network traffic.
    static func liveClaudeSocketAudit(
        appBundlePrefix: String,
        expectedHttpPort: Int?,
        expectedSocksPort: Int?
    ) -> RelayClaudeSocketAudit {
        let minimum = proc_listpids(UInt32(PROC_UID_ONLY), getuid(), nil, 0)
        guard minimum > 0, minimum < 4_000_000 else { return .empty }
        var pids = [Int32](repeating: 0, count: Int(minimum) / 4 + 512)
        let pidCap = Int32(pids.count * 4)
        let size = pids.withUnsafeMutableBytes { proc_listpids(UInt32(PROC_UID_ONLY), getuid(), $0.baseAddress, pidCap) }
        guard size > 0, size < pidCap, size % 4 == 0 else { return .empty }
        let userPids = Array(pids.prefix(Int(size) / 4)).filter { $0 > 0 }

        let canonicalPrefix = NetworkConfiguration.canonicalPath(URL(fileURLWithPath: appBundlePrefix)) + "/"
        var claudePids = Set<Int32>()
        var childrenByParent: [Int32: [Int32]] = [:]

        for pid in userPids {
            var bsd = proc_bsdshortinfo()
            let bsdSize = proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &bsd, Int32(MemoryLayout<proc_bsdshortinfo>.size))
            if bsdSize == MemoryLayout<proc_bsdshortinfo>.size {
                childrenByParent[Int32(bsd.pbsi_ppid), default: []].append(pid)
            }
            var pathBuffer = [CChar](repeating: 0, count: 4096)
            if proc_pidpath(pid, &pathBuffer, UInt32(pathBuffer.count)) > 0 {
                let path = String(cString: pathBuffer)
                if path.hasPrefix(appBundlePrefix) ||
                    NetworkConfiguration.canonicalPath(URL(fileURLWithPath: path)).hasPrefix(canonicalPrefix) {
                    claudePids.insert(pid)
                }
            }
        }
        // Expand to transitive child processes (e.g. MCP helpers spawned by Claude).
        var queue = Array(claudePids)
        while let current = queue.popLast() {
            for child in childrenByParent[current] ?? [] where !claudePids.contains(child) {
                claudePids.insert(child)
                queue.append(child)
            }
        }

        var expectedPorts = Set<UInt16>()
        if let p = expectedHttpPort, (1024...65535).contains(p) { expectedPorts.insert(UInt16(p)) }
        if let p = expectedSocksPort, (1024...65535).contains(p) { expectedPorts.insert(UInt16(p)) }

        var proxied = 0, loopback = 0, directTcp = 0, directUdp = 0, directIpv6 = 0
        var auditIncomplete = false
        let expectedSocketInfoSize = Int32(MemoryLayout<socket_fdinfo>.stride)
        for pid in claudePids {
            let fdBufSize = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nil, 0)
            guard fdBufSize > 0 else {
                if kill(pid, 0) == 0 || errno == EPERM { auditIncomplete = true }
                continue
            }
            let fdCount = Int(fdBufSize) / MemoryLayout<proc_fdinfo>.stride + 64
            var fds = [proc_fdinfo](repeating: proc_fdinfo(), count: fdCount)
            let fdCap = Int32(fds.count * MemoryLayout<proc_fdinfo>.stride)
            let actual = fds.withUnsafeMutableBytes { proc_pidinfo(pid, PROC_PIDLISTFDS, 0, $0.baseAddress, fdCap) }
            guard actual > 0 else {
                if kill(pid, 0) == 0 || errno == EPERM { auditIncomplete = true }
                continue
            }
            if actual >= fdCap { auditIncomplete = true }
            for fd in fds.prefix(Int(actual) / MemoryLayout<proc_fdinfo>.stride) where fd.proc_fdtype == PROX_FDTYPE_SOCKET {
                var si = socket_fdinfo()
                errno = 0
                let siSize = proc_pidfdinfo(pid, fd.proc_fd, PROC_PIDFDSOCKETINFO, &si, expectedSocketInfoSize)
                guard siSize == expectedSocketInfoSize else {
                    if shouldMarkSocketReadIncomplete(returnSize: siSize, expectedSize: expectedSocketInfoSize, errnoValue: errno) {
                        auditIncomplete = true
                    }
                    continue
                }
                let family = si.psi.soi_family
                guard family == AF_INET || family == AF_INET6 else { continue }
                let kind = si.psi.soi_kind
                if kind == SOCKINFO_TCP {
                    let ini = si.psi.soi_proto.pri_tcp.tcpsi_ini
                    let fport = UInt16(bigEndian: UInt16(truncatingIfNeeded: ini.insi_fport))
                    if fport == 0 { continue }
                    let isV6 = (ini.insi_vflag & UInt8(INI_IPV6)) != 0
                    let isUnspec = isV6 ? isIPv6Unspecified(ini.insi_faddr.ina_6) : isIPv4Unspecified(ini.insi_faddr.ina_46.i46a_addr4)
                    if isUnspec { continue }
                    let isLb = isV6 ? isIPv6Loopback(ini.insi_faddr.ina_6) : isIPv4Loopback(ini.insi_faddr.ina_46.i46a_addr4)
                    if isLb {
                        loopback += 1
                        if expectedPorts.contains(fport) { proxied += 1 }
                    } else {
                        directTcp += 1
                        if isV6 { directIpv6 += 1 }
                    }
                } else if kind == SOCKINFO_IN && si.psi.soi_protocol == IPPROTO_UDP {
                    let ini = si.psi.soi_proto.pri_in
                    let fport = UInt16(bigEndian: UInt16(truncatingIfNeeded: ini.insi_fport))
                    if fport == 0 { continue }
                    let isV6 = (ini.insi_vflag & UInt8(INI_IPV6)) != 0
                    let isUnspec = isV6 ? isIPv6Unspecified(ini.insi_faddr.ina_6) : isIPv4Unspecified(ini.insi_faddr.ina_46.i46a_addr4)
                    if isUnspec { continue }
                    let isLb = isV6 ? isIPv6Loopback(ini.insi_faddr.ina_6) : isIPv4Loopback(ini.insi_faddr.ina_46.i46a_addr4)
                    if isLb {
                        loopback += 1
                    } else {
                        directUdp += 1
                        if isV6 { directIpv6 += 1 }
                    }
                }
            }
        }
        return RelayClaudeSocketAudit(
            inspected: !auditIncomplete,
            processCount: claudePids.count,
            proxiedCount: proxied,
            loopbackCount: loopback,
            directExternalTcp: directTcp,
            directExternalUdp: directUdp,
            directExternalIpv6: directIpv6
        )
    }

    /// Only transient FD-closed or process-exited races (EBADF / ENOENT / ESRCH)
    /// may be skipped; EPERM, EACCES, truncated reads, or unknown errors mark the
    /// audit incomplete so zero-direct is never falsely claimed.
    static func shouldMarkSocketReadIncomplete(returnSize: Int32, expectedSize: Int32, errnoValue: Int32) -> Bool {
        if returnSize == expectedSize { return false }
        if returnSize <= 0 && (errnoValue == EBADF || errnoValue == ENOENT || errnoValue == ESRCH) {
            return false
        }
        return true
    }

    static func auditClaudeCode(
        home: URL,
        expectedHttpPort: Int?,
        expectedSocksPort: Int? = nil
    ) -> RelayClaudeCodeAudit {
        let path = home.appendingPathComponent(".claude/settings.json")
        guard let observed = try? RelayRecoveryInspector.read(path, limit: 4_194_304),
              let json = try? NetworkConfiguration.json(observed.data) else {
            return RelayClaudeCodeAudit(exists: FileManager.default.fileExists(atPath: path.path),
                                        configuredProxy: nil, allFourMatch: false,
                                        pinnedToDedicated: false, noProxySafe: true,
                                        allProxySafe: true, browserPinned: false)
        }
        let env = json["env"] as? [String: Any] ?? [:]
        let keys = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]
        let values = keys.compactMap { env[$0] as? String }.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        let first = values.first
        let allFourMatch = values.count == 4 && Set(values).count == 1 && !(first ?? "").isEmpty
        let expectedURL = expectedHttpPort.map { "http://127.0.0.1:\($0)" }
        var allowedAllProxy = Set<String>()
        if let expectedURL { allowedAllProxy.insert(expectedURL) }
        if let expectedSocksPort {
            allowedAllProxy.insert("socks5h://127.0.0.1:\(expectedSocksPort)")
            allowedAllProxy.insert("socks5://127.0.0.1:\(expectedSocksPort)")
        }
        var allProxySafe = true
        for key in ["ALL_PROXY", "all_proxy"] {
            if let raw = env[key] as? String {
                let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    if allowedAllProxy.isEmpty || !allowedAllProxy.contains(trimmed) {
                        allProxySafe = false
                    }
                }
            }
        }
        var noProxySafe = true
        let noProxySeparators = CharacterSet(charactersIn: ",;").union(.whitespacesAndNewlines)
        for key in ["NO_PROXY", "no_proxy"] {
            if let raw = env[key] as? String {
                let tokens = raw.components(separatedBy: noProxySeparators).filter { !$0.isEmpty }
                if tokens.contains(where: { isUnsafeNoProxyToken($0) }) {
                    noProxySafe = false
                }
            }
        }
        let browserValue = (env["BROWSER"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let browserPinned = browserValue.hasSuffix("/RelayBrowser.app/Contents/MacOS/RelayBrowser")
        let pinned = allFourMatch && noProxySafe && allProxySafe && expectedURL != nil && first == expectedURL
        return RelayClaudeCodeAudit(
            exists: true,
            configuredProxy: redactProxyCredentials(first),
            allFourMatch: allFourMatch,
            pinnedToDedicated: pinned,
            noProxySafe: noProxySafe,
            allProxySafe: allProxySafe,
            browserPinned: browserPinned
        )
    }

    static func inspect(home: URL, expectedHttpPort: Int?, expectedSocksPort: Int?,
                        environment: RelayClaudeEnvironment) -> RelayClaudeDesktopStatus {
        let installed = environment.claudeInstalled()
        let expectedProxy: String?
        let launchArgs: [String]
        if let httpPort = expectedHttpPort, let server = try? proxyServer(httpPort: httpPort, socksPort: expectedSocksPort),
           let args = try? arguments(httpPort: httpPort, socksPort: expectedSocksPort) {
            expectedProxy = server
            launchArgs = args
        } else {
            expectedProxy = nil
            launchArgs = []
        }
        let codeAudit = auditClaudeCode(home: home, expectedHttpPort: expectedHttpPort, expectedSocksPort: expectedSocksPort)
        var warnings: [String] = []
        let desktopState: String
        var runningProxy: String? = nil

        if !installed {
            desktopState = "notInstalled"
        } else {
            do {
                let processes = try environment.runningProcesses()
                if processes.isEmpty {
                    desktopState = "closed"
                } else {
                    let verified = processes.map { verifiedProxyServer(in: $0.arguments) }
                    if verified.contains(nil) {
                        desktopState = "unprotected"
                        warnings.append("检测到 Claude 桌面端正以未锁定代理的方式运行；代理断开或关闭时将直连本地网络，请先 ⌘Q 完全退出或点击安全重启。")
                    } else {
                        let unique = Set(verified.compactMap { $0 })
                        if unique.count == 1, let server = unique.first {
                            desktopState = "protected"
                            runningProxy = server
                        } else {
                            desktopState = "unconfirmed"
                            warnings.append("检测到多个不同代理参数的 Claude 进程，请先退出全部 Claude 实例。")
                        }
                    }
                }
            } catch {
                desktopState = "unconfirmed"
                warnings.append("无法核验 Claude 桌面端进程启动参数。")
            }
        }

        let rawSocketAudit = installed
            ? environment.inspectSockets(expectedHttpPort, expectedSocksPort)
            : .empty
        let socketAudit: RelayClaudeSocketAudit
        if desktopState == "protected" && rawSocketAudit.inspected && rawSocketAudit.processCount <= 0 {
            socketAudit = RelayClaudeSocketAudit(
                inspected: false,
                processCount: 0,
                proxiedCount: rawSocketAudit.proxiedCount,
                loopbackCount: rawSocketAudit.loopbackCount,
                directExternalTcp: rawSocketAudit.directExternalTcp,
                directExternalUdp: rawSocketAudit.directExternalUdp,
                directExternalIpv6: rawSocketAudit.directExternalIpv6
            )
        } else {
            socketAudit = rawSocketAudit
        }
        if socketAudit.hasDirectExternal {
            let ipv6Note = socketAudit.directExternalIpv6 > 0 ? " / IPv6 \(socketAudit.directExternalIpv6)" : ""
            warnings.append("检测到 Claude 相关进程存在直连外网连接（TCP \(socketAudit.directExternalTcp) / UDP \(socketAudit.directExternalUdp)\(ipv6Note)），请立即核查并安全重启 Claude。")
        } else if desktopState == "protected" && (!socketAudit.inspected || socketAudit.processCount <= 0) {
            warnings.append("未能完成 Claude 进程树实时连接审计，当前无法确认是否存在外网直连。")
        }

        let matchesExpected = desktopState == "protected" && expectedProxy != nil && runningProxy == expectedProxy
        if desktopState == "protected", expectedProxy != nil, !matchesExpected {
            warnings.append("Claude 桌面端当前锁定在 \(runningProxy ?? "其他端口")，与当前专用代理 \(expectedProxy ?? "") 不一致；请 ⌘Q 退出或点击安全重启。")
        }
        if codeAudit.exists && !codeAudit.pinnedToDedicated {
            if !codeAudit.noProxySafe {
                warnings.append("Claude Code 的 NO_PROXY 包含通配符或公共/Anthropic 域名，可能绕过代理直连。")
            } else if !codeAudit.allProxySafe {
                warnings.append("Claude Code 的 ALL_PROXY 指向非专用代理端口，可能与固定节点专用监听冲突。")
            } else if let expectedHttpPort {
                warnings.append("Claude Code 当前配置（\(codeAudit.configuredProxy ?? "未配置")）未锁定至固定节点专用 HTTP 端口 127.0.0.1:\(expectedHttpPort)，建议点击上方按钮切换。")
            }
        }
        return RelayClaudeDesktopStatus(
            installed: installed,
            desktopState: desktopState,
            runningProxyServer: runningProxy,
            expectedProxyServer: expectedProxy,
            matchesExpectedProxy: matchesExpected,
            failClosedArguments: launchArgs,
            claudeCode: codeAudit,
            socketAudit: socketAudit,
            warnings: warnings
        )
    }

    static func launch(home: URL, httpPort: Int, socksPort: Int?,
                       replaceUnprotected: Bool = false,
                       onlyIfUnprotected: Bool = false,
                       environment: RelayClaudeEnvironment) async throws -> RelayClaudeLaunchResult {
        let server = try proxyServer(httpPort: httpPort, socksPort: socksPort)
        let args = try arguments(httpPort: httpPort, socksPort: socksPort)
        let env = try self.environment(httpPort: httpPort, socksPort: socksPort)
        let current = inspect(home: home, expectedHttpPort: httpPort, expectedSocksPort: socksPort, environment: environment)
        guard current.installed else {
            throw AssistantError("未找到身份匹配的 Claude 桌面应用（/Applications/Claude.app）。")
        }

        let preLaunchAudit: RelayClaudeSocketAudit? =
            current.desktopState == "closed" ? nil : current.socketAudit
        let preLaunchLeakNote: String = {
            guard current.socketAudit.hasDirectExternal else { return "" }
            var parts: [String] = []
            if current.socketAudit.directExternalTcp > 0 { parts.append("TCP \(current.socketAudit.directExternalTcp) 条") }
            if current.socketAudit.directExternalUdp > 0 { parts.append("UDP \(current.socketAudit.directExternalUdp) 条") }
            if current.socketAudit.directExternalIpv6 > 0 { parts.append("其中 IPv6 \(current.socketAudit.directExternalIpv6) 条") }
            return "（重启前发现外网直连：\(parts.joined(separator: "，"))）"
        }()

        if onlyIfUnprotected && current.desktopState != "unprotected" {
            return RelayClaudeLaunchResult(
                status: "skipped",
                proxyServer: current.runningProxyServer ?? server,
                httpPort: httpPort,
                socksPort: socksPort,
                arguments: args,
                warnings: ["Claude 当前已非未受保护运行状态，已取消自动安全重启。"],
                preLaunchSocketAudit: preLaunchAudit
            )
        }

        var didTerminate = false
        switch current.desktopState {
        case "unprotected", "unconfirmed":
            guard replaceUnprotected else {
                if current.desktopState == "unprotected" {
                    throw AssistantError("检测到 Claude 桌面端正在以未锁定代理的方式运行（代理断网或关闭时会直连）。请先完全退出 Claude（⌘Q）或点击“安全重启”。")
                }
                throw AssistantError("无法确认当前 Claude 桌面端进程启动参数，请先退出 Claude（⌘Q）或点击“安全重启”。")
            }
            guard environment.terminateRunning() else {
                throw AssistantError("未能向 Claude 发送正常退出指令，请手动按 ⌘Q 退出后重试。")
            }
            didTerminate = true
        case "protected":
            if current.matchesExpectedProxy && current.socketAudit.inspected && current.socketAudit.processCount > 0 && !current.socketAudit.hasDirectExternal && !replaceUnprotected {
                guard environment.activateRunning() else {
                    throw AssistantError("未能切换到 Claude，请刷新应用状态。")
                }
                return RelayClaudeLaunchResult(
                    status: "activated",
                    proxyServer: server,
                    httpPort: httpPort,
                    socksPort: socksPort,
                    arguments: args,
                    warnings: ["Claude 桌面端已处于防直连保护模式（\(server)），已切换到前台。"]
                )
            }
            guard replaceUnprotected else {
                if current.socketAudit.hasDirectExternal {
                    throw AssistantError("检测到 Claude 存在直连外网连接，请点击“安全重启”或手动 ⌘Q 退出后重新启动。")
                }
                if current.matchesExpectedProxy && (!current.socketAudit.inspected || current.socketAudit.processCount <= 0) {
                    throw AssistantError("未能完成当前 Claude 进程树连接审计，无法确认零外网直连，请点击“安全重启”或刷新核查。")
                }
                throw AssistantError("当前 Claude 桌面端锁定在旧端口（\(current.runningProxyServer ?? "未知")），请先退出 Claude（⌘Q）或点击“安全重启”。")
            }
            guard environment.terminateRunning() else {
                throw AssistantError("未能向 Claude 发送正常退出指令，请手动按 ⌘Q 退出后重试。")
            }
            didTerminate = true
        case "closed":
            break
        default:
            throw AssistantError("Claude 桌面端状态异常，未执行启动。")
        }

        if didTerminate {
            // Wait up to ~5s for graceful ⌘Q termination; never force-kill.
            var exited = false
            for _ in 0..<34 {
                if let remaining = try? environment.runningProcesses(), remaining.isEmpty {
                    exited = true
                    break
                }
                try? await Task.sleep(nanoseconds: environment.pollIntervalNanoseconds)
            }
            guard exited else {
                throw AssistantError("Claude 未在 5 秒内完成退出（可能有未保存内容或弹窗），请手动按 ⌘Q 退出后重试。\(preLaunchLeakNote)")
            }
        }

        try await environment.launchApp(args, env)
        // Confirm newly launched Claude carries fail-closed flags AND passes full process-tree
        // socket audit with zero direct external IPv4/IPv6 connections.
        var verified = false
        var lastStarted: RelayClaudeDesktopStatus? = nil
        for _ in 0..<20 {
            let started = inspect(home: home, expectedHttpPort: httpPort, expectedSocksPort: socksPort, environment: environment)
            lastStarted = started
            if started.socketAudit.hasDirectExternal {
                let ipv6Note = started.socketAudit.directExternalIpv6 > 0 ? " / IPv6 \(started.socketAudit.directExternalIpv6)" : ""
                throw AssistantError("启动后检测到 Claude 进程树仍存在外网直连（TCP \(started.socketAudit.directExternalTcp) / UDP \(started.socketAudit.directExternalUdp)\(ipv6Note)），未确认保护成功，请核查子进程或 MCP 代理设置。")
            }
            if started.matchesExpectedProxy && started.socketAudit.inspected && started.socketAudit.processCount > 0 {
                verified = true
                break
            }
            try? await Task.sleep(nanoseconds: environment.pollIntervalNanoseconds)
        }
        guard verified else {
            if let lastStarted, lastStarted.matchesExpectedProxy && (!lastStarted.socketAudit.inspected || lastStarted.socketAudit.processCount <= 0) {
                throw AssistantError("启动后未能完成 Claude 进程树实时连接审计，未确认零外网直连，请核查权限并刷新状态。\(preLaunchLeakNote)")
            }
            throw AssistantError("启动后未能确认 Claude 使用防直连专用代理，请刷新状态核查。\(preLaunchLeakNote)")
        }
        return RelayClaudeLaunchResult(
            status: didTerminate ? "relaunched" : "launched",
            proxyServer: server,
            httpPort: httpPort,
            socksPort: socksPort,
            arguments: args,
            warnings: [
                didTerminate
                    ? "已正常退出旧实例并以防直连模式重启 Claude（强制 \(server) 远端解析，禁用 QUIC 与非代理 WebRTC）。"
                    : "已以防直连模式启动 Claude 桌面端（强制 \(server) 远端解析，禁用 QUIC 与非代理 WebRTC）。",
                "代理断网或 Relay 退出时，此窗口将保持断网状态，不会回退到本地直连。"
            ],
            preLaunchSocketAudit: preLaunchAudit
        )
    }
}
