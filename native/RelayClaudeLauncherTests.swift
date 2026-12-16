import Foundation

func runRelayClaudeLauncherSelfTests() async -> Int32 {
    let fm = FileManager.default
    let sandbox = fm.temporaryDirectory.appendingPathComponent("relay-claude-launcher-" + UUID().uuidString)
    defer { try? fm.removeItem(at: sandbox) }
    var count = 0, failures: [String] = []
    func check(_ condition: Bool, _ name: String) {
        count += 1
        if !condition { failures.append(name) }
    }
    func rejects(_ name: String, _ block: () async throws -> Void) async {
        do { try await block(); check(false, name) }
        catch { check(true, name) }
    }

    do {
        try fm.createDirectory(at: sandbox, withIntermediateDirectories: true)
        let home = NetworkConfiguration(home: sandbox).home
        let args = try RelayClaudeLauncher.arguments(httpPort: 17891, socksPort: 17890)
        check(args.contains("--proxy-server=socks5://127.0.0.1:17890"), "prefers dedicated SOCKS5 proxy server")
        check(!args.contains(where: { $0.hasPrefix("--host-resolver-rules") || $0.hasPrefix("--host-rules") }),
              "omits host-resolver-rules blocked by Claude Desktop startup policy")
        check(args.contains("--proxy-bypass-list=127.0.0.1;localhost;[::1]"), "restricts bypass to loopback only")
        check(args.contains("--disable-quic"), "disables QUIC UDP")
        check(args.contains("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"), "disables non-proxied WebRTC")
        check(RelayClaudeLauncher.verifiedProxyServer(in: ["/Applications/Claude.app/Contents/MacOS/Claude", "-psn_0_12345"] + args) == "socks5://127.0.0.1:17890",
              "verifies fail-closed argv even with LaunchServices -psn_ token")

        // Reject missing or tampered fail-closed flags
        check(RelayClaudeLauncher.verifiedProxyServer(in: ["/Applications/Claude.app/Contents/MacOS/Claude"]) == nil,
              "unprotected launch rejected")
        check(RelayClaudeLauncher.verifiedProxyServer(in: args + ["--no-proxy-server"]) == nil,
              "conflicting --no-proxy-server rejected")
        check(RelayClaudeLauncher.verifiedProxyServer(in: args.filter { $0 != "--disable-quic" }) == nil,
              "missing --disable-quic rejected")
        check(RelayClaudeLauncher.verifiedProxyServer(in: args.map { $0.hasPrefix("--proxy-bypass-list=") ? "--proxy-bypass-list=*" : $0 }) == nil,
              "weakened proxy-bypass-list rejected")

        let httpOnly = try RelayClaudeLauncher.arguments(httpPort: 17891, socksPort: nil)
        check(httpOnly.contains("--proxy-server=http://127.0.0.1:17891"), "falls back to dedicated HTTP when SOCKS absent")
        let env = try RelayClaudeLauncher.environment(httpPort: 17891, socksPort: 17890)
        check(env["HTTPS_PROXY"] == "http://127.0.0.1:17891" && env["ALL_PROXY"] == "socks5h://127.0.0.1:17890",
              "fail-closed environment pins HTTP and socks5h")

        // Audit ~/.claude/settings.json
        let settingsURL = home.appendingPathComponent(".claude/settings.json")
        try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
            "env": [
                "HTTP_PROXY": "http://127.0.0.1:7890",
                "HTTPS_PROXY": "http://127.0.0.1:7890",
                "http_proxy": "http://127.0.0.1:7890",
                "https_proxy": "http://127.0.0.1:7890",
                "NO_PROXY": "localhost,127.0.0.1,.local",
                "no_proxy": "localhost,127.0.0.1,.local"
            ]
        ]), to: settingsURL)
        let ordinaryAudit = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891)
        check(ordinaryAudit.exists && ordinaryAudit.allFourMatch && ordinaryAudit.noProxySafe && !ordinaryAudit.pinnedToDedicated,
              "detects ordinary 7890 port is not pinned to dedicated 17891")

        try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
            "env": [
                "HTTP_PROXY": "http://127.0.0.1:17891",
                "HTTPS_PROXY": "http://127.0.0.1:17891",
                "http_proxy": "http://127.0.0.1:17891",
                "https_proxy": "http://127.0.0.1:17891",
                "NO_PROXY": "localhost,127.0.0.1,.anthropic.com"
            ]
        ]), to: settingsURL)
        let unsafeNoProxy = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891)
        check(!unsafeNoProxy.noProxySafe && !unsafeNoProxy.pinnedToDedicated,
              "flags unsafe .anthropic.com NO_PROXY bypass")

        try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
            "env": [
                "HTTP_PROXY": "http://127.0.0.1:17891",
                "HTTPS_PROXY": "http://127.0.0.1:17891",
                "http_proxy": "http://127.0.0.1:17891",
                "https_proxy": "http://127.0.0.1:17891",
                "NO_PROXY": "localhost,127.0.0.1,10.0.0.0/8",
                "no_proxy": "localhost,127.0.0.1,10.0.0.0/8"
            ]
        ]), to: settingsURL)
        let pinnedAudit = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891)
        check(pinnedAudit.pinnedToDedicated && pinnedAudit.noProxySafe, "accepts cleanly pinned dedicated port")

        // Launch behavior: closed -> launches with fail-closed args; unprotected -> refuses; protected same -> activates; protected wrong port -> refuses
        var launchedArgs: [String] = []
        var launchedEnv: [String: String] = [:]
        var activated = 0
        var processes: [RelayClaudeProcess] = []
        var mockEnv = RelayClaudeEnvironment(
            claudeInstalled: { true },
            runningProcesses: { processes },
            activateRunning: { activated += 1; return true },
            launchApp: { a, e in launchedArgs = a; launchedEnv = e }
        )
        let launched = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        check(launched.status == "launched" && launchedArgs == args && launchedEnv["ALL_PROXY"] == "socks5h://127.0.0.1:17890",
              "launches closed Claude with fail-closed args and env")

        processes = [RelayClaudeProcess(pid: 500, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"])]
        await rejects("refuses to reuse already-running unprotected Claude") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        }

        processes = [RelayClaudeProcess(pid: 501, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"] + args)]
        let act = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        check(act.status == "activated" && activated == 1, "activates already-protected Claude on matching port")
        mockEnv.activateRunning = { false }
        await rejects("does not report activation when Claude cannot be raised") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        }

        await rejects("refuses protected Claude locked to different port") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17899, environment: mockEnv)
        }
    } catch {
        failures.append("unexpected error: \(error)")
    }
    print(failures.isEmpty ? "PASS: \(count) fail-closed Claude launcher checks passed." : "FAIL: " + failures.joined(separator: ", "))
    return failures.isEmpty ? 0 : 1
}
