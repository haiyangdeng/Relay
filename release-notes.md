# Relay V1.1.0

2026 年 12 月 1 日发布，适用于 macOS 13 或更新版本。本次发布使用同一份源码与资源快照（内部构建号 30）构建 Apple Silicon（`arm64`）与 Intel（`x64`）双架构一体安装包，均包含系统代理、TUN 和自动卸载组件。

| Mac 芯片      | 构建 | 安装包                                                                                                         | SHA-256                                                            |
| ------------- | ---- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Apple Silicon | 30   | [下载 arm64 安装包](https://github.com/haiyangdeng/Relay/releases/download/v1.1.0/Relay-1.1.0-macOS-arm64.pkg) | `9531d8c7ce9b83029a324517ce783120a97b4ba046369aac3ce3da5d8d64b1c1` |
| Intel         | 30   | [下载 x86_64 安装包](https://github.com/haiyangdeng/Relay/releases/download/v1.1.0/Relay-1.1.0-macOS-x64.pkg)  | `e881355121adf5d07e6264cedd4e723ba96e89da11abd78cebafd9f3d857059c` |

[统一对应源码](https://github.com/haiyangdeng/Relay/releases/download/v1.1.0/Relay-1.1.0.30-source.tar.gz) · [SHA256SUMS](https://github.com/haiyangdeng/Relay/releases/download/v1.1.0/SHA256SUMS) · [产品介绍](https://haiyangdeng.github.io/Relay/) · [历史发行版](https://github.com/haiyangdeng/Relay/releases)

## 核心改进

- **核心启动、自愈与休眠恢复**：自动归档异常残留的死会话记录（`Core/.session/owner.json`）并继续启动；为 Mihomo 注入只读 NTP（`write-to-system: false`）以缓解本机时钟偏移导致的 SS2022 / VMess 断连；优化系统休眠唤醒后的 TUN 保持与普通代理自愈，降低侧栏与后台轮询开销。
- **系统代理延迟与可靠性**：系统代理 Helper 以 `ProcessType=Standard` 运行并补充配置锁重试与活跃网卡筛选，显著缩短冷/热切换耗时；修复重复保存、绕过项去重及开机恢复系统代理开关的行为。
- **TUN 首次启动速度与跨架构兼容**：改进 TUN 首次启动准备与就绪探测路径、修复 Darwin 22–25 `pcblist_n` 及 BSD 路由 `sockaddr` 对齐读取边界，兼顾 Apple Silicon 与 Intel 双架构。
- **Claude 桌面端与 Claude Code 防直连（无需 Apple 付费系统扩展）**：在「Claude 与 Codex」新增「安全启动 Claude 桌面端（断网不直连）」与「核验 Claude 防直连状态」，强制传入单一固定节点专用代理（`--proxy-server` 无 `DIRECT` 回退，由 SOCKS5 / HTTP `CONNECT` 代理端远端解析域名）、`--proxy-bypass-list=127.0.0.1;localhost;[::1]`、`--disable-quic`、`--force-webrtc-ip-handling-policy=disable_non_proxied_udp` 与对应代理环境变量，并通过 `KERN_PROCARGS2` 拒绝复用未锁定代理的现存 Claude 进程；与「桌面登录（Edge 专用登录）」打通并修复默认浏览器恢复时的 LaunchServices 缓存刷新竞态。

## 验证范围与已知边界

- **自动化与离线回归**：Swift 原生/系统代理/TUN 测试套件（27 项 TUN 双架构脚本、119 项系统代理 Helper 检查、`RelayNative --self-test` 与 `--desktop-self-test`）、`pnpm run format:check` / `lint:check` / `typecheck`、300+ 项 Vitest 回归、35 项安装事务测试及 9 项公开构建脚本测试全部通过；最终 `RelayClaudeLauncher` 参数已对照 `Claude.app` v7.37095.0 命令行策略核对兼容（移除其拒启的 `--host-resolver-rules`）。
- **Apple Silicon 虚拟机实机验收（macOS 15.7.7 Sequoia ARM64）**：
  - 安装包部署、严格签名与系统代理 Helper 延迟验证通过（`--status` 冷启动 531.4 ms / 热查询 20.6–23.1 ms；应用 5 项网络服务 172.5 ms，恢复 208.1 ms）。
  - 植入死 PID `owner.json` 冷启动自愈、只读 NTP 注入、系统代理自动开启、真实代理 HTTP 联网及干净退出清理（1.09 s 无残留）全部通过。
  - 真实 TUN 冷/热两轮启停通过（首轮冷启 `utun1529` 一次成功，总耗时 1211.4 ms、路由与 MTU 9000 就位，关闭还原基线 52.9 ms；次轮热启 `utun1530` 总耗时 327.6 ms）。
  - `tcpdump -i en0` 抓包验证：在专用端口关闭及固定节点失效（即便全局规则含 `MATCH,DIRECT`）场景下，经专用代理路径访问目标无直连 DNS/HTTPS 外泄。
  - 注：移除 `--host-resolver-rules` 及 LaunchServices 恢复等待的两处末期修正已通过本机双架构重编、`RelayNative` 自测、Vitest 与 `Claude.app` 启动策略核对，尚未重跑完整虚拟机 GUI 闭环。
- **Intel（`x64`）验证范围**：已完成 `x86_64` 应用、通用原生组件与 `x64` 内核交叉构建、`afterSign` 校验、`verify-bundled-tun-admission.cjs` AST 准入检查、严格签名及 `.pkg` 载荷核验；**原生 Intel Mac 实机运行与真实 TUN 验收仍待完成**，不以交叉构建通过替代 Intel 实机验收。
- **能力边界**：本版不依赖付费 Apple Developer ID 系统扩展，不宣称操作系统内核级的任意进程防火墙；通过 Relay 安全启动或桌面登录启动的 Claude 桌面端以及锁定固定节点专用端口的 Claude Code 在代理断网或 Relay 退出时保持断网不直连，但从 Dock / 访达直接启动的未保护进程、手动修改绕过规则或忽略代理的第三方程序不在该保护范围内。

## 安装与卸载

升级前请先退出 Relay。安装器会检查现有安装的归属和恢复条件，通过后保留原有用户配置与历史检测数据。首次安装时配置为空，请在「订阅管理」导入自己的 YAML 或订阅。安装目标为 `/Applications/Relay.app`，管理员组件需要 macOS 授权。应用采用 ad-hoc 签名，安装包未签名，未经 Apple 公证。

卸载前请导出需要保留的配置。把 `Relay.app` 从「应用程序」拖入废纸篓后，独立卸载组件会恢复它管理的设置并清理专属数据。归属不明或恢复失败的项目会保留恢复记录。

## 来源与许可

Relay 基于 Clash Party v2.0.4 与 Mihomo。源码归档包含构建说明、修改补丁及第三方归属。[GPL-3.0](https://github.com/haiyangdeng/Relay/blob/v1.1.0/LICENSE)
