import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { RelayDesktopAppsStatus } from '../../../../shared/relay/desktop-apps'
import { RelayDesktopAppsPanel } from './desktop-apps-panel'

const apps: RelayDesktopAppsStatus = {
  claude: {
    installed: true,
    appName: 'Claude',
    iconDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    desktopState: 'closed',
    runningProxyServer: null,
    expectedProxyServer: 'socks5://127.0.0.1:17890',
    matchesExpectedProxy: false,
    warnings: []
  },
  antigravity: {
    installed: true,
    appName: 'Antigravity',
    iconDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    appState: 'protected',
    runningProxyServer: 'http://127.0.0.1:7890',
    expectedProxyServer: 'http://127.0.0.1:7890',
    matchesExpectedProxy: true,
    arguments: [
      '--proxy-server=http://127.0.0.1:7890',
      '--proxy-bypass-list=localhost;127.0.0.1;[::1]'
    ],
    warnings: []
  },
  claudeProxyLive: true,
  antigravityProxyLive: true
}

describe('RelayDesktopAppsPanel', () => {
  it('renders short app names with icons and live proxy states', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: apps,
        onDesktopAction: vi.fn()
      })
    )
    expect(markup).toContain('>Claude<')
    expect(markup).toContain('>Antigravity<')
    expect(markup).toContain('data:image/png;base64,iVBORw0KGgo=')
    expect(markup).toContain('专用代理 · 17890')
    expect(markup).toContain('代理运行中 · 7890')
    expect(markup).toContain('Edge 登录…')
    expect(markup).toContain('代理启动')
    expect(markup).toContain('切到前台')
    expect(markup).not.toContain('启动Antigravity.command')
  })

  it('does not show a saved proxy as live when listeners are down', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: { ...apps, claudeProxyLive: false, antigravityProxyLive: false }
      })
    )
    expect(markup).toContain('请先开启 AI 专用监听')
    expect(markup).toContain('请先启动本地代理')
    expect(markup).not.toContain('代理运行中')
    expect(markup.match(/<button[^>]*disabled[^>]*>代理启动/g)).toHaveLength(2)
  })

  it('explains a stale port and an unverified Claude process without offering foreground activation', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: {
          ...apps,
          claude: { ...apps.claude, desktopState: 'unconfirmed' },
          antigravity: {
            ...apps.antigravity,
            expectedProxyServer: 'http://127.0.0.1:7892',
            matchesExpectedProxy: false
          }
        }
      })
    )
    expect(markup).toContain('端口 7890 与 7892 不符')
    expect(markup).toContain('代理参数未确认')
    expect(markup).not.toContain('切到前台')
  })

  it('keeps recovery available even if app inspection has not returned', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        desktopState: { host: 'lost', pending: false, uncertain: true }
      })
    )
    expect(markup).toMatch(/<button type="button" class="is-primary">确认恢复…/)
    expect(markup).not.toContain('取消并恢复')
  })

  it('switches Claude tile into restore and cancel controls while login session is active', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        desktopState: {
          host: 'running',
          pending: false,
          uncertain: false,
          snapshot: {
            phase: 'active',
            busy: false,
            hasRecord: true,
            source: 'relay',
            canClose: false,
            requiresRecoveryConsent: false,
            warnings: []
          }
        },
        onDesktopAction: vi.fn()
      })
    )
    expect(markup).toContain('完成并恢复')
    expect(markup).toContain('取消并恢复')
    expect(markup).not.toContain('Edge 登录…')
  })
})
