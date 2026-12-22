function setupPreview(preview) {
  const original = preview.querySelector('.screenshot-link')
  const image = original.querySelector('img')
  const themes = preview.querySelector('.preview-themes')
  const choices = preview.querySelectorAll('[data-screen]')
  const caption = preview.querySelector('[aria-live]')
  let current = preview.querySelector('[aria-current="true"]')
  let theme = themes.querySelector('[aria-pressed="true"]')

  function render() {
    const suffix = theme.dataset.theme === 'dark' ? '-dark' : ''
    const src = (name) => `./assets/screenshots/${name}${suffix}.png?v=42`
    const title = current?.querySelector('strong').textContent ?? '概览'
    for (const choice of choices) {
      choice.setAttribute('aria-current', String(choice === current))
      choice.href = src(choice.dataset.screen)
    }
    for (const button of themes.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button === theme))
    }
    original.href = src(current?.dataset.screen ?? 'overview')
    image.src = original.href
    image.alt = `Relay V1.2.0 ${theme.textContent.trim()}工作区 · ${title}`
    if (caption) caption.textContent = `${title} · ${theme.textContent.trim()}`
  }

  for (const choice of choices) {
    choice.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      current = choice
      render()
    })
  }
  for (const button of themes.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      theme = button
      render()
    })
  }
  themes.hidden = false
}

document.querySelectorAll('[data-preview]').forEach(setupPreview)

const workflows = {
  code: {
    client: 'Claude Code',
    detail: '客户端代理配置',
    icon: '#i-terminal',
    title: '先预览，再应用配置。',
    description:
      '在「Claude Code 配置」中核对端口、节点和内网例外。向下找到「读取实际配置并准备」，确认后点击「备份并配置」。',
    points: [
      '检查专用 HTTP 端口及 NO_PROXY、ALL_PROXY 冲突',
      '修改前自动备份，可从备份恢复',
      '重新打开 Claude Code 会话，读取新配置'
    ]
  },
  desktop: {
    client: 'Claude 桌面端',
    detail: '安全启动',
    icon: '#i-shield',
    title: '从 Relay 启动，核对连接。',
    description:
      '在「Claude 与 Codex」安全启动或重启 Claude，查看桌面端及其子进程的连接。需要登录时，在「桌面登录」检查 Edge 设置。',
    points: [
      '检查 IPv4 和 IPv6 上的 TCP、UDP 连接',
      '后台监控默认每 8 秒检查一次（桌面登录期间持续审计），异常时在托盘常驻提醒',
      '可手动记录固定节点的出口 IP，再次核验是否变化'
    ]
  },
  browser: {
    client: '专用浏览器',
    detail: '独立 Chrome 配置',
    icon: '#i-globe',
    title: '为 Claude Code 登录单独打开 Chrome。',
    description:
      'RelayBrowser 使用独立的 Chrome 配置目录。打开前会核对专用代理端口，登录过程和日常浏览分开。',
    points: [
      '使用当前 Relay 实例管理的专用代理',
      '代理校验失败时停止打开登录页',
      'Claude 桌面端的 Edge 登录在「桌面登录」中管理'
    ]
  },
  codex: {
    client: 'Codex',
    detail: '手动配置代理',
    icon: '#i-code',
    title: '复制专用地址，手动配置 Codex。',
    description:
      '在「Claude 与 Codex」检查监听状态并复制专用代理地址。根据启动方式配置 Codex，再到「连接」核对实际流量。',
    points: [
      '可复制专用 HTTP 或 SOCKS5 地址',
      'Relay 只检查 Codex 配置文件是否存在，不会改写它',
      '客户端的代理支持和绕过规则会影响实际连接路径'
    ]
  }
}

