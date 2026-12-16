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
}

struct RelayClaudeCodeAudit: Encodable, Equatable {
    let exists: Bool
    let configuredProxy: String?
    let allFourMatch: Bool
    let pinnedToDedicated: Bool
    let noProxySafe: Bool
}

struct RelayClaudeDesktopStatus: Encodable, Equatable {
    let installed: Bool
    let desktopState: String
    let runningProxyServer: String?
    let expectedProxyServer: String?
    let matchesExpectedProxy: Bool
    let failClosedArguments: [String]
    let claudeCode: RelayClaudeCodeAudit
    let warnings: [String]
}

struct RelayClaudeLaunchResult: Encodable, Equatable {
    let status: String
    let proxyServer: String
    let httpPort: Int
    let socksPort: Int?
    let arguments: [String]
    let warnings: [String]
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
    var launchApp: (_ arguments: [String], _ environment: [String: String]) async throws -> Void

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
            }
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
            "no_proxy": "127.0.0.1,localhost,::1,[::1]"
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
        // Any disabling or auto-detection switch weakens fail-closed behavior.
        let forbiddenPrefixes = ["--no-proxy-server", "--proxy-pac-url", "--proxy-auto-detect"]
        if argv.contains(where: { arg in forbiddenPrefixes.contains(where: { arg == $0 || arg.hasPrefix($0 + "=") }) }) {
            return nil
        }
        guard let servers = values(for: "--proxy-server"), servers.count == 1,
              let bypasses = values(for: "--proxy-bypass-list"), bypasses == [proxyBypassList],
              argv.contains(disableQuicFlag),
              argv.contains(webrtcFlag) else {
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

    static func auditClaudeCode(home: URL, expectedHttpPort: Int?) -> RelayClaudeCodeAudit {
        let path = home.appendingPathComponent(".claude/settings.json")
        guard let observed = try? RelayRecoveryInspector.read(path, limit: 4_194_304),
              let json = try? NetworkConfiguration.json(observed.data) else {
            return RelayClaudeCodeAudit(exists: FileManager.default.fileExists(atPath: path.path),
                                        configuredProxy: nil, allFourMatch: false,
                                        pinnedToDedicated: false, noProxySafe: true)
        }
        let env = json["env"] as? [String: Any] ?? [:]
        let keys = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]
        let values = keys.compactMap { env[$0] as? String }.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        let first = values.first
        let allFourMatch = values.count == 4 && Set(values).count == 1 && !(first ?? "").isEmpty
        let expectedURL = expectedHttpPort.map { "http://127.0.0.1:\($0)" }
        var noProxySafe = true
        for key in ["NO_PROXY", "no_proxy"] {
            if let raw = env[key] as? String {
                let tokens = raw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
                if tokens.contains(where: { token in
                    unsafeNoProxyTokens.contains(token) ||
                    token.hasSuffix(".anthropic.com") ||
                    token.hasSuffix(".claude.ai") ||
                    token.hasSuffix(".claude.com")
                }) {
                    noProxySafe = false
                }
            }
        }
        let pinned = allFourMatch && noProxySafe && expectedURL != nil && first == expectedURL
        return RelayClaudeCodeAudit(
            exists: true,
            configuredProxy: first,
            allFourMatch: allFourMatch,
            pinnedToDedicated: pinned,
            noProxySafe: noProxySafe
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
        let codeAudit = auditClaudeCode(home: home, expectedHttpPort: expectedHttpPort)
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
                        warnings.append("检测到 Claude 桌面端正以未锁定代理的方式运行；代理断开或关闭时将直连本地网络，请先 ⌘Q 完全退出 Claude 再从 Relay 安全启动。")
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

        let matchesExpected = desktopState == "protected" && expectedProxy != nil && runningProxy == expectedProxy
        if desktopState == "protected", expectedProxy != nil, !matchesExpected {
            warnings.append("Claude 桌面端当前锁定在 \(runningProxy ?? "其他端口")，与当前专用代理 \(expectedProxy ?? "") 不一致；请 ⌘Q 退出后重新启动。")
        }
        if codeAudit.exists && !codeAudit.pinnedToDedicated {
            if !codeAudit.noProxySafe {
                warnings.append("Claude Code 的 NO_PROXY 包含通配符或公共/Anthropic 域名，可能绕过代理直连。")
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
            warnings: warnings
        )
    }

    static func launch(home: URL, httpPort: Int, socksPort: Int?,
                       environment: RelayClaudeEnvironment) async throws -> RelayClaudeLaunchResult {
        let server = try proxyServer(httpPort: httpPort, socksPort: socksPort)
        let args = try arguments(httpPort: httpPort, socksPort: socksPort)
        let env = try self.environment(httpPort: httpPort, socksPort: socksPort)
        let current = inspect(home: home, expectedHttpPort: httpPort, expectedSocksPort: socksPort, environment: environment)
        guard current.installed else {
            throw AssistantError("未找到身份匹配的 Claude 桌面应用（/Applications/Claude.app）。")
        }
        switch current.desktopState {
        case "unprotected":
            throw AssistantError("检测到 Claude 桌面端正在以未锁定代理的方式运行（代理断网或关闭时会直连）。请先完全退出 Claude（⌘Q），再通过 Relay 安全启动。")
        case "unconfirmed":
            throw AssistantError("无法确认当前 Claude 桌面端进程启动参数，请先退出 Claude（⌘Q）后重试。")
        case "protected":
            guard current.matchesExpectedProxy else {
                throw AssistantError("当前 Claude 桌面端锁定在旧端口（\(current.runningProxyServer ?? "未知")），请先退出 Claude（⌘Q）后再以当前专用代理启动。")
            }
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
        case "closed":
            try await environment.launchApp(args, env)
            return RelayClaudeLaunchResult(
                status: "launched",
                proxyServer: server,
                httpPort: httpPort,
                socksPort: socksPort,
                arguments: args,
                warnings: [
                    "已以防直连模式启动 Claude 桌面端（强制 \(server) 远端解析，禁用 QUIC 与非代理 WebRTC）。",
                    "代理断网或 Relay 退出时，此窗口将保持断网状态，不会回退到本地直连。"
                ]
            )
        default:
            throw AssistantError("Claude 桌面端状态异常，未执行启动。")
        }
    }
}
