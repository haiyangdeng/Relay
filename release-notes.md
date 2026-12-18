# Relay V1.2.0（构建 42）

2026 年 12 月 18 日 · 构建 42 · 适用于 macOS 13 或更高版本

## 这次更新了什么

- **双主题界面全面焕新**：重构概览、导航侧栏、订阅管理、代理组、流量、运行状态与系统代理等整套界面视觉与排版，兼顾浅色与深色外观，并修复系统代理配置输入框宽度细节。
- **Claude 防直连与全进程树审计（无需付费 Apple 系统扩展）**：
  - 通过 Darwin `libproc` 对 Claude 桌面端及其全部子进程（Helper / CLI / MCP）执行 IPv4/IPv6 TCP/UDP 实时连接审计；遇到进程不可读、零进程异常或单连接信息读取异常时严格失败关闭，避免误报“安全”。
  - 新增每 8 秒运行的纯本地后台保护监控（不发起任何主动外网请求），实时检测未受保护启动、外网直连、锁定端口偏离、专用监听中断以及 `~/.claude/settings.json` 被外部修改或删除，支持顶部告警条一键「安全重启」。
  - 新增用户手动触发的「核验出口 IP」与本地基线比对（仅经由固定节点专用代理探测），确认新基线时严格绑定已审阅的出口地址与节点路由。
  - 完善 Claude Code 配置防护：支持 `NODE_USE_ENV_PROXY=1`、带端口及空格/分号分隔的 `NO_PROXY` 检测、自动清理冲突 `ALL_PROXY`（纳入备份与自动卸载）、通知凭据脱敏，以及全量备份事务栈回溯（不受 16 条数量截断，也不被失败回滚或局部恢复遮蔽）。
  - 升级 Edge 策略模板与检测提示，新增 `QuicAllowed=false` 与 `BuiltInDnsClientEnabled=false` 加固建议。
- **TUN 受管监听内核归属核验**：新增基于 `PROC_PIDT_SHORTBSDINFO` 与内核 `net.inet.tcp.pcblist_n` 一致性快照的子进程监听校验，兼容 setuid-root 受管内核（`ruid=当前用户, euid=0`），防止将无关本地 TCP 监听误判为专用代理。

## 下载与升级

| Mac 芯片      | 安装包                                                                                                           | SHA-256                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Apple Silicon | [下载 arm64](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.42/Relay-1.2.0-macOS-arm64.pkg) | `13cc2e24751e436fbe9d2e8021fbc130040395579d1654c9e418790b84869def` |
| Intel         | [下载 x64](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.42/Relay-1.2.0-macOS-x64.pkg)     | `499fb062b44068e5b1891698db8a3da901205b7ba51f265ddb4d9c89e8f54746` |

[对应源码](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.42/Relay-1.2.0.42-source.tar.gz) · [SHA256SUMS](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0-build.42/SHA256SUMS) · [产品介绍](https://haiyangdeng.github.io/Relay/) · [历史版本](https://github.com/haiyangdeng/Relay/releases)

升级前请备份配置并从菜单退出 Relay，关闭窗口后程序仍可能在后台运行。选择与 Mac 芯片匹配的安装包，核对 SHA-256 后安装。请勿将旧应用拖入废纸篓，这会触发自动卸载和专属数据清理。

两个安装包均包含系统代理、TUN 和自动卸载组件，安装需要管理员授权。应用采用 ad-hoc 签名，安装包未签名，未经 Apple 公证。

## 已验证的范围

- **Apple Silicon（macOS 15.7.7 虚拟机 + 宿主机）**：在隔离虚拟机与宿主机完成覆盖升级、受管 TUN 监听身份校验（连续 10 次双端口通过）、全量历史备份及回滚/局部恢复场景对照验证（18 项）、单连接读取异常失败关闭判断、每 8 秒后台监控、固定节点专用监听（17890/17891）、Edge 策略匹配与出口 IP 基线核验。
- **自动化回归与双架构校验**：TypeScript 类型/格式/规范检查、全量 Vitest 回归测试与公开源码检查通过；双架构 `.pkg` 独立解包核对 `app.asar` 与通用 `RelayNative` 字节一致、签名完整与 TUN 准入校验通过；`RelayNative` 在原生 `arm64` 与 Rosetta `x86_64` 下各通过 992 项原生自测。
- **未覆盖范围**：Intel 安装包通过 Rosetta 完成离线组件与原生自测验证，尚未在原生 Intel Mac 上验证图形界面；本轮未在真实网络下重新执行完整 TUN 接管与断网实测（历史 TUN 实测记录见 [V1.1.0 发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.1.0)）；本版本未启用系统级 Guard 过滤扩展。
