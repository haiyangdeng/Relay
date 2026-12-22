import Darwin
import Foundation

struct RelayChildListenerInput: Decodable {
    let parentPid: Int32
    let port: Int
    let expectedCommand: String?
}

struct RelayChildListenerResult: Encodable, Equatable {
    let owned: Bool
}

/// Kernel-level TCP listener ownership verifier for child processes of a known
/// parent PID (such as RelayTunClient's setuid-root `mihomo` child where
/// `ruid == getuid()` and `euid == 0`).
///
/// Uses `PROC_PIDT_SHORTBSDINFO` (which XNU allows without matching effective
/// UIDs, unlike `PROC_PIDTBSDINFO` which returns EPERM on `euid=0` children)
/// combined with unprivileged `sysctlbyname("net.inet.tcp.pcblist_n")` — the
/// exact same kernel PCB TLV layout used by RelayTunTCPListener.
enum RelayChildListenerVerifier {
    private static let maxPcbBytes = 4 * 1024 * 1024

    static func perform(_ input: RelayChildListenerInput) throws -> RelayChildListenerResult {
        guard input.parentPid > 0, (1024...65535).contains(input.port) else {
            throw AssistantError("子进程监听校验参数无效。")
        }
        let command = (input.expectedCommand ?? "mihomo").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !command.isEmpty, command.count <= 64, !command.contains("/") else {
            throw AssistantError("子进程名称校验参数无效。")
        }
        return RelayChildListenerResult(owned: verify(parentPid: input.parentPid, port: input.port, expectedCommand: command))
    }

    static func verify(parentPid: Int32, port: Int, expectedCommand: String = "mihomo") -> Bool {
        guard parentPid > 0, (1024...65535).contains(port) else { return false }
        let candidates = directChildren(of: parentPid, expectedCommand: expectedCommand)
        guard !candidates.isEmpty else { return false }
        guard let pcb = readKernelTCPPcbList() else { return false }
        return pcb.withUnsafeBytes { raw in
            candidates.contains { child in
                verifyPcb(raw, count: pcb.count, pid: child.pid, uid: child.euid, port: port)
            }
        }
    }

