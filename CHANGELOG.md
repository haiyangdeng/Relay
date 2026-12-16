# 版本记录

## 1.2.0 — 2026-12-16

Apple Silicon 与 Intel 同步更新至构建 34。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.2.0)

- 在「桌面登录」中加入 Claude 和 Antigravity 的快捷入口、应用状态及代理端口核对，适配深色和浅色外观。
- 修复关闭窗口后点击 Dock 图标无法恢复主界面的问题。窗口设置遇到版本冲突时会提示重新读取，避免覆盖托盘中的新改动。
- 修复普通代理恢复任务干扰新实例、唤醒误清连接、侧栏不再重试、代理组筛选显示无关结果和 TUN 切换后沿用旧数据等问题。
- 修复界面偏好重复恢复，更新本地升级与核心恢复提示。

## 1.1.0 — 2026-12-01

统一 Apple Silicon（`arm64`）与 Intel（`x64`）源码与双架构安装包，内部构建号 30。

- 新增不依赖付费 Apple 系统扩展的 Claude 桌面端防直连安全启动与状态核验，并与 Edge 桌面专用登录打通；修复默认浏览器切换/恢复时的 LaunchServices 缓存刷新竞态。
- 修复残留死会话阻断启动的问题，注入 Mihomo 只读 NTP 缓解时钟偏移断连，完善休眠唤醒恢复与轮询性能。
- 系统代理 Helper 改为 `ProcessType=Standard` 并增加锁重试与活跃网卡筛选，显著降低冷/热切换耗时。
- 改进 TUN 首次启动速度与可靠性，修复 Darwin 22–25 `pcblist_n` 与 BSD 路由结构体边界读取，兼顾 Apple Silicon 与 Intel。
- Apple Silicon 已在 macOS 15.7.7 虚拟机完成安装、自愈、系统代理、冷/热 TUN 与离线抓包验证；Intel 已完成双架构编译、签名、准入与载荷核验，尚待原生 Intel 实机验收。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.1.0)

## 1.0.0 · Intel 构建 28 / Apple Silicon 构建 25 — 2026-11-28

- Intel 构建 28 修复启动设置未改变时的重复写入、首次核心配置检查超时与安装锁身份检查；Apple Silicon 沿用原构建 25。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.0.0-build.28)

## 1.0.0 · 构建 25 — 2026-11-24

- 修正系统代理设置页与配置检测页把独立 HTTP 端口显示为当前系统代理端口的问题。
- Apple Silicon 版从构建 24 升级后，18 个配置与历史文件的摘要一致，混合与独立 HTTP 入口均通过测试请求验证。Intel 包已完成归档检查。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.0.0-build.25)

## 1.0.0 · 构建 24 — 2026-11-24

- 设置首页提供「开机自启动」开关。可直接查看和更改当前账户的登录启动状态。若 macOS 暂停了后台活动，设置页会提示所需许可。
- Apple Silicon 与 Intel 均更新到构建 24。Apple Silicon 版已在 macOS 虚拟机验证重启后的登录自启、首次开启系统代理和 TUN 切换。Intel 安装包已核对组件架构与应用签名，原生登录和联网仍待实测。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.0.0-build.24)

## 1.0.0 · Apple Silicon 构建 23 — 2026-11-23

- 导入配置后可直接点击左侧系统代理开关。修复普通代理组和 GLOBAL 记住同一节点时首次启动失败的问题。
- 选中配置或节点即应用，代理组按钮仅对本组测速。TUN 与系统代理可同时工作，关闭 TUN 后保留原系统代理状态。
- Apple Silicon 安装包已集成 TUN。Intel 下载继续提供 11 月 13 日的构建 2，文件和校验值均沿用原版。
- Apple Silicon macOS 虚拟机完成两轮全新安装、首次点击系统代理或 TUN、网络连通性及恢复验证。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.0.0-build.23)

## 1.0.0 — 2026-11-13

首个 GitHub 发行版本，内部构建号 2。

- macOS 代理工作区：订阅、本地配置、节点选择、规则与网络状态。
- Claude / Codex 专用代理与客户端配置工作流。
- Claude Code 配置备份、应用与恢复；Relay 绑定的专用浏览器入口。
- 桌面登录默认浏览器恢复流程、菜单栏操作和后台运行。
- 修正退出流程、PAC 生命周期与系统代理恢复链。
- 增加拖入废纸篓触发的独立自动卸载，覆盖自有进程、组件、登录项、数据、缓存及凭据；配置恢复保留用户之后的修改。
- Apple Silicon 与 Intel 安装包，真实软件截图和 GitHub Pages 介绍下载页。
- 保留 GPL 与上游来源说明，分离私有运行材料与公开源码。

本轮完成代码、离线回归、独立审阅和包内资源／签名校验；完整系统卸载尚未实机验收。签名、安装要求和能力边界见 [Release](https://github.com/haiyangdeng/Relay/releases/tag/v1.0.0)。
