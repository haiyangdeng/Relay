# Relay V1.3.0（构建 50）

2026 年 12 月 25 日 · 构建 50 · 适用于 macOS 13 或更高版本

## 这次更新了什么

- **新增「未受保护启动时自动安全重启 Claude」（默认关闭，按需开启）**：
  - 解决 Claude 桌面端夜间静默自动更新自重启或误从 Dock / Finder 裸启后脱离 Relay 专用代理锁定的问题；开关位于「桌面登录 → 应用启动」，配置保存在本机私有 `<stateRoot>/claude-auto-recover.json`（权限 `0600`）。
  - 仅在后台 8 秒轮询连续 2 轮确认 Claude 处于 `unprotected` 且 AI 专用监听在线时触发，只读状态查询（`relayClaudeProtectionState`）与系统升级复检（`relayOsUpgradeRecheck`）绝不触发自动重启；绝不干扰已受保护进程因 MCP / 子进程触发的直连告警。
  - 主进程共享启动协调器叠加 Swift 原生 `onlyIfUnprotected` 守卫，实现手动启动、手动/托盘安全重启、自动恢复与「桌面登录」下方「开始专用登录…」全路径互斥（保留「完成 / 取消 / 确认恢复」恢复通道）；准备或复核阶段若用户退出 Claude、开始登录、进程已恢复保护或关闭开关，直接中止而不误启。
  - 全程仅发送正常退出指令（绝不强杀），内置 60 秒冷却与连续失败 2 次自动暂停；Swift 启动回执新增可选 `preLaunchSocketAudit`，重启前或启动阶段观察到的短暂外网直连会完整保留在通知与历史记录中，并精准区分「已确认外网直连」「连接审计未完成」与「普通启动失败」。
- **加固前端状态展示与防抖隔离**：
  - 「应用启动」面板独立拉取应用状态与自动恢复开关（`Promise.allSettled`），单侧失败不丢弃另一侧有效状态；开关未知或读取失败时自动禁用并提示重试。
  - 引入单调刷新序号，防止滞后的旧 IPC 查询回包覆盖实时推送的「正在自动安全重启」状态；同时存在更早成功与更新失败时按时间优先展示失败原因。
- **继承构建 46 的全部能力**：包括 macOS 27（Darwin 27）内核 TCP 监听归属校验、托盘常驻 Claude 保护异常状态、系统升级本地只读复检、通用「内网 HTTP 登录 302 跳转改写」白名单桥接与 Edge 描述文件导入指引。

## 下载与升级

| Mac 芯片      | 安装包                                                                                                           | SHA-256                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Apple Silicon | [下载 arm64](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/Relay-1.3.0-macOS-arm64.pkg) | `dea984c7d4a744cffbf3e3a7a1e5df04565efae2ef7dcf610f6963bf2d79bcb3` |
| Intel         | [下载 x64](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/Relay-1.3.0-macOS-x64.pkg)     | `62729e8d2fd9b5543f417d328271a14a3a4a29152f636f283af659c5e583069d` |

[对应源码](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/Relay-1.3.0.50-source.tar.gz) · [SHA256SUMS](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/SHA256SUMS) · [产品介绍](https://haiyangdeng.github.io/Relay/) · [历史版本](https://github.com/haiyangdeng/Relay/releases)

升级前请备份配置，先关闭系统代理并从菜单退出 Relay（关闭窗口后程序仍可能在后台运行）。选择与 Mac 芯片匹配的安装包，核对 SHA-256 后安装。请勿将旧应用拖入废纸篓，这会触发自动卸载和专属数据清理。

两个安装包均包含系统代理、TUN 和自动卸载组件，安装需要管理员授权。应用采用 ad-hoc 签名，安装包未签名，未经 Apple 公证。

## 已验证的范围

- **Apple Silicon（`arm64`，macOS 27.3.1 / Darwin 27.3.0 原生真机）**：已完成构建 50 覆盖升级与运行核验（`7890` / `17890` / `17891` 监听归属、系统代理恢复基线、`~/.claude/settings.json` 防直连配置），随包 `RelayNative --self-test` 通过 58/58 Claude 防直连启动校验、22/22 Antigravity 启动校验与 13/13 内核 TCP 监听归属校验。
- **自动化回归、独立离线复测与双架构校验**：`format:check`、`lint:check`、`typecheck`、472 项相关 Vitest 回归测试、`test_public_build.py`（9/9）与公开源码隐私扫描（1,886 个文件 0 命中）全部通过；多轮独立离线断网复测累计通过 25 项（含只读复检隔离、手动/自动/桌面登录互斥、准备期关闭开关取消、短暂直连与审计未完成区分、前端独立读取与过期回包防护）；`arm64` 与 `x64` 两份 `.pkg` 均完成签名、`verify-bundled-tun-admission.cjs` 与 `app.asar` / `RelayNative` 逐字节一致性核验，且 `x86_64` 在 Rosetta 下通过随包 `RelayNative --self-test`（含 58/58 Claude 防直连启动校验）。
- **未覆盖范围**：本轮未在 Intel 真机上验收图形界面，未实机触发真实夜间 Claude 自动更新自重启，也未重新执行真实 TUN 接管实测（历史 TUN 实测见 [V1.1.0 发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.1.0)）；本版本未启用系统级 Guard 过滤扩展，且不做后台静默外网探测。
