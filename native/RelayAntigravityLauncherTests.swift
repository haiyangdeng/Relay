import Foundation

func runRelayAntigravityLauncherSelfTests() async -> Int32 {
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
        let args = try RelayAntigravityLauncher.arguments(httpPort: 7890)
        check(args.contains("--proxy-server=http://127.0.0.1:7890"), "pins local HTTP proxy server")
        check(args.contains("--proxy-bypass-list=localhost;127.0.0.1;[::1]"), "restricts bypass to loopback")

        let env = try RelayAntigravityLauncher.environment(httpPort: 7890)
        check(env["HTTP_PROXY"] == "http://127.0.0.1:7890" && env["HTTPS_PROXY"] == "http://127.0.0.1:7890",
              "sets HTTP_PROXY and HTTPS_PROXY")
        check(env["http_proxy"] == "http://127.0.0.1:7890" && env["https_proxy"] == "http://127.0.0.1:7890",
              "sets lowercase proxy env vars")
        check(env["NO_PROXY"] == "localhost,127.0.0.1,::1,[::1]" && env["no_proxy"] == "localhost,127.0.0.1,::1,[::1]",
              "sets loopback NO_PROXY")

        // Recognizes both Relay-launched args and legacy command script args
        check(RelayAntigravityLauncher.verifiedProxyServer(in: ["/Applications/Antigravity.app/Contents/MacOS/Antigravity", "-psn_0_99"] + args) == "http://127.0.0.1:7890",
              "accepts Relay launch arguments")
        check(RelayAntigravityLauncher.verifiedProxyServer(in: [
            "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
            "--proxy-server=http://127.0.0.1:7890",
            "--proxy-bypass-list=localhost;127.0.0.1"
        ]) == "http://127.0.0.1:7890",
              "accepts legacy command script loopback bypass list")

        // Rejects missing proxy, non-loopback bypass, or conflicting overrides
        check(RelayAntigravityLauncher.verifiedProxyServer(in: ["/Applications/Antigravity.app/Contents/MacOS/Antigravity"]) == nil,
              "rejects unprotected Antigravity")
        check(RelayAntigravityLauncher.verifiedProxyServer(in: args + ["--no-proxy-server"]) == nil,
              "rejects conflicting --no-proxy-server")
        check(RelayAntigravityLauncher.verifiedProxyServer(in: [args[0], "--proxy-bypass-list"]) == nil,
              "rejects incomplete bypass arguments")
        check(RelayAntigravityLauncher.verifiedProxyServer(in: [
            "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
            "--proxy-server=http://127.0.0.1:7890",
            "--proxy-bypass-list=localhost;*.google.com"
        ]) == nil,
              "rejects non-loopback bypass domain")
        check(RelayAntigravityLauncher.verifiedProxyServer(in: [
            "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
            "--proxy-server=http://10.0.0.1:7890"
        ]) == nil,
              "rejects non-loopback proxy host")

        // Launch state machine checks
        var launchedArgs: [String] = []
        var launchedEnv: [String: String] = [:]
        var activated = 0
        var processes: [RelayClaudeProcess] = []
        var isInstalled = true
        var mockEnv = RelayAntigravityEnvironment(
            installed: { isInstalled },
            runningProcesses: { processes },
            activateRunning: { activated += 1; return true },
            launchApp: { a, e in
                launchedArgs = a
                launchedEnv = e
                processes = [RelayClaudeProcess(pid: 899, executablePath: "/Applications/Antigravity.app/Contents/MacOS/Antigravity", arguments: a)]
            },
            iconDataURL: { "data:image/png;base64,iVBORw0KGgo=" }
        )

        let launched = try await RelayAntigravityLauncher.launch(httpPort: 7890, environment: mockEnv)
        check(launched.status == "launched" && launchedArgs == args && launchedEnv["HTTPS_PROXY"] == "http://127.0.0.1:7890",
              "launches closed Antigravity with proxy args and env")

        processes = []
        mockEnv.launchApp = { _, _ in }
        await rejects("does not report a launch without a verified process") {
            _ = try await RelayAntigravityLauncher.launch(httpPort: 7890, environment: mockEnv)
        }
        let closedStatus = RelayAntigravityLauncher.inspect(expectedHttpPort: 7890, includeIcon: true, environment: mockEnv)
        check(closedStatus.installed && closedStatus.appState == "closed" && closedStatus.iconDataUrl == "data:image/png;base64,iVBORw0KGgo=",
              "inspect returns icon when requested and installed")

        let noIconStatus = RelayAntigravityLauncher.inspect(expectedHttpPort: 7890, includeIcon: false, environment: mockEnv)
        check(noIconStatus.iconDataUrl == nil, "inspect omits icon when includeIcon is false")

        processes = [RelayClaudeProcess(pid: 900, executablePath: "/Applications/Antigravity.app/Contents/MacOS/Antigravity", arguments: ["/Applications/Antigravity.app/Contents/MacOS/Antigravity"])]
        await rejects("refuses to reuse unprotected running Antigravity") {
            _ = try await RelayAntigravityLauncher.launch(httpPort: 7890, environment: mockEnv)
        }

        processes = [RelayClaudeProcess(pid: 901, executablePath: "/Applications/Antigravity.app/Contents/MacOS/Antigravity", arguments: ["/Applications/Antigravity.app/Contents/MacOS/Antigravity"] + args)]
        let act = try await RelayAntigravityLauncher.launch(httpPort: 7890, environment: mockEnv)
        check(act.status == "activated" && activated == 1, "activates already-proxied Antigravity on matching port")

        await rejects("refuses proxied Antigravity pinned to different port") {
            _ = try await RelayAntigravityLauncher.launch(httpPort: 7892, environment: mockEnv)
        }
        mockEnv.activateRunning = { false }
        await rejects("does not report activation if the app could not be raised") {
            _ = try await RelayAntigravityLauncher.launch(httpPort: 7890, environment: mockEnv)
        }

        isInstalled = false
        await rejects("refuses launch when Antigravity is not installed") {
            _ = try await RelayAntigravityLauncher.launch(httpPort: 7890, environment: mockEnv)
        }
        await rejects("rejects out-of-range port") {
            _ = try await RelayAntigravityLauncher.launch(httpPort: 80, environment: mockEnv)
        }
    } catch {
        failures.append("unexpected error: \(error)")
    }
    print(failures.isEmpty ? "PASS: \(count) Antigravity launcher checks passed." : "FAIL: " + failures.joined(separator: ", "))
    return failures.isEmpty ? 0 : 1
}
