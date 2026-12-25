# Relay 介绍与下载页

纯静态中文页面，无构建依赖、统计脚本、外部字体或 CDN。页面展示实际应用截图，不使用手绘软件界面或虚构网络读数。

- 线上地址：<https://haiyangdeng.github.io/Relay/>
- 对应仓库：<https://github.com/haiyangdeng/Relay>
- 当前发布：<https://github.com/haiyangdeng/Relay/releases/latest>
- 历史版本：<https://github.com/haiyangdeng/Relay/releases>

## 本地预览

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory site
```

打开 `http://127.0.0.1:4173`。使用 HTTP 预览，以便浏览器读取版本 JSON；无需 npm 构建。

## 截图与图标

`assets/app-icon.png` 使用实际 Relay 图标。首页与截图区展示 Relay V1.2.0 构建 42 的六组浅色和深色截图。原图来自隔离的 macOS 虚拟机，拍摄环境与 SHA-256 见 [截图记录](../docs/assets/screenshots/README.md)。

更新截图时，同步替换本目录和仓库文档目录中的 PNG，保持字节一致。浅色图使用页面名，深色图追加 -dark。检查截图中没有私人订阅、地址或凭据，再更新截图记录、首页和脚本中的版本与缓存参数，并核对仓库首页的预览。素材来源见 [ASSETS](../docs/ASSETS.md)。

## 下载清单

`releases.json` 管理发行标签（不含 v 前缀）、发布日期、架构、文件名、下载 URL 与 SHA-256。同一应用版本的不同发行记录按构建号和日期区分；每张下载卡显示该架构资产的实际构建号。早期两个架构共用构建号的记录沿用发行级 buildVersion。下载仅在版本为 `published` 且同仓库 Release URL、文件名及摘要全部匹配时开放。JSON 不可用或数据无效时关闭动态入口；无 JavaScript 的访客仍可通过 GitHub Release 链接下载。

V1.3.0 的最新 Apple Silicon 与 Intel 安装包均为构建 50。标签为 `v1.3.0-build.50`，发布资产包括 `Relay-1.3.0-macOS-arm64.pkg`、`Relay-1.3.0-macOS-x64.pkg`、`Relay-1.3.0.50-source.tar.gz` 和 `SHA256SUMS`。原 `v1.3.0`（构建 46）、`v1.2.0-build.43`、`v1.2.0-build.42` 与 `v1.2.0`（构建 34）标签与资产保持保留。

准备发行时将状态设为 `pending`，暂不填写下载网址和摘要。上传并核对远端文件后，填写 `publishedAt` 和每个架构的 `url`、`sha256`，将状态改为 `published`。部署前还应核对 `index.html` 中无需 JavaScript 的下载链接，确保版本、文件名和构建号与正式发行一致。

## GitHub Pages

使用仓库的 `.github/workflows/pages.yml`，部署目录为 `site/`，安装包存放在 GitHub Releases，不进入 Pages 构建产物。仓库 Pages 来源选择 GitHub Actions，然后运行 `Publish introduction site (manual)` 工作流。工作流成功及公开页面可访问后，才算完成网页部署。

此页面沿用根目录 GPL-3.0 许可，保留 Clash Party 与 Mihomo 归属。页面不宣称系统级进程防直连或 Apple 公证。
