# Relay V1.2.0

2026 年 12 月 16 日 · 构建 34 · 适用于 macOS 13 或更高版本

## 这次更新了什么

- **桌面登录**新增 Claude 和 Antigravity 的快捷入口。可查看应用图标、运行状态和代理端口。Claude 使用专用监听，Antigravity 使用 Relay 当前的本地 HTTP 代理，保留本机回环直连。代理参数不匹配时，界面会提示先退出已有进程。
- **窗口与外观**优化了浅色和深色下的应用卡片。关闭主窗口后，点击 Dock 图标可重新显示并聚焦窗口。窗口设置保存前会检查版本，避免覆盖托盘刚刚修改的选项。
- **代理与唤醒**修复了旧恢复任务可能干扰新实例的问题。唤醒后遇到短暂的状态读取失败时会复查，已切换的代理保留自己的连接。
- **运行状态**修复了侧栏读数不完整后不再重试、代理组筛选混入无关测速结果，以及 TUN 接管后仍显示旧数据的问题。恢复界面偏好后，重复恢复的入口会禁用。

## 下载与升级

| Mac 芯片      | 安装包                                                                                                  | SHA-256                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Apple Silicon | [下载 arm64](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0/Relay-1.2.0-macOS-arm64.pkg) | `9f4c79d690e9bf338f4b7f83af612ba0dd0d5b160c8a588c1d7039fcdd4afa80` |
| Intel         | [下载 x64](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0/Relay-1.2.0-macOS-x64.pkg)     | `b237501218cf4c86b7b6dac63a401b41858d3b77a41b7fe36a40d23dbda9af16` |

[对应源码](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0/Relay-1.2.0.34-source.tar.gz) · [SHA256SUMS](https://github.com/haiyangdeng/Relay/releases/download/v1.2.0/SHA256SUMS) · [产品介绍](https://haiyangdeng.github.io/Relay/) · [历史版本](https://github.com/haiyangdeng/Relay/releases)

升级前请备份配置并从菜单退出 Relay，关闭窗口后程序仍可能在后台运行。选择与 Mac 芯片匹配的安装包，核对 SHA-256 后安装。请勿将旧应用拖入废纸篓，这会触发自动卸载和专属数据清理。

两个安装包均包含系统代理、TUN 和自动卸载组件，安装需要管理员授权。应用采用 ad-hoc 签名，安装包未签名，未经 Apple 公证。

## 已验证的范围

- 在 macOS 15.7.7 Apple Silicon 虚拟机上从构建 33 升级到 34，检查了浅色和深色界面、Dock 恢复、节点切换、普通代理启停、设置冲突以及界面偏好恢复。
- 两种架构均检查了应用签名、安装内容和两套内核的离线配置。Intel 组件通过 Rosetta 运行了原生自检和 Electron 的 Node 模式，尚未在 Intel Mac 上验证图形界面。
- 本次没有用真实账号验证第三方登录，也没有在真实网络上重新验证 TUN、系统代理接管或远程服务。Antigravity 的代理参数检查只覆盖启动配置，不能据此判断所有应用流量或内网页面均可访问。此版本没有启用系统级 Guard 过滤扩展。
