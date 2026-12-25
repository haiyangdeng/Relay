# 版本记录

## 1.3.0 · 构建 50 — 2026-12-25

Apple Silicon 与 Intel 同步更新至构建 50。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.3.0-build.50)

- **新增 Claude 未受保护启动自动安全重启（默认关闭，按需开启）**：
  - 针对 Claude 桌面端夜间静默自动更新自重启或误从 Dock / Finder 裸启导致丢失防直连参数的问题，在「桌面登录 → 应用启动」提供可选开关「未受保护启动时自动安全重启 Claude」（持久化至本机私有 `<stateRoot>/claude-auto-recover.json`，权限 `0600`，默认关闭）。
  - 严格限定仅后台 8 秒轮询连续确认 2 轮且 AI 专用监听在线时触发，只读状态查询与系统升级复检绝不触发副作用重启；绝不干扰已受保护进程触发的子进程直连告警。
  - 引入共享启动协调器与 Swift `onlyIfUnprotected` 原生守卫，主进程与界面对手动启动、手动/托盘安全重启、自动恢复及页面下方「开始专用登录…」执行统一互斥（保留「完成 / 取消 / 确认恢复」恢复通道）；重启前若检测到退出、登录中、已恢复保护或用户关闭开关则立即中止。
  - 只发送正常退出指令（绝不强杀），带 60 秒冷却与连续失败 2 次自动暂停；支持将重启前（含 Swift 启动前）观察到的短暂外网直连汇总写入恢复通知与记录，精准区分「已确认外网直连」「连接审计未完成」与「普通启动失败」。
- **优化「应用启动」面板状态可靠性**：
  - 应用状态与自动恢复开关采用独立读取（`Promise.allSettled`），单侧失败不篡改另一侧显示，开关读取失败或待确认时保持禁用并给出明确提示。
  - 维护独立单调刷新序号防止旧 IPC 回包覆盖推送的 `inProgress` 状态，并按时间戳优先展示更新的失败记录。
- **验证范围**：Apple Silicon 已在 macOS 27.3.1（Darwin 27.3.0）原生真机完成构建 50 覆盖升级、监听端口与系统代理基线核验及原生自测（含 58 项 Claude 防直连启动校验与 13 项内核监听归属校验）；Intel 安装包已完成同源编译、签名与逐字节一致性校验并通过 Rosetta `x86_64` 原生自测；独立离线复测通过全部 25 项既有/新增回归场景。Intel 真机图形界面、真实夜间自动更新实测与本版真实 TUN 接管仍待实测。

## 1.3.0 · 构建 46 — 2026-12-22

Apple Silicon 与 Intel 同步更新至构建 46。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.3.0)

- **适配 macOS 27（Darwin 27）内核 TCP 监听归属校验**：
  - 将 `RelayChildListenerVerifier` 与 `RelayTunOwnedChild` 中的 `net.inet.tcp.pcblist_n` Darwin allowlist 扩展至 `22–27`，保留逐字段 TLV 长度强校验，并重建双架构通用 TUN 与原生组件（`RelayTunHelper` / `RelayTunClient` / `RelayTunUninstall`、`RelayNative`、`RelayBrowser.app`）。
- **增强 Claude 本地防直连保护与托盘常驻告警**：
  - 桌面登录运行/待处理期间不再暂停每 8 秒执行一次的后台审计，仅在卸载/退出阶段暂停。
  - 菜单栏托盘常驻显示 Claude 保护异常状态（红色警示图标、`⚠️` 标记、悬停异常摘要，右键菜单置顶异常说明与一键「安全重启 Claude（恢复防直连）」入口），恢复正常后自动还原。
- **新增系统升级后自动本地只读环境复检（零外网请求）**：
  - 在 `<stateRoot>/os-environment-stamp.json`（权限 `0600`）记录当前 macOS 与 Darwin 版本；跨版本升级后自动执行纯本地只读复检（内核监听校验兼容性、Edge 强制代理及 `QuicAllowed`/`BuiltInDnsClientEnabled` 加固项完整性、Claude 防直连状态）。
  - 精准过滤原生 Edge 检测固定返回的 4 条通用说明（避免 6 项策略已完整生效时误报警告，同时保留缺失加固项告警与强制启用冲突报错）；Claude 复检严格 fail-closed 并复用进行中的实时检查（未取得新鲜结果时明确显示「待确认」，不再误报正常）。
