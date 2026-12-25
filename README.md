<div align="center">
  <img src="site/assets/app-icon.png" width="96" alt="Relay 应用图标" />
  <h1>Relay</h1>
  <p><strong>macOS 上的代理管理与 AI 客户端网络工作区。</strong></p>
  <p><a href="https://haiyangdeng.github.io/Relay/">产品介绍</a> · <a href="https://github.com/haiyangdeng/Relay/releases/latest">下载 V1.3.0</a> · <a href="docs/BUILD.md">源码构建</a> · <a href="https://github.com/haiyangdeng/Relay/issues">问题反馈</a> · <a href="#支持-relay">支持 Relay</a></p>
</div>

Relay 基于 Clash Party 与 Mihomo，将配置、订阅、代理组、分流规则、连接和日志集中在一个 macOS 应用中，并提供 Claude / Codex 专用代理、Claude 桌面端防直连安全启动与 Claude Code 配置工作流。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/overview-dark.png" />
  <img src="docs/assets/screenshots/overview.png" alt="Relay V1.2.0 工作区概览" />
</picture>

截图来自 V1.2.0（构建 42），使用示例配置。[浏览六组浅色和深色界面](https://haiyangdeng.github.io/Relay/#screenshots) · [查看截图记录](docs/assets/screenshots/README.md)

## 下载

需要 **macOS 13 或更新版本**。两种安装包均基于 V1.3.0（构建 50）同一份源码构建，首次安装使用空白配置；升级前请备份配置，从菜单完整退出 Relay 后安装。请勿将旧应用移入废纸篓，以免触发自动卸载。

| Mac 类型                    | 构建 | 验证情况                                                                                                                 | 安装包                                                                                                                          |
| --------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Apple Silicon（M 系列芯片） | 50   | macOS 27.3.1 真机完成构建 50 覆盖升级、监听归属、Claude 防直连校验（58/58）与 25 项独立离线复测                          | [下载 Apple Silicon 安装包](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/Relay-1.3.0-macOS-arm64.pkg) |
| Intel                       | 50   | 已同源编译、签名并独立拆包核对逐字节一致性，并通过 Rosetta `x86_64` 原生自测（含 58/58 Claude 启动校验）；真机界面待复测 | [下载 Intel 安装包](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/Relay-1.3.0-macOS-x64.pkg)           |

安装管理员组件需要 macOS 授权。应用采用 ad-hoc 签名，安装包未签名，未经 Apple 公证。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.3.0-build.50) · [SHA256SUMS](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/SHA256SUMS) · [统一对应源码](https://github.com/haiyangdeng/Relay/releases/download/v1.3.0-build.50/Relay-1.3.0.50-source.tar.gz)

## 功能

- **代理工作区**：本地配置与订阅、代理组、节点选择与延迟检测、规则、DNS、嗅探、连接和日志；支持死会话自愈、只读 NTP 时钟偏移容错与休眠唤醒恢复。
- **系统代理**：管理遵循 macOS 系统代理设置的应用，低延迟切换并保留 Relay 修改前的恢复记录。
- **AI 客户端防直连与配置**：Claude / Codex 固定节点专用代理；在不依赖付费 Apple 系统扩展的前提下提供「代理启动 / 安全重启 Claude 桌面端（断网不直连）」、Darwin 进程树 IPv4/IPv6 TCP/UDP 实时连接审计、8 秒本地后台保护监控与告警、手动固定节点出口 IP 基线核验，以及 Claude Code 配置备份、应用与恢复（支持 `NODE_USE_ENV_PROXY=1`、`NO_PROXY` / `ALL_PROXY` 安全核验与全量备份事务回溯）。
- **桌面应用启动**可从「桌面登录」查看 Claude 与 Antigravity 的运行状态、核对代理端口并启动应用。Claude 使用专用监听，Antigravity 使用当前本地 HTTP 代理。
- **浏览器与登录**：独立 Chrome 配置目录和专用代理入口；与防直连启动打通的 Edge 桌面专用登录与默认浏览器恢复流程。
- **日常操作**：在设置首页启用登录自启动、菜单栏快捷操作、关闭窗口后后台运行及点击 Dock 图标恢复主窗口、状态与流量统计、备份与恢复。
- **自动卸载**：将已安装的 `Relay.app` 拖入废纸篓后，由独立组件恢复 Relay 管理的配置并清理其进程、组件、登录项、专属数据、缓存与凭据，无需另跑卸载脚本。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/configuration-dark.png" />
  <img src="docs/assets/screenshots/configuration.png" alt="Relay V1.2.0 Claude Code 配置预览" />
</picture>

## 使用范围

Relay 的专用代理处理实际进入该入口的流量。**V1.3.0 未启用系统级 Guard 过滤扩展**。通过 Relay「安全启动 Claude 桌面端」或「桌面登录」启动的 Claude 桌面端，以及锁定固定节点专用端口的 Claude Code，在代理断网或 Relay 退出时会保持断网不直连，但从 Dock / 访达直接打开的未保护进程、客户端主动忽略代理或命中 `NO_PROXY` 例外时，不在该保护范围内。

V1.3.0 的 Apple Silicon 与 Intel 安装包均集成 TUN。系统代理和 TUN 可分别开启。关闭 TUN 后，Relay 恢复此前的系统代理状态。

与其他代理软件交替使用时，应错开监听端口，并让一个软件管理系统代理或 TUN 路由。客户端配置不会因为同时打开两个软件而自动切换。更多说明见 [使用与保护范围](docs/USAGE.md)。

自动卸载会删除 Relay 的专属数据，请先导出需要保留的配置。无法确认归属或恢复失败时会保留恢复记录。Apple Silicon 构建 23 在 macOS 虚拟机中经过两轮移入废纸篓、全新安装和首次导入测试。构建 25 修复了系统代理设置与配置检测页的端口显示。构建 24 的登录自启和 TUN 验收记录保留在[历史发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.0.0-build.24)。

## 本地开发

使用 Node.js 24、pnpm 11.8.0；原生构建需要 Xcode Command Line Tools，修改版 Mihomo 构建需要固定 Go 工具链。完整流程见 [BUILD](docs/BUILD.md)。

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build:relay
```

`build:relay` 只编译界面与主进程，不安装 App、开启代理或生成安装包。原生资源与安装包使用独立的显式构建步骤。测试保留在 `src/`、`native/` 和 `scripts/relay/`；部分专项检查依赖 macOS 或预生成 fixture，不能把全部脚本视为开箱即跑的单元测试。

| 目录               | 内容                                    |
| ------------------ | --------------------------------------- |
| `src/`             | Electron 主进程、桥接、React 界面与测试 |
| `native/`          | Swift 原生集成、浏览器入口与管理员组件  |
| `core-extensions/` | 固定 Mihomo 上游版本及修改补丁          |
| `scripts/`         | 构建、资源准备与验证                    |
| `site/`            | GitHub Pages 产品介绍与下载页面         |
| `docs/`            | 使用、构建、许可来源及真实截图          |

公开源码不附带个人订阅、节点密码、运行日志或依赖目录。提交问题前请脱敏，参考 [SECURITY](SECURITY.md)。

## 支持 Relay

如果 Relay 对你有帮助，欢迎随心赞助，支持后续维护与更新。谢谢你的认可！

使用支付宝扫一扫，或点击原图保存后识别。

<a href="site/assets/support-alipay.png"><img src="site/assets/support-alipay.png" width="320" alt="支持 Relay：支付宝赞助收款码" /></a>

## 来源与许可

Relay 是 Clash Party 的派生项目，不是其官方版本，也不属于 Anthropic、OpenAI 或 Microsoft。

- Clash Party 基线：**v2.0.4**，提交 `ac294fed972c0c25c641abe603c3a6fe709dfdb3`。
- Mihomo 和本地修改的固定来源、构建入口及补丁保留在 [`core-extensions/`](core-extensions/)。
- 保留 [GNU GPL v3 许可证](LICENSE)、[项目声明](NOTICE.md) 和 [第三方来源](docs/THIRD_PARTY_NOTICES.md)。第三方组件遵循各自许可证。
- 商标与现有美术素材的来源记录见 [ASSETS](docs/ASSETS.md)；源码许可证不自动覆盖第三方商标或未记录的素材权利。
