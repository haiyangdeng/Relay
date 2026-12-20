# Relay V1.2.0（构建 43）

2026 年 12 月 20 日 · 构建 43 · 适用于 macOS 13 或更高版本

## 这次更新了什么

- **修复系统代理因 macOS 精简关闭态键触发“配置冲突”死锁**：
  - `RelaySystemProxy` 改用语义归一化比对（`equivalentConfiguration`），在 macOS 系统设置保存 `Wi-Fi` 等网络配置并自动删去 `ProxyAutoConfigEnable = 0`、`ProxyAutoDiscoveryEnable = 0`、未启用 PAC 的残留 `ProxyAutoConfigURLString`、未启用 FTP 时的默认 `FTPPassive = 1` 或空绕过列表时，Relay 保持「已接管」并可正常开关与恢复，不再误报 `conflict`。活跃代理参数、绕过列表与未知/凭据键仍维持严格比对。
  - 手动代理模式生成目标配置时主动清理未启用协议的闲置历史键（如旧代理软件残留的 PAC URL），同时完整保留 `record.original` 以便「恢复原代理」精确回退。
- **打破外部修改引发的冲突死锁，明确侧栏状态提示**：
  - 当系统代理确实被外部修改且仍指向当前代理端口（非 detached 冲突）时，在「系统代理」设置页对已落定的 `applied` 事务提供显式「忽略冲突并重新接管」按钮（拒绝覆盖 `uncertain` 事务），保留旧恢复记录目录不变并以当前系统代理状态作为新基线重新接管。
  - 侧栏「系统代理」卡片在遇到外部配置冲突时显示「冲突」标识与提示，避免界面仅显示为“关闭状态”造成误判。

## 下载与升级

| Mac 芯片      | 安装包                                                                                                           | SHA-256                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Apple Silicon | [下载 arm64](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.43/Relay-1.2.0-macOS-arm64.pkg) | `fae9be06129e9c892c21e0cea71367c7a0c16fd1918aba57641a9223e046c02d` |
| Intel         | [下载 x64](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.43/Relay-1.2.0-macOS-x64.pkg)     | `32ce289abe6b1f13562b8e40ff192544abfd109386c6b596cc2d2eb5581f37e1` |

[对应源码](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.43/Relay-1.2.0.43-source.tar.gz) · [SHA256SUMS](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.43/SHA256SUMS) · [产品介绍](https://haiyangdeng.github.io/Relay/) · [历史版本](https://github.com/haiyangdeng/Relay/releases)

升级前请备份配置并从菜单退出 Relay，关闭窗口后程序仍可能在后台运行。选择与 Mac 芯片匹配的安装包，核对 SHA-256 后安装。请勿将旧应用拖入废纸篓，这会触发自动卸载和专属数据清理。

两个安装包均包含系统代理、TUN 和自动卸载组件，安装需要管理员授权。应用采用 ad-hoc 签名，安装包未签名，未经 Apple 公证。

## 已验证的范围

- **Intel（`x86_64`，macOS 26.6.2 原生真机）**：已完成从构建 42 覆盖升级至构建 43、图形界面验收与本机系统代理只读核验；原生 `RelayNative --system-proxy-self-test`（143 项，含 macOS 精简关闭键、非 detached 冲突接管与 `uncertain` 拒接回归）、完整 `RelayNative --self-test` 与 `RelayNetworkObserver` 自测全部通过。
- **自动化回归与双架构校验**：TypeScript 格式/规范/类型检查、544 项相关 Vitest 回归测试与公开源码检查通过；`arm64` 与 `x64` 两份 `.pkg` 基于同一源码快照同步构建并独立解包核对，`app.asar`、通用 `RelayNative`、系统代理 helper、TUN client、双架构核心及 `sourceSHA256` 逐字节一致且签名完整。
- **未覆盖范围**：本轮构建与实机运行在 Intel Mac 上完成，Apple Silicon（`arm64`）真机安装、图形界面与真实 TUN 接管尚未在 `arm64` 实机复测（前序 Apple Silicon 验收见 [构建 42 发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.2.0-build.42)，历史 TUN 实测见 [V1.1.0 发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.1.0)）；本版本未启用系统级 Guard 过滤扩展。