const tabs = [...document.querySelectorAll('[data-workflow]')]
function selectWorkflow(tab) {
  const item = workflows[tab.dataset.workflow]
  if (!item) return
  for (const button of tabs) {
    const selected = button === tab
    button.setAttribute('aria-selected', String(selected))
    button.tabIndex = selected ? 0 : -1
  }
  document.querySelector('#workflow-panel').setAttribute('aria-labelledby', tab.id)
  document.querySelector('#flow-client').textContent = item.client
  document.querySelector('#flow-client-detail').textContent = item.detail
  document.querySelector('#flow-icon').setAttribute('href', item.icon)
  document
    .querySelector('.flow-diagram')
    .setAttribute('aria-label', `${item.client} 经 Relay 专用代理连接指定节点`)
  document.querySelector('#workflow-title').textContent = item.title
  document.querySelector('#workflow-description').textContent = item.description
  document.querySelector('#workflow-points').replaceChildren(
    ...item.points.map((point) => {
      const li = document.createElement('li')
      li.textContent = point
      return li
    })
  )
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectWorkflow(tab))
  tab.addEventListener('keydown', (event) => {
    let next
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = tabs.length - 1
    if (next !== undefined) {
      event.preventDefault()
      tabs[next].focus()
      selectWorkflow(tabs[next])
    }
  })
})

function githubRepository(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null
    if (!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(url.pathname)) return null
    return `${url.origin}${url.pathname.replace(/\/$/, '')}`
  } catch {
    return null
  }
}

function downloadableAsset(release, asset, repository) {
  if (
    release.status !== 'published' ||
    !repository ||
    !asset ||
    !/^[a-f0-9]{64}$/i.test(asset.sha256 ?? '')
  )
    return null
  if (
    typeof asset.filename !== 'string' ||
    !/^Relay-[A-Za-z0-9._-]+\.(zip|dmg|pkg)$/.test(asset.filename)
  )
    return null
  if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(release.version)) return null
  if (typeof release.publishedAt !== 'string' || !Number.isFinite(Date.parse(release.publishedAt)))
    return null
  try {
    const url = new URL(asset.url)
    const expected = `${repository}/releases/download/v${release.version}/${asset.filename}`
    if (url.href !== expected) return null
    return url.href
  } catch {
    return null
  }
}

function appVersion(release) {
  return release.version.replace(/-build\.\d+$/, '')
}

let manifest
const picker = document.querySelector('#release-version')
function renderRelease(version) {
  const release = manifest?.releases.find((item) => item.version === version)
  if (!release) return
  const repository = githubRepository(manifest.repositoryUrl)
  let ready = 0
  const cards = [...document.querySelectorAll('[data-arch]')]
  cards.forEach((card) => {
    const asset = release.assets.find((item) => item.arch === card.dataset.arch)
    const url = downloadableAsset(release, asset, repository)
    const button = card.querySelector('.download-button')
    const checksum = card.querySelector('.checksum')
    const metadata = card.querySelector('.asset-meta')
    button.replaceChildren(
      document.createTextNode(
        url ? `下载构建 ${asset.buildVersion ?? release.buildVersion}` : '待验证发布'
      )
    )
    button.removeAttribute('href')
    button.setAttribute('aria-disabled', String(!url))
    button.tabIndex = url ? 0 : -1
    checksum.hidden = !url
    checksum.open = false
    checksum.querySelector('code').textContent = ''
    checksum.querySelector('.copy-status').textContent = ''
    if (url) {
      ready += 1
      button.href = url
      metadata.textContent = asset.filename
      checksum.querySelector('code').textContent = asset.sha256.toLowerCase()
    } else {
      metadata.textContent = '核验完成后可查看安装包和 SHA-256。'
    }
  })
  const notesLink = document.querySelector('#release-notes-link')
  if (repository && ready) {
    notesLink.href = `${repository}/releases/tag/v${release.version}`
    notesLink.textContent = '查看发行说明、源码与验证范围 ↗'
  } else {
    notesLink.href = 'https://github.com/haiyangdeng/Relay/releases'
    notesLink.textContent = '查看已发布版本 ↗'
  }
  document.querySelector('#minimum-os').textContent = `需要 ${release.minimumOS}`
  document.querySelector('#release-description').textContent = ready
    ? `V${appVersion(release)} · ${release.publishedAt.slice(0, 10)} 发布`
    : `V${appVersion(release)} 安装包待验证后发布。`
  document.querySelector('#release-status span:last-child').textContent =
    ready === cards.length
      ? '已发布 · 请按 Mac 芯片类型选择版本'
      : ready
        ? '部分安装包已发布 · 其余架构仍待验证'
        : '待验证发布 · 当前没有可下载的安装包'
  document.querySelector('.release-notes summary span:first-child').textContent =
    `V${appVersion(release)} 版本内容`
  document.querySelector('#release-notes-list').replaceChildren(
    ...release.notes.map((note) => {
      const li = document.createElement('li')
      li.textContent = note
      return li
    })
  )
}

