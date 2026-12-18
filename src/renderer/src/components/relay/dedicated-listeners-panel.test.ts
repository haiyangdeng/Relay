import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  validateClaudeDesktopLaunchResult,
  validateClaudeDesktopStatus
} from '../../../../shared/relay/ai-clients'
import { RelayDedicatedListenersPanel } from './dedicated-listeners-panel'
import { RelayAiClientsPanel } from './ai-clients-panel'

describe('dedicated listener entry points', () => {
  it('leaves dedicated listeners disabled by default and supports a SOCKS-only draft', () => {
    const props = { disabled: false, defaultRoute: '节点', onChange: () => {} }
    const initial = renderToStaticMarkup(createElement(RelayDedicatedListenersPanel, props))
    expect(initial).not.toContain('checked=""')
    const socks = renderToStaticMarkup(
      createElement(RelayDedicatedListenersPanel, {
        ...props,
        disabled: true,
        plan: { socksPort: 17890, route: '节点' }
      })
    )
    expect(socks).toContain('<fieldset disabled="">')
    expect(socks).toContain('value="17890"')
    expect(socks).toContain('value="节点"')
  })
  it('requires an explicit association check instead of showing a saved success on mount', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayAiClientsPanel, {
        claudeCodePort: 17891,
        busy: false,
        onBusy: () => {},
        onAssociate: () => {}
      })
    )
    expect(markup).toContain('检查本次监听与客户端关联')
    expect(markup).toContain('安全启动 Claude 桌面端（断网不直连）')
    expect(markup).not.toContain('已确认属于本次实例')
    expect(markup).not.toContain('将专用HTTP入口填入Code草稿')
  })
  it('validates fail-closed Claude Desktop status and launch receipts strictly', () => {
    const status = validateClaudeDesktopStatus({
      installed: true,
      desktopState: 'protected',
      runningProxyServer: 'socks5://127.0.0.1:17890',
      expectedProxyServer: 'socks5://127.0.0.1:17890',
      matchesExpectedProxy: true,
      failClosedArguments: ['--proxy-server=socks5://127.0.0.1:17890', '--disable-quic'],
      claudeCode: {
        exists: true,
        configuredProxy: 'http://127.0.0.1:17891',
        allFourMatch: true,
        pinnedToDedicated: true,
        noProxySafe: true,
        allProxySafe: true,
        browserPinned: true
      },
      socketAudit: {
        inspected: true,
        processCount: 4,
        proxiedCount: 2,
        loopbackCount: 3,
        directExternalTcp: 0,
        directExternalUdp: 0,
        directExternalIpv6: 0
      },
      warnings: []
    })
    expect(status.desktopState).toBe('protected')
    expect(status.claudeCode.pinnedToDedicated).toBe(true)
    expect(status.claudeCode.allProxySafe).toBe(true)
    expect(status.claudeCode.browserPinned).toBe(true)
    expect(status.socketAudit.inspected).toBe(true)
    expect(status.socketAudit.directExternalIpv6).toBe(0)
    const launched = validateClaudeDesktopLaunchResult({
      status: 'relaunched',
      proxyServer: 'socks5://127.0.0.1:17890',
      httpPort: 17891,
      socksPort: 17890,
      arguments: ['--proxy-server=socks5://127.0.0.1:17890'],
      warnings: []
    })
    expect(launched.status).toBe('relaunched')
    expect(() => validateClaudeDesktopStatus({ desktopState: 'bogus' })).toThrow()
    expect(() =>
      validateClaudeDesktopLaunchResult({ status: 'launched', proxyServer: 'x', httpPort: 80 })
    ).toThrow()
  })
})