    static func shortProcessInfo(_ pid: pid_t) -> proc_bsdshortinfo? {
        guard pid > 0 else { return nil }
        var info = proc_bsdshortinfo()
        let expectedSize = Int32(MemoryLayout<proc_bsdshortinfo>.size)
        let actual = proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, expectedSize)
        guard actual == expectedSize, info.pbsi_pid == UInt32(pid) else { return nil }
        return info
    }

    static func processComm(_ info: proc_bsdshortinfo) -> String {
        withUnsafeBytes(of: info.pbsi_comm) { raw -> String in
            let bytes = raw.prefix { $0 != 0 }
            return String(decoding: bytes, as: UTF8.self)
        }
    }

    static func matchesChildIdentity(
        info: proc_bsdshortinfo,
        parentPid: Int32,
        currentUid: uid_t,
        currentGid: gid_t,
        expectedCommand: String,
        executablePath: String?
    ) -> Bool {
        guard parentPid > 0,
              info.pbsi_ppid == UInt32(parentPid),
              info.pbsi_ruid == currentUid,
              (info.pbsi_uid == 0 || info.pbsi_uid == currentUid),
              info.pbsi_gid == currentGid,
              info.pbsi_rgid == currentGid else {
            return false
        }
        if let executablePath, !executablePath.isEmpty {
            return URL(fileURLWithPath: executablePath).lastPathComponent == expectedCommand
        }
        // Non-root callers get EPERM from proc_pidpath on setuid-root children; verify pbsi_comm.
        let comm = processComm(info)
        let truncatedExpected = String(expectedCommand.prefix(15))
        return comm == expectedCommand || comm == truncatedExpected
    }

    private struct ChildIdentity {
        let pid: pid_t
        let euid: uid_t
    }

    private static func directChildren(of parentPid: Int32, expectedCommand: String) -> [ChildIdentity] {
        let minimum = proc_listpids(UInt32(PROC_ALL_PIDS), 0, nil, 0)
        guard minimum > 0, minimum < 4_000_000 else { return [] }
        var pids = [Int32](repeating: 0, count: Int(minimum) / 4 + 512)
        let capacity = Int32(pids.count * 4)
        let size = pids.withUnsafeMutableBytes { proc_listpids(UInt32(PROC_ALL_PIDS), 0, $0.baseAddress, capacity) }
        guard size > 0, size < capacity, size % 4 == 0 else { return [] }

        let currentUid = getuid()
        let currentGid = getgid()
        var result: [ChildIdentity] = []
        for pid in pids.prefix(Int(size) / 4) where pid > 0 {
            guard let info = shortProcessInfo(pid), info.pbsi_ppid == UInt32(parentPid) else { continue }
            var pathBuffer = [CChar](repeating: 0, count: 4096)
            let pathLen = proc_pidpath(pid, &pathBuffer, UInt32(pathBuffer.count))
            let path = pathLen > 0 ? String(cString: pathBuffer) : nil
            guard matchesChildIdentity(
                info: info,
                parentPid: parentPid,
                currentUid: currentUid,
                currentGid: currentGid,
                expectedCommand: expectedCommand,
                executablePath: path
            ) else { continue }
            result.append(ChildIdentity(pid: pid, euid: info.pbsi_uid))
        }
        return result
    }

    static func hasConsistentPcbGeneration(_ bytes: UnsafeRawBufferPointer, count: Int) -> Bool {
        guard count >= 48, count <= bytes.count else { return false }
        let startLen = bytes.loadUnaligned(fromByteOffset: 0, as: UInt32.self)
        let endOffset = count - 24
        let endLen = bytes.loadUnaligned(fromByteOffset: endOffset, as: UInt32.self)
        guard startLen == 24, endLen == 24 else { return false }
        let startCount = bytes.loadUnaligned(fromByteOffset: 4, as: UInt32.self)
        let endCount = bytes.loadUnaligned(fromByteOffset: endOffset + 4, as: UInt32.self)
        let startGen = bytes.loadUnaligned(fromByteOffset: 8, as: UInt64.self)
        let endGen = bytes.loadUnaligned(fromByteOffset: endOffset + 8, as: UInt64.self)
        let startSoGen = bytes.loadUnaligned(fromByteOffset: 16, as: UInt64.self)
        let endSoGen = bytes.loadUnaligned(fromByteOffset: endOffset + 16, as: UInt64.self)
        return startCount == endCount && startGen == endGen && startSoGen == endSoGen
    }

    static func readKernelTCPPcbList(maxAttempts: Int = 8) -> Data? {
        var system = utsname()
        guard uname(&system) == 0 else { return nil }
        let release = withUnsafeBytes(of: system.release) { raw -> String in
            let bytes = raw.prefix { $0 != 0 }
            return String(decoding: bytes, as: UTF8.self)
        }
        // macOS 13 (Darwin 22) through macOS 27 (Darwin 27) share the exact pcblist_n TLV layout;
        // verifyPcb() independently checks every header, trailer, and TLV struct length.
        guard ["22.", "23.", "24.", "25.", "26.", "27."].contains(where: { release.hasPrefix($0) }) else { return nil }

        let attempts = max(1, min(maxAttempts, 16))
        for attempt in 0..<attempts {
            var needed = 0
            guard sysctlbyname("net.inet.tcp.pcblist_n", nil, &needed, nil, 0) == 0,
                  needed >= 48, needed <= maxPcbBytes - 65536 else { return nil }
            var bytes = Data(count: needed + 65536)
            var actual = bytes.count
            errno = 0
            let ok = bytes.withUnsafeMutableBytes { raw in
                sysctlbyname("net.inet.tcp.pcblist_n", raw.baseAddress, &actual, nil, 0) == 0
            }
            if ok, actual >= 48, actual <= bytes.count {
                let consistent = bytes.withUnsafeBytes { hasConsistentPcbGeneration($0, count: actual) }
                if consistent {
                    return bytes.prefix(actual)
                }
            } else if errno != ENOMEM {
                return nil
            }
            if attempt + 1 < attempts {
                usleep(1000)
            }
        }
        return nil
    }

    static func verifyPcb(_ bytes: UnsafeRawBufferPointer, count: Int, pid: pid_t, uid: uid_t, port: Int) -> Bool {
        guard count >= 48, count <= maxPcbBytes, count <= bytes.count, pid > 0,
              (1024...65535).contains(port) else { return false }
        func u16(_ index: Int) -> UInt16 { bytes.loadUnaligned(fromByteOffset: index, as: UInt16.self) }
        func u32(_ index: Int) -> UInt32 { bytes.loadUnaligned(fromByteOffset: index, as: UInt32.self) }
        func u64(_ index: Int) -> UInt64 { bytes.loadUnaligned(fromByteOffset: index, as: UInt64.self) }
        guard u32(0) == 24 else { return false }
        let declared = u32(4), generation = u64(8), socketGeneration = u64(16)
        var offset = 24, mask: UInt32 = 0, rows: UInt32 = 0
        var inp = 0, socket = 0, tcp = 0, matched = 0
        while offset < count {
            guard count - offset >= 8 else { return false }
            let length = Int(u32(offset)), kind = u32(offset + 4)
            if length == 24, count - offset == 24 {
                return mask == 0 && kind == declared && u64(offset + 8) == generation &&
                    u64(offset + 16) == socketGeneration && rows > 0 && rows <= declared && matched == 1
            }
            let aligned = (length + 7) & ~7
            guard length >= 8, aligned <= count - offset, kind != 0, kind & (kind - 1) == 0,
                  kind & 63 == kind, mask & kind == 0 else { return false }
            switch kind {
            case 16: guard length == 104 else { return false }; inp = offset
            case 1: guard length == 104 else { return false }; socket = offset
            case 2, 4: guard length == 32 else { return false }
            case 8: guard length == 136 else { return false }
            case 32: guard length == 204 else { return false }; tcp = offset
            default: return false
            }
            mask |= kind; offset += aligned
            guard mask == 63 else { continue }
            guard inp > 0, socket > 0, tcp > 0, u64(inp + 28) <= generation,
                  u64(socket + 76) <= socketGeneration, u32(tcp + 36) <= 10 else { return false }
            rows += 1
            let localPort = Int(UInt16(bigEndian: u16(inp + 18)))
            let listening = u32(socket + 36) == UInt32(IPPROTO_TCP) && u16(socket + 16) == UInt16(SOCK_STREAM) && u32(tcp + 36) == 1
            if listening, localPort == port {
                let options = u32(socket + 20), effectivePID = u32(socket + 72)
                guard u32(socket + 40) == UInt32(AF_INET), bytes[inp + 44] & 1 == 1,
                      u32(inp + 76) == UInt32(INADDR_LOOPBACK).bigEndian, u16(inp + 16) == 0,
                      options & UInt32(SO_ACCEPTCONN) != 0, options & UInt32(SO_REUSEPORT) == 0,
                      u32(socket + 64) == uid, u32(socket + 68) == UInt32(pid),
                      effectivePID == 0 || effectivePID == UInt32(pid) else { return false }
                matched += 1
            }
            mask = 0; inp = 0; socket = 0; tcp = 0
        }
        return false
    }
}

