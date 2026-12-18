import AppKit
import Darwin
import Foundation

struct RelayDesktopAppsStatusInput: Decodable {
    let context: RelayStateContext
    let claudeHttpPort: Int?
    let claudeSocksPort: Int?
    let antigravityHttpPort: Int?
    let includeIcons: Bool?
}

struct RelayAntigravityLaunchInput: Decodable {
    let context: RelayStateContext
    let httpPort: Int
}

struct RelayClaudeAppCardStatus: Encodable, Equatable {
    let installed: Bool
    let appName: String
    let iconDataUrl: String?
    let desktopState: String
    let runningProxyServer: String?
    let expectedProxyServer: String?
    let matchesExpectedProxy: Bool
    let socketAudit: RelayClaudeSocketAudit
    let warnings: [String]
}

struct RelayAntigravityStatus: Encodable, Equatable {
    let installed: Bool
    let appName: String
    let iconDataUrl: String?
    let appState: String
    let runningProxyServer: String?
    let expectedProxyServer: String?
    let matchesExpectedProxy: Bool
    let arguments: [String]
    let warnings: [String]
}

struct RelayDesktopAppsStatus: Encodable, Equatable {
    let claude: RelayClaudeAppCardStatus
    let antigravity: RelayAntigravityStatus
}

struct RelayAntigravityLaunchResult: Encodable, Equatable {
    let status: String
    let proxyServer: String
    let httpPort: Int
    let arguments: [String]
    let warnings: [String]
}

enum RelayAppIconRenderer {
    /// Renders a verified macOS `.app` bundle icon as a bounded PNG data URL.
    @MainActor
    static func pngDataURL(for appURL: URL, bundleIdentifier: String, size: Int = 96) -> String? {
        let identity = RelayDesktopIdentity(bundleIdentifier: bundleIdentifier, appURL: appURL.absoluteString)
        guard RelayDesktopLive.identityAvailable(identity), size >= 16, size <= 128 else {
            return nil
        }
        let icon = NSWorkspace.shared.icon(forFile: appURL.path)
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: size,
            pixelsHigh: size,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            return nil
        }
        rep.size = NSSize(width: size, height: size)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        guard let ctx = NSGraphicsContext(bitmapImageRep: rep) else { return nil }
        NSGraphicsContext.current = ctx
        ctx.imageInterpolation = .high
        icon.draw(
            in: NSRect(x: 0, y: 0, width: size, height: size),
            from: .zero,
            operation: .sourceOver,
            fraction: 1.0
        )
        guard let png = rep.representation(using: .png, properties: [:]),
              png.count >= 33, png.count <= 65_536 else {
            return nil
        }
        return "data:image/png;base64," + png.base64EncodedString()
    }
}

struct RelayAntigravityEnvironment {
    var installed: () -> Bool
    var runningProcesses: () throws -> [RelayClaudeProcess]
    var activateRunning: () -> Bool
    var launchApp: (_ arguments: [String], _ environment: [String: String]) async throws -> Void
    var iconDataURL: () -> String?

    @MainActor static var live: Self {
        let appURL = RelayAntigravityLauncher.appURL
        let bundleID = RelayAntigravityLauncher.bundleIdentifier
        let executablePath = appURL.appendingPathComponent("Contents/MacOS/Antigravity").path
        return Self(
            installed: {
                let identity = RelayDesktopIdentity(bundleIdentifier: bundleID, appURL: appURL.absoluteString)
                return RelayDesktopLive.identityAvailable(identity)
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
                    throw AssistantError("Antigravity 应用身份无法确认。")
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
                            continuation.resume(throwing: AssistantError("启动 Antigravity 失败。"))
                        }
                    }
                }
                try? await Task.sleep(nanoseconds: 500_000_000)
                if launchedApp.isTerminated {
                    throw AssistantError("Antigravity 启动后立即退出，请检查启动参数或应用日志。")
                }
            },
            iconDataURL: {
                RelayAppIconRenderer.pngDataURL(for: appURL, bundleIdentifier: bundleID)
            }
        )
    }
}

/// Proxy-pinned launcher and live argv auditor for Antigravity Desktop.
/// Mirrors the explicit proxy CLI + env launch (`--proxy-server`, `--proxy-bypass-list`,
/// `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`) while dynamically targeting Relay's live local proxy.
enum RelayAntigravityLauncher {
    static let bundleIdentifier = "com.google.antigravity"
    static let appURL = URL(fileURLWithPath: "/Applications/Antigravity.app", isDirectory: true)
    static let proxyBypassList = "localhost;127.0.0.1;[::1]"

