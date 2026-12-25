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
        check(RelayClaudeLauncher.verifiedProxyServer(in: args + ["--enable-quic"]) == nil,
              "conflicting --enable-quic rejected")
        check(RelayClaudeLauncher.verifiedProxyServer(in: args + ["--disable-quic=false"]) == nil,
              "conflicting --disable-quic=false rejected")
        check(RelayClaudeLauncher.verifiedProxyServer(in: args + ["--force-webrtc-ip-handling-policy=default"]) == nil,
              "duplicate conflicting WebRTC flag rejected")

        let httpOnly = try RelayClaudeLauncher.arguments(httpPort: 17891, socksPort: nil)
        check(httpOnly.contains("--proxy-server=http://127.0.0.1:17891"), "falls back to dedicated HTTP when SOCKS absent")
        let env = try RelayClaudeLauncher.environment(httpPort: 17891, socksPort: 17890)
        check(env["HTTPS_PROXY"] == "http://127.0.0.1:17891" && env["ALL_PROXY"] == "socks5h://127.0.0.1:17890",
              "fail-closed environment pins HTTP and socks5h")
        check(env["NODE_USE_ENV_PROXY"] == "1", "enables Node.js built-in env proxy for Electron/MCP subprocesses")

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

        // Port-bearing, wildcard, and trailing-dot NO_PROXY bypasses must also be flagged
        for bypassCase in ["api.anthropic.com:443", "claude.ai:443", "*.claude.ai:443", "*:443", ".anthropic.com.:443", "claudeusercontent.com:443"] {
            check(RelayClaudeLauncher.isUnsafeNoProxyToken(bypassCase), "flags unsafe NO_PROXY token \(bypassCase)")
        }
        try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
            "env": [
                "HTTP_PROXY": "http://127.0.0.1:17891",
                "HTTPS_PROXY": "http://127.0.0.1:17891",
                "http_proxy": "http://127.0.0.1:17891",
                "https_proxy": "http://127.0.0.1:17891",
                "NO_PROXY": "localhost,127.0.0.1,api.anthropic.com:443"
            ]
        ]), to: settingsURL)
        let portNoProxy = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891)
        check(!portNoProxy.noProxySafe && !portNoProxy.pinnedToDedicated,
              "flags port-bearing api.anthropic.com:443 NO_PROXY bypass")

        // Space-, tab-, and semicolon-separated NO_PROXY bypasses must also be flagged
        for sepBypass in ["api.anthropic.com localhost", "localhost\tclaude.ai", "127.0.0.1;claudeusercontent.com:443"] {
            try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
                "env": [
                    "HTTP_PROXY": "http://127.0.0.1:17891",
                    "HTTPS_PROXY": "http://127.0.0.1:17891",
                    "http_proxy": "http://127.0.0.1:17891",
                    "https_proxy": "http://127.0.0.1:17891",
                    "NO_PROXY": sepBypass
                ]
            ]), to: settingsURL)
            let sepAudit = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891)
            check(!sepAudit.noProxySafe && !sepAudit.pinnedToDedicated,
                  "flags whitespace/semicolon NO_PROXY bypass: \(sepBypass)")
        }

        // Credentials inside proxy URLs must be redacted from configuredProxy & warnings
        try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
            "env": [
                "HTTP_PROXY": "http://alice:TopSecretPass99@proxy.corp:8080?tok=1",
                "HTTPS_PROXY": "http://alice:TopSecretPass99@proxy.corp:8080?tok=1",
                "http_proxy": "http://alice:TopSecretPass99@proxy.corp:8080?tok=1",
                "https_proxy": "http://alice:TopSecretPass99@proxy.corp:8080?tok=1",
                "NO_PROXY": "localhost,127.0.0.1"
            ]
        ]), to: settingsURL)
        let credAudit = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891)
        check(!(credAudit.configuredProxy ?? "").contains("TopSecretPass99") &&
              !(credAudit.configuredProxy ?? "").contains("alice") &&
              !credAudit.pinnedToDedicated,
              "redacts proxy credentials in configuredProxy")

        try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
            "env": [
                "HTTP_PROXY": "http://127.0.0.1:17891",
                "HTTPS_PROXY": "http://127.0.0.1:17891",
                "http_proxy": "http://127.0.0.1:17891",
                "https_proxy": "http://127.0.0.1:17891",
                "ALL_PROXY": "socks5h://127.0.0.1:7890",
                "NO_PROXY": "localhost,127.0.0.1"
            ]
        ]), to: settingsURL)
        let badAllProxy = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891, expectedSocksPort: 17890)
        check(!badAllProxy.allProxySafe && !badAllProxy.pinnedToDedicated,
              "flags conflicting ALL_PROXY pointing to non-dedicated port")

        try NetworkConfiguration.safeWrite(try NetworkConfiguration.encode([
            "env": [
                "HTTP_PROXY": "http://127.0.0.1:17891",
                "HTTPS_PROXY": "http://127.0.0.1:17891",
                "http_proxy": "http://127.0.0.1:17891",
                "https_proxy": "http://127.0.0.1:17891",
                "ALL_PROXY": "socks5h://127.0.0.1:17890",
                "BROWSER": "/Applications/Relay.app/Contents/Resources/relay/RelayBrowser.app/Contents/MacOS/RelayBrowser",
                "NO_PROXY": "localhost,127.0.0.1,10.0.0.0/8",
                "no_proxy": "localhost,127.0.0.1,10.0.0.0/8"
            ]
        ]), to: settingsURL)
        let pinnedAudit = RelayClaudeLauncher.auditClaudeCode(home: home, expectedHttpPort: 17891, expectedSocksPort: 17890)
        check(pinnedAudit.pinnedToDedicated && pinnedAudit.noProxySafe && pinnedAudit.allProxySafe && pinnedAudit.browserPinned,
              "accepts cleanly pinned dedicated port, ALL_PROXY, and RelayBrowser")

        // Launch behavior: closed -> launches with fail-closed args; unprotected -> refuses unless replaceUnprotected; protected same -> activates; socket leak -> refuses activation
        var launchedArgs: [String] = []
        var launchedEnv: [String: String] = [:]
        var activated = 0
        var terminated = 0
        var processes: [RelayClaudeProcess] = []
        var mockSockets = RelayClaudeSocketAudit(
            inspected: true, processCount: 1, proxiedCount: 2, loopbackCount: 2,
            directExternalTcp: 0, directExternalUdp: 0, directExternalIpv6: 0
        )
        var mockEnv = RelayClaudeEnvironment(
            claudeInstalled: { true },
            runningProcesses: { processes },
            activateRunning: { activated += 1; return true },
            terminateRunning: {
                terminated += 1
                processes = []
                return true
            },
            launchApp: { a, e in
                launchedArgs = a
                launchedEnv = e
                processes = [RelayClaudeProcess(pid: 500, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"] + a)]
            },
            inspectSockets: { _, _ in mockSockets },
            pollIntervalNanoseconds: 1_000_000
        )
        let launched = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        check(launched.status == "launched" && launchedArgs == args && launchedEnv["ALL_PROXY"] == "socks5h://127.0.0.1:17890",
              "launches closed Claude with fail-closed args and env")

        // Fails if launchApp does not produce a verified protected process
        processes = []
        var silentEnv = mockEnv
        silentEnv.launchApp = { _, _ in }
        await rejects("rejects launch when new Claude process cannot be verified") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: silentEnv)
        }

        processes = [RelayClaudeProcess(pid: 500, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"])]
        await rejects("refuses to reuse already-running unprotected Claude") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        }

        // Graceful relaunch replaces unprotected Claude
        let relaunched = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, replaceUnprotected: true, environment: mockEnv)
        check(relaunched.status == "relaunched" && terminated == 1, "gracefully terminates and relaunches unprotected Claude")

        // onlyIfUnprotected guard skips closed and protected processes without launching or terminating
        let terminatedBeforeSkip = terminated
        let activatedBeforeSkip = activated
        var launchCallsBeforeSkip = 0
        var skipEnv = mockEnv
        skipEnv.launchApp = { a, e in
            launchCallsBeforeSkip += 1
            try await mockEnv.launchApp(a, e)
        }
        processes = []
        let skippedClosed = try await RelayClaudeLauncher.launch(
            home: home, httpPort: 17891, socksPort: 17890,
            replaceUnprotected: true, onlyIfUnprotected: true, environment: skipEnv
        )
        check(skippedClosed.status == "skipped" && launchCallsBeforeSkip == 0 && terminated == terminatedBeforeSkip && activated == activatedBeforeSkip,
              "onlyIfUnprotected skips closed Claude without launching")

        processes = [RelayClaudeProcess(pid: 503, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"] + args)]
        let skippedProtected = try await RelayClaudeLauncher.launch(
            home: home, httpPort: 17891, socksPort: 17890,
            replaceUnprotected: true, onlyIfUnprotected: true, environment: skipEnv
        )
        check(skippedProtected.status == "skipped" && launchCallsBeforeSkip == 0 && terminated == terminatedBeforeSkip && activated == activatedBeforeSkip,
              "onlyIfUnprotected skips already-protected Claude without terminating or activating")

        processes = [RelayClaudeProcess(pid: 504, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"])]
        let guardedRelaunched = try await RelayClaudeLauncher.launch(
            home: home, httpPort: 17891, socksPort: 17890,
            replaceUnprotected: true, onlyIfUnprotected: true, environment: skipEnv
        )
        check(guardedRelaunched.status == "relaunched" && launchCallsBeforeSkip == 1 && terminated == terminatedBeforeSkip + 1,
              "onlyIfUnprotected still relaunches unprotected Claude")

        // Pre-launch direct external socket seen only inside launch() is preserved on the success receipt
        var socketProbeIndex = 0
        var preLeakEnv = mockEnv
        preLeakEnv.inspectSockets = { _, _ in
            socketProbeIndex += 1
            return RelayClaudeSocketAudit(
                inspected: true, processCount: 2, proxiedCount: socketProbeIndex == 1 ? 0 : 2,
                loopbackCount: 1,
                directExternalTcp: socketProbeIndex == 1 ? 1 : 0,
                directExternalUdp: 0, directExternalIpv6: 0
            )
        }
        processes = [RelayClaudeProcess(pid: 505, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"])]
        let preLeakReceipt = try await RelayClaudeLauncher.launch(
            home: home, httpPort: 17891, socksPort: 17890,
            replaceUnprotected: true, onlyIfUnprotected: true, environment: preLeakEnv
        )
        check(preLeakReceipt.status == "relaunched" && preLeakReceipt.preLaunchSocketAudit?.directExternalTcp == 1,
              "preserves pre-launch direct socket audit counts on relaunch receipt")

        // Closed launch carries no preLaunchSocketAudit
        check(launched.preLaunchSocketAudit == nil, "closed launch omits preLaunchSocketAudit")

        // Refuses relaunch when Claude stays open after terminate (never force-kills)
        processes = [RelayClaudeProcess(pid: 502, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"])]
        var stubbornEnv = mockEnv
        stubbornEnv.terminateRunning = { true }
        await rejects("refuses relaunch when Claude does not exit gracefully") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, replaceUnprotected: true, environment: stubbornEnv)
        }

        processes = [RelayClaudeProcess(pid: 501, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"] + args)]
        let act = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        check(act.status == "activated" && activated == 1, "activates already-protected Claude on matching port")

        // Direct external socket leak flags warning and refuses plain activation AND relaunch success
        mockSockets = RelayClaudeSocketAudit(
            inspected: true, processCount: 2, proxiedCount: 1, loopbackCount: 1,
            directExternalTcp: 1, directExternalUdp: 0, directExternalIpv6: 1
        )
        let leakStatus = RelayClaudeLauncher.inspect(home: home, expectedHttpPort: 17891, expectedSocksPort: 17890, environment: mockEnv)
        check(leakStatus.socketAudit.hasDirectExternal && leakStatus.warnings.contains(where: { $0.contains("直连外网连接") && $0.contains("IPv6") }),
              "surfaces direct external TCP/IPv6 socket leak warning")
        await rejects("refuses plain activation when direct external socket leak is active") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        }
        await rejects("refuses to report relaunch success when child retains direct IPv6 socket") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, replaceUnprotected: true, environment: mockEnv)
        }

        // Failed socket audit (inspected == false) warns and refuses false-positive success
        mockSockets = .empty
        processes = [RelayClaudeProcess(pid: 501, executablePath: "/Applications/Claude.app/Contents/MacOS/Claude", arguments: ["/Applications/Claude.app/Contents/MacOS/Claude"] + args)]
        let uninspectedStatus = RelayClaudeLauncher.inspect(home: home, expectedHttpPort: 17891, expectedSocksPort: 17890, environment: mockEnv)
        check(!uninspectedStatus.socketAudit.inspected && uninspectedStatus.warnings.contains(where: { $0.contains("未能完成 Claude 进程树实时连接审计") }),
              "warns when socket audit fails on running protected Claude")
        await rejects("refuses plain activation when socket audit failed") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        }
        await rejects("refuses to report relaunch success when socket audit fails") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, replaceUnprotected: true, environment: mockEnv)
        }
        // Zero processes seen during socket audit of a running Claude must downgrade inspected -> false
        mockSockets = RelayClaudeSocketAudit(
            inspected: true, processCount: 0, proxiedCount: 0, loopbackCount: 0,
            directExternalTcp: 0, directExternalUdp: 0, directExternalIpv6: 0
        )
        let zeroProcStatus = RelayClaudeLauncher.inspect(home: home, expectedHttpPort: 17891, expectedSocksPort: 17890, environment: mockEnv)
        check(!zeroProcStatus.socketAudit.inspected && zeroProcStatus.warnings.contains(where: { $0.contains("未能完成 Claude 进程树实时连接审计") }),
              "downgrades zero-process socket audit on running Claude to inspected=false")
        await rejects("refuses plain activation when socket audit finds zero processes") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, environment: mockEnv)
        }
        await rejects("refuses relaunch success when socket audit finds zero processes") {
            _ = try await RelayClaudeLauncher.launch(home: home, httpPort: 17891, socksPort: 17890, replaceUnprotected: true, environment: mockEnv)
        }
        // Individual socket FD inspection failures mark audit incomplete unless transient EBADF/ENOENT/ESRCH
        check(RelayClaudeLauncher.shouldMarkSocketReadIncomplete(returnSize: 0, expectedSize: 792, errnoValue: EPERM),
              "marks EPERM socket FD read failure as incomplete")
        check(RelayClaudeLauncher.shouldMarkSocketReadIncomplete(returnSize: 0, expectedSize: 792, errnoValue: 0),
              "marks zero-errno failed socket FD read as incomplete")
        check(RelayClaudeLauncher.shouldMarkSocketReadIncomplete(returnSize: 128, expectedSize: 792, errnoValue: 0),
              "marks truncated socket FD read as incomplete")
        check(!RelayClaudeLauncher.shouldMarkSocketReadIncomplete(returnSize: 0, expectedSize: 792, errnoValue: EBADF),
              "tolerates transient closed-FD EBADF race")
        check(!RelayClaudeLauncher.shouldMarkSocketReadIncomplete(returnSize: 0, expectedSize: 792, errnoValue: ESRCH),
              "tolerates transient exited-process ESRCH race")
        mockSockets = RelayClaudeSocketAudit(
            inspected: true, processCount: 1, proxiedCount: 2, loopbackCount: 2,
            directExternalTcp: 0, directExternalUdp: 0, directExternalIpv6: 0
        )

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