func runRelayChildListenerVerifierSelfTests() -> Int32 {
    var count = 0, failures: [String] = []
    func check(_ condition: Bool, _ name: String) {
        count += 1
        if !condition { failures.append(name) }
    }

    // Verify PROC_PIDT_SHORTBSDINFO works unprivileged on a real euid=0 process (PID 1 launchd)
    if let initInfo = RelayChildListenerVerifier.shortProcessInfo(1) {
        check(initInfo.pbsi_pid == 1 && initInfo.pbsi_uid == 0 && RelayChildListenerVerifier.processComm(initInfo) == "launchd",
              "PROC_PIDT_SHORTBSDINFO reads euid=0 process without EPERM")
    } else {
        check(false, "PROC_PIDT_SHORTBSDINFO reads euid=0 process without EPERM")
    }

    // Verify simulated setuid-root TUN core (ruid=501, euid=0, proc_pidpath unavailable -> nil)
    var setuidInfo = proc_bsdshortinfo()
    setuidInfo.pbsi_pid = 4242
    setuidInfo.pbsi_ppid = 1234
    setuidInfo.pbsi_uid = 0
    setuidInfo.pbsi_ruid = 501
    setuidInfo.pbsi_gid = 20
    setuidInfo.pbsi_rgid = 20
    withUnsafeMutableBytes(of: &setuidInfo.pbsi_comm) { raw in
        for (idx, b) in Array("mihomo".utf8).enumerated() where idx < raw.count {
            raw[idx] = b
        }
    }
    check(RelayChildListenerVerifier.matchesChildIdentity(
        info: setuidInfo, parentPid: 1234, currentUid: 501, currentGid: 20, expectedCommand: "mihomo", executablePath: nil
    ), "admits setuid-root TUN mihomo child (ruid=501, euid=0) even when proc_pidpath returns EPERM")
    check(!RelayChildListenerVerifier.matchesChildIdentity(
        info: setuidInfo, parentPid: 1234, currentUid: 502, currentGid: 20, expectedCommand: "mihomo", executablePath: nil
    ), "rejects child spawned by different real UID")
    check(!RelayChildListenerVerifier.matchesChildIdentity(
        info: setuidInfo, parentPid: 9999, currentUid: 501, currentGid: 20, expectedCommand: "mihomo", executablePath: nil
    ), "rejects child under different parentPid")
    check(!RelayChildListenerVerifier.matchesChildIdentity(
        info: setuidInfo, parentPid: 1234, currentUid: 501, currentGid: 20, expectedCommand: "other", executablePath: nil
    ), "rejects child whose command name does not match")

    let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else {
        print("FAIL: could not create loopback socket for listener verifier self-test")
        return 1
    }
    defer { Darwin.close(fd) }

    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = 0
    addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)
    let bound = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    guard bound == 0, Darwin.listen(fd, 1) == 0 else {
        print("FAIL: could not bind/listen loopback socket for listener verifier self-test")
        return 1
    }
    var actual = sockaddr_in()
    var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    let named = withUnsafeMutablePointer(to: &actual) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.getsockname(fd, $0, &len)
        }
    }
    let port = Int(UInt16(bigEndian: actual.sin_port))
    check(named == 0 && (1024...65535).contains(port), "allocated ephemeral loopback listener port")

    let ownName = URL(fileURLWithPath: CommandLine.arguments[0]).lastPathComponent
    if let pcb = RelayChildListenerVerifier.readKernelTCPPcbList() {
        check(pcb.withUnsafeBytes { RelayChildListenerVerifier.verifyPcb($0, count: pcb.count, pid: getpid(), uid: geteuid(), port: port) },
              "kernel pcblist_n confirms own exact 127.0.0.1 listener")
        check(!pcb.withUnsafeBytes { RelayChildListenerVerifier.verifyPcb($0, count: pcb.count, pid: getpid(), uid: geteuid() == 0 ? 1 : 0, port: port) },
              "kernel pcblist_n rejects wrong UID")
        check(!pcb.withUnsafeBytes { RelayChildListenerVerifier.verifyPcb($0, count: pcb.count, pid: getpid() + 100000, uid: geteuid(), port: port) },
              "kernel pcblist_n rejects wrong PID")
        var torn = pcb
        torn[torn.count - 16] ^= 0xff
        check(!torn.withUnsafeBytes { RelayChildListenerVerifier.hasConsistentPcbGeneration($0, count: torn.count) },
              "detects torn pcblist_n generation snapshot for retry")
    } else {
        check(false, "reads kernel net.inet.tcp.pcblist_n unprivileged")
    }

    check(RelayChildListenerVerifier.verify(parentPid: getppid(), port: port, expectedCommand: ownName),
          "verifies direct child matching parentPid and executable name")
    check(!RelayChildListenerVerifier.verify(parentPid: getppid(), port: port, expectedCommand: "mihomo"),
          "rejects listener when executable name does not match mihomo")
    check(!RelayChildListenerVerifier.verify(parentPid: 1, port: port, expectedCommand: ownName),
          "rejects listener when parentPid does not match")

    print(failures.isEmpty ? "PASS: \(count) kernel child TCP listener verifier checks passed." : "FAIL: " + failures.joined(separator: ", "))
    return failures.isEmpty ? 0 : 1
}