    private static let allowedLoopbackTokens: Set<String> = [
        "localhost", "127.0.0.1", "[::1]", "::1", "*.localhost"
    ]

    static func validatePort(_ httpPort: Int) throws {
        guard (1024...65535).contains(httpPort) else {
            throw AssistantError("Antigravity 代理端口无效。")
        }
    }

    static func proxyServer(httpPort: Int) throws -> String {
        try validatePort(httpPort)
        return "http://127.0.0.1:\(httpPort)"
    }

    static func arguments(httpPort: Int) throws -> [String] {
        let server = try proxyServer(httpPort: httpPort)
        return [
            "--proxy-server=\(server)",
            "--proxy-bypass-list=\(proxyBypassList)"
        ]
    }

    static func environment(httpPort: Int) throws -> [String: String] {
        let httpURL = try proxyServer(httpPort: httpPort)
        let noProxy = "localhost,127.0.0.1,::1,[::1]"
        return [
            "HTTP_PROXY": httpURL,
            "HTTPS_PROXY": httpURL,
            "http_proxy": httpURL,
            "https_proxy": httpURL,
            "NO_PROXY": noProxy,
            "no_proxy": noProxy
        ]
    }

    /// Inspects a main Antigravity Electron process's argv and returns the locked
    /// local proxy server when `--proxy-server` pins loopback and bypass rules stay loopback-only.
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
        let forbiddenPrefixes = ["--no-proxy-server", "--proxy-pac-url", "--proxy-auto-detect"]
        if argv.contains(where: { arg in forbiddenPrefixes.contains(where: { arg == $0 || arg.hasPrefix($0 + "=") }) }) {
            return nil
        }
        guard let servers = values(for: "--proxy-server"), servers.count == 1 else {
            return nil
        }
        guard let bypasses = values(for: "--proxy-bypass-list") else { return nil }
        if !bypasses.isEmpty {
            guard bypasses.count == 1 else { return nil }
            let tokens = bypasses[0]
                .split(whereSeparator: { $0 == ";" || $0 == "," })
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
                .filter { !$0.isEmpty }
            guard !tokens.isEmpty, tokens.allSatisfy({ allowedLoopbackTokens.contains($0) }) else {
                return nil
            }
        }
        let server = servers[0]
        guard server.range(of: "^(?:http|socks5)://127\\.0\\.0\\.1:[0-9]{4,5}$", options: .regularExpression) != nil,
              let port = Int(server.split(separator: ":").last ?? ""),
              (1024...65535).contains(port) else {
            return nil
        }
        return server
    }

    static func inspect(
        expectedHttpPort: Int?,
        includeIcon: Bool,
        environment: RelayAntigravityEnvironment
    ) -> RelayAntigravityStatus {
        let installed = environment.installed()
        let expectedProxy: String?
        let launchArgs: [String]
        if let port = expectedHttpPort,
           let server = try? proxyServer(httpPort: port),
           let args = try? arguments(httpPort: port) {
            expectedProxy = server
            launchArgs = args
        } else {
            expectedProxy = nil
            launchArgs = []
        }

        var warnings: [String] = []
        let appState: String
        var runningProxy: String? = nil

        if !installed {
            appState = "notInstalled"
        } else {
            do {
                let processes = try environment.runningProcesses()
                if processes.isEmpty {
                    appState = "closed"
                } else {
                    let verified = processes.map { verifiedProxyServer(in: $0.arguments) }
                    if verified.contains(nil) {
                        appState = "unprotected"
                        warnings.append("检测到 Antigravity 正以未绑定代理的方式运行；请先完全退出 Antigravity（⌘Q）再从 Relay 启动。")
                    } else {
                        let unique = Set(verified.compactMap { $0 })
                        if unique.count == 1, let server = unique.first {
                            appState = "protected"
                            runningProxy = server
                        } else {
                            appState = "unconfirmed"
                            warnings.append("检测到多个不同代理参数的 Antigravity 进程，请先退出全部实例。")
                        }
                    }
                }
            } catch {
                appState = "unconfirmed"
                warnings.append("无法核验 Antigravity 进程启动参数。")
            }
        }

        let matchesExpected = appState == "protected" && expectedProxy != nil && runningProxy == expectedProxy
        if appState == "protected", expectedProxy != nil, !matchesExpected {
            warnings.append("Antigravity 当前绑定在 \(runningProxy ?? "其他端口")，与当前代理 \(expectedProxy ?? "") 不一致；请先 ⌘Q 退出后重新启动。")
        }

        return RelayAntigravityStatus(
            installed: installed,
            appName: "Antigravity",
            iconDataUrl: (installed && includeIcon) ? environment.iconDataURL() : nil,
            appState: appState,
            runningProxyServer: runningProxy,
            expectedProxyServer: expectedProxy,
            matchesExpectedProxy: matchesExpected,
            arguments: launchArgs,
            warnings: warnings
        )
    }

    static func launch(
        httpPort: Int,
        environment: RelayAntigravityEnvironment
    ) async throws -> RelayAntigravityLaunchResult {
        let server = try proxyServer(httpPort: httpPort)
        let args = try arguments(httpPort: httpPort)
        let env = try self.environment(httpPort: httpPort)
        let current = inspect(expectedHttpPort: httpPort, includeIcon: false, environment: environment)
        guard current.installed else {
            throw AssistantError("未找到身份匹配的 Antigravity 应用（/Applications/Antigravity.app）。")
        }
        switch current.appState {
        case "unprotected":
            throw AssistantError("检测到 Antigravity 正在以未绑定代理的方式运行；请先完全退出 Antigravity（⌘Q），再从 Relay 启动。")
        case "unconfirmed":
            throw AssistantError("无法确认当前 Antigravity 进程启动参数，请先退出 Antigravity（⌘Q）后重试。")
        case "protected":
            guard current.matchesExpectedProxy else {
                throw AssistantError("当前 Antigravity 绑定在旧端口（\(current.runningProxyServer ?? "未知")），请先退出 Antigravity（⌘Q）后再以当前代理启动。")
            }
            guard environment.activateRunning() else {
                throw AssistantError("未能切换到 Antigravity，请刷新应用状态。")
            }
            return RelayAntigravityLaunchResult(
                status: "activated",
                proxyServer: server,
                httpPort: httpPort,
                arguments: args,
                warnings: ["Antigravity 已通过代理 \(server) 运行中，已切换到前台。"]
            )
        case "closed":
            try await environment.launchApp(args, env)
            let started = inspect(expectedHttpPort: httpPort, includeIcon: false, environment: environment)
            guard started.matchesExpectedProxy else {
                throw AssistantError("启动后未能确认 Antigravity 使用当前代理，请核对应用状态。")
            }
            return RelayAntigravityLaunchResult(
                status: "launched",
                proxyServer: server,
                httpPort: httpPort,
                arguments: args,
                warnings: ["已通过代理 \(server) 启动 Antigravity（本地回环直连）。"]
            )
        default:
            throw AssistantError("Antigravity 状态异常，未执行启动。")
        }
    }

    @MainActor
    static func inspectDesktopApps(
        home: URL,
        claudeHttpPort: Int?,
        claudeSocksPort: Int?,
        antigravityHttpPort: Int?,
        includeIcons: Bool
    ) -> RelayDesktopAppsStatus {
        let claudeStatus = RelayClaudeLauncher.inspect(
            home: home,
            expectedHttpPort: claudeHttpPort,
            expectedSocksPort: claudeSocksPort,
            environment: .live
        )
        let claudeIcon = (claudeStatus.installed && includeIcons)
            ? RelayAppIconRenderer.pngDataURL(
                for: RelayDesktopInspection.claudeURL,
                bundleIdentifier: RelayClaudeLauncher.bundleIdentifier
            )
            : nil
        let claudeCard = RelayClaudeAppCardStatus(
            installed: claudeStatus.installed,
            appName: "Claude",
            iconDataUrl: claudeIcon,
            desktopState: claudeStatus.desktopState,
            runningProxyServer: claudeStatus.runningProxyServer,
            expectedProxyServer: claudeStatus.expectedProxyServer,
            matchesExpectedProxy: claudeStatus.matchesExpectedProxy,
            socketAudit: claudeStatus.socketAudit,
            warnings: claudeStatus.warnings
        )
        let antigravityCard = inspect(
            expectedHttpPort: antigravityHttpPort,
            includeIcon: includeIcons,
            environment: .live
        )
        return RelayDesktopAppsStatus(claude: claudeCard, antigravity: antigravityCard)
    }
}