function validManifest(value) {
  return (
    value &&
    value.schemaVersion === 1 &&
    typeof value.currentVersion === 'string' &&
    Array.isArray(value.releases) &&
    value.releases.length > 0 &&
    value.releases.some((r) => r.version === value.currentVersion) &&
    value.releases.every(
      (r) =>
        r &&
        /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(r.version) &&
        ['pending', 'published'].includes(r.status) &&
        typeof r.minimumOS === 'string' &&
        Array.isArray(r.assets) &&
        r.assets.every(
          (a) =>
            a &&
            ['arm64', 'x64'].includes(a.arch) &&
            /^[1-9]\d*$/.test(a.buildVersion ?? r.buildVersion ?? '')
        ) &&
        new Set(r.assets.map((a) => a.arch)).size === r.assets.length &&
        Array.isArray(r.notes) &&
        r.notes.every((n) => typeof n === 'string')
    ) &&
    new Set(value.releases.map((r) => r.version)).size === value.releases.length
  )
}

fetch('./releases.json', { cache: 'no-cache' })
  .then((response) => {
    if (!response.ok) throw new Error('manifest unavailable')
    return response.json()
  })
  .then((value) => {
    if (!validManifest(value)) throw new Error('manifest invalid')
    manifest = value
    const current = manifest.releases.find((release) => release.version === manifest.currentVersion)
    const available = current.assets.filter((asset) =>
      downloadableAsset(current, asset, githubRepository(manifest.repositoryUrl))
    ).length
    document.querySelector('.header-cta').firstChild.textContent = `V${appVersion(current)} `
    document.querySelector('.release-pill').textContent = `V${appVersion(current)}`
    const [first, second] = current.assets.map(
      (asset) => asset.buildVersion ?? current.buildVersion
    )
    document.querySelector('#release-strip-note').textContent = !available
      ? '安装包将在验证完成后提供。'
      : available === 2 && first === second
        ? `Apple Silicon 与 Intel · 构建 ${first}`
        : '按 Mac 芯片类型选择对应安装包。'
    document
      .querySelector('.footer-note')
      .replaceChildren(
        document.createTextNode('基于开源，共同改进。'),
        document.createElement('br'),
        document.createTextNode(
          `GPL-3.0 · V${appVersion(current)}${available ? '' : ' 发布准备版'}`
        )
      )
    picker.replaceChildren(
      ...manifest.releases.map((release) => {
        const option = document.createElement('option')
        option.value = release.version
        const downloadable = release.assets.some((asset) =>
          downloadableAsset(release, asset, githubRepository(manifest.repositoryUrl))
        )
        const displayVersion = release.version.replace('-build.', ' · 构建 ')
        option.textContent = `V${displayVersion} · ${downloadable ? release.publishedAt.slice(0, 10) : '待验证'}`
        return option
      })
    )
    picker.value = manifest.currentVersion
    const repo = githubRepository(manifest.repositoryUrl)
    if (repo) {
      const link = document.querySelector('#repository-link')
      link.href = repo
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.hidden = false
    }
    renderRelease(manifest.currentVersion)
  })
  .catch(() => {
    document.querySelector('#release-status span:last-child').textContent =
      '版本清单暂不可用 · 下载入口暂不开放'
  })
picker.addEventListener('change', () => renderRelease(picker.value))
document.querySelectorAll('.copy-checksum').forEach((button) => {
  button.addEventListener('click', async () => {
    const value = button.closest('.checksum').querySelector('code').textContent
    const status = button.parentElement.querySelector('.copy-status')
    try {
      await navigator.clipboard.writeText(value)
      status.textContent = '校验值已复制'
    } catch {
      status.textContent = '无法自动复制，请选择上方校验值复制。'
    }
  })
})
