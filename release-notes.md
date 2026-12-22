# Relay V1.3.0（构建 46）

2026 年 12 月 22 日 · 构建 46 · 适用于 macOS 13 或更高版本

## 这次更新了什么

- **适配 macOS 27（Darwin 27）内核 TCP 监听归属校验**：
  - `RelayChildListenerVerifier` 与 `RelayTunOwnedChild` 的 `net.inet.tcp.pcblist_n` Darwin 版本 allowlist 扩展至 `22–27`，保留逐字段 TLV 长度强校验，并同步重建双架构通用 `RelayTunHelper` / `RelayTunClient` / `RelayTunUninstall`、`RelayNative` 与 `RelayBrowser.app`。
- **增强 Claude 防直连后台审计与托盘常驻状态**：
  - 移除桌面登录运行/待处理期间暂停 `claudeMonitor` 的逻辑，避免登录窗口期出现 8 秒审计盲区。
  - 托盘常驻显示 Claude 保护异常状态（红色警示图标、`⚠️` 标记、悬停摘要、菜单顶部异常说明与一键「安全重启 Claude（恢复防直连）」入口），恢复正常后自动还原。
- **新增系统升级后自动本地只读环境复检（零外网请求）**：
  - 在本机私有状态目录记录 `macOS` 与 `Darwin` 版本（权限 `0600`）；后续跨版本升级 macOS 后自动核验内核监听校验兼容性、Edge 强制代理与 `QuicAllowed`/`BuiltInDnsClientEnabled` 加固项完整性，以及 Claude 保护监控状态。
  - 精准过滤原生 Edge 检测固定返回的 4 条通用说明（避免 6 项策略已完整生效时误报警告，同时保留缺失加固项告警与强制启用冲突报错）；Claude 复检严格 fail-closed 并复用进行中的实时检查（未取得新鲜结果时明确显示「待确认」，不再误报正常）。
- **新增通用「内网 HTTP 登录 302 跳转改写」白名单桥接与 Edge 导入提示**：
  - 在「桌面登录」新增默认关闭、仅存本机私有配置的明文 `http://` 白名单重定向改写（仅改写命中前缀且 `GET` + `Accept: text/html` + 导航请求的 `301/302/303/307/308` 为 `200` 页面跳转并完整保留 `Set-Cookie`，自动对接 Antigravity「代理启动」）；所有 HTTPS（`CONNECT`）与非命中 HTTP 请求全透明透传，无需安装任何证书，不影响 Claude 专用监听（17890/17891）。
  - 在「桌面登录」Edge 描述文件指引中补充 macOS 15+/26/27 手动点系统设置左下角「`+`」导入 `Claude-Edge-Network.mobileconfig` 的操作提示。

## 下载与升级

| Mac 芯片      | 安装包                                                                                                  | SHA-256                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Apple Silicon | [下载 arm64](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0/Relay-1.3.0-macOS-arm64.pkg) | `1d4a862b899e44ddc118828ee8e835875c16eb1ee6b20775a9668205627c03c3` |
| Intel         | [下载 x64](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0/Relay-1.3.0-macOS-x64.pkg)     | `a54b839ff863a18f7734d0c67c9fb74af2fe906da51534a7e798d5d19c08c0e3` |

[对应源码](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0/Relay-1.3.0.46-source.tar.gz) · [SHA256SUMS](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0/SHA256SUMS) · [产品介绍](https://haiyangdeng.github.io/Relay/) · [历史版本](https://github.com/haiyangdeng/Relay/releases)

升级前请备份配置并从菜单退出 Relay，关闭窗口后程序仍可能在后台运行。选择与 Mac 芯片匹配的安装包，核对 SHA-256 后安装。请勿将旧应用拖入废纸篓，这会触发自动卸载和专属数据清理。

两个安装包均包含系统代理、TUN 和自动卸载组件，安装需要管理员授权。应用采用 ad-hoc 签名，安装包未签名，未经 Apple 公证。

## 已验证的范围

- **Apple Silicon（`arm64`，macOS 27.3.1 / Darwin 27.3.0 原生真机）**：已完成覆盖升级、Edge 6 项强制策略（含 `QuicAllowed=false` 与 `BuiltInDnsClientEnabled=false`）核验、8 秒后台监控观察与独立只读复核；随包 `RelayNative --self-test` 通过 13/13 内核 TCP 监听归属校验与 53/53 Claude 防直连启动校验。
- **自动化回归与双架构校验**：`format:check`、`typecheck`、ESLint、460 项 Vitest 回归测试、`test_public_build.py`（9/9）与公开源码隐私扫描（1,886 个文件 0 命中）全部通过；`arm64` 与 `x64` 两份 `.pkg` 独立拆包验证签名、`verify-bundled-tun-admission.cjs`、`app.asar` / `RelayNative` / `RelayTunClient` 逐字节一致，且 `x86_64` 在 Rosetta 下通过随包 `RelayNative --self-test`。
- **未覆盖范围**：本轮未在 Intel 真机上验收图形界面，也未重新执行真实 TUN 接管实测（历史 TUN 实测见 [V1.1.0 发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.1.0)）；本版本未启用系统级 Guard 过滤扩展，且不做后台静默外网探测。