- **新增通用「内网 HTTP 登录 302 跳转改写」白名单桥接与 Edge 导入提示**：
  - 在「桌面登录」新增默认关闭、仅存本机私有配置的明文 `http://` 导航 GET 重定向改写白名单（仅对命中前缀且 `Accept` 含 `text/html` 的 `301/302/303/307/308` 改写为 `200` 页面跳转并完整保留 `Set-Cookie`，自动对接 Antigravity「代理启动」）；所有 HTTPS（`CONNECT`）与非命中请求全透明透传，无需安装任何证书。
  - 在 Edge 策略面板补充 macOS 15+/26/27 手动点系统设置左下角「`+`」导入 `Claude-Edge-Network.mobileconfig` 的操作提示。
- **验证范围**：Apple Silicon 已在 macOS 27.3.1（Darwin 27.3.0）真机完成构建 46 覆盖升级、Edge 6 项强制策略生效核对、8 秒后台监控与原生自测（含 13 项内核监听归属校验与 53 项 Claude 防直连启动校验）以及独立只读复核；Intel 安装包已通过 Rosetta `x86_64` 原生自测与解包逐字节一致性校验，Intel 真机图形界面与真实 TUN 接管仍待实测。

## 1.2.0 · 构建 43 — 2026-12-20

Apple Silicon 与 Intel 同步更新至构建 43。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.2.0-build.43)

- **修复系统代理误报“配置冲突”导致开关显示关闭且无法开启的死锁**：
  - `RelaySystemProxy` 在比对系统实时代理快照与活动事务记录时加入语义归一化，兼容 macOS 系统设置保存网络配置时自动精简关闭态键（`0` 与键缺失）、未启用协议的闲置地址/端口、FTP 未启用时的默认 `FTPPassive = 1` 及空绕过列表；活跃代理参数、绕过规则与未知/凭据键仍保持严格比对。
  - 手动代理模式写入目标快照时主动清理历史残留的闲置 `ProxyAutoConfigURLString` 等未启用字段，同时保留 `record.original` 完整原值用于精确恢复。
- **新增非 detached 冲突的显式接管恢复路径与侧栏状态提示**：
  - 当系统代理确实被外部修改但仍指向当前端口（无法直接恢复原代理、也不满足 detached 自动归档）时，系统代理页对已落定的 `applied` 冲突事务提供显式「忽略冲突并重新接管」入口（绝不静默覆盖 `uncertain` 事务），保留旧历史记录并以当前系统状态为新基线重新应用。
  - 侧栏系统代理卡片在发生外部冲突时显示「冲突」状态提示，不再与普通“关闭”状态混淆。
- **验证范围**：已在原生 Intel Mac（macOS 26.6.2）完成从构建 42 覆盖升级至构建 43、界面核对与系统代理实测，原生 `x86_64` 自测（含 143 项系统代理自测）与 544 项相关 TypeScript 回归测试全部通过；Apple Silicon（`arm64`）已完成同源双架构编译、签名及解包逐字节一致性核对，真机界面与真实 TUN 接管待实测。

## 1.2.0 · 构建 42 — 2026-12-18

Apple Silicon 与 Intel 同步更新至构建 42。[发行说明](https://github.com/haiyangdeng/Relay/releases/tag/v1.2.0-build.42)

- **全新浅色/深色工作区界面**：重构概览仪表盘、导航侧栏、订阅管理、代理组、连接、流量与系统代理等页面视觉与交互布局，并修复系统代理输入框排版细节。
- **Claude 防直连保护全面加固（无需付费 Apple 系统扩展）**：
  - 新增纯本地 Darwin `libproc` 全进程树（含 Helper / CLI / MCP 子进程）IPv4/IPv6 TCP/UDP 实时连接审计，单 FD 异常失败关闭，不再静默误报“零直连”。
  - 新增每 8 秒运行一次的纯本地后台保护监控（零外网探测），可及时发现未保护裸启、外网直连、锁定端口偏离、专用监听中断或 `~/.claude/settings.json` 被篡改/删除，并支持在顶部横幅与「桌面登录」中一键优雅「安全重启」。
  - 新增手动触发的固定节点出口 IP 核验与本地私有基线管理，仅在用户主动点击时经固定节点专用代理发起探测，防止节点偏移或误保存未经确认的新出口地址。
  - 新增 `NODE_USE_ENV_PROXY=1` 注入、`NO_PROXY`（含带端口及空白/分号分隔令牌）与 `ALL_PROXY` 冲突自动治理、Edge 描述文件 `QuicAllowed=false` / `BuiltInDnsClientEnabled=false` 加固提示与代理凭据脱敏。
  - 新增内核级受管 TUN 子进程监听核验（`PROC_PIDT_SHORTBSDINFO` + `net.inet.tcp.pcblist_n` 一致性快照校验），准确识别 setuid-root 受管内核归属并拒绝无关 TCP 监听。
  - 全量扫描并按事务栈回溯 Claude Code 备份记录，修复超过 16 条备份或更新回滚/局部恢复后重启监控漏报配置丢失的问题。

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
