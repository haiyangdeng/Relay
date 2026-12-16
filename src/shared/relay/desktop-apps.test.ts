import { describe, expect, it } from 'vitest'
import {
  validateAntigravityLaunchResult,
  validateDesktopAppsStatus,
  validateIconDataUrl
} from './desktop-apps'

describe('desktop-apps validators', () => {
  it('validates clean PNG data URLs and rejects invalid icon strings', () => {
    expect(validateIconDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(
      'data:image/png;base64,iVBORw0KGgo='
    )
    expect(validateIconDataUrl('data:image/svg+xml;utf8,<svg/>')).toBeNull()
    expect(validateIconDataUrl('https://example.com/icon.png')).toBeNull()
    expect(validateIconDataUrl(null)).toBeNull()
  })

  it('validates combined Claude and Antigravity status payloads', () => {
    const parsed = validateDesktopAppsStatus({
      claude: {
        installed: true,
        appName: 'Claude',
        iconDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        desktopState: 'protected',
        runningProxyServer: 'socks5://127.0.0.1:17890',
        expectedProxyServer: 'socks5://127.0.0.1:17890',
        matchesExpectedProxy: true,
        warnings: []
      },
      antigravity: {
        installed: true,
        appName: 'Antigravity',
        iconDataUrl: null,
        appState: 'closed',
        runningProxyServer: null,
        expectedProxyServer: 'http://127.0.0.1:7890',
        matchesExpectedProxy: false,
        arguments: [
          '--proxy-server=http://127.0.0.1:7890',
          '--proxy-bypass-list=localhost;127.0.0.1;[::1]'
        ],
        warnings: []
      }
    })
    expect(parsed.claude.appName).toBe('Claude')
    expect(parsed.antigravity.appName).toBe('Antigravity')
    expect(parsed.claude.iconDataUrl).toContain('data:image/png;base64,')
    expect(parsed.antigravity.iconDataUrl).toBeNull()
  })

  it('validates Antigravity launch results and rejects bad ports', () => {
    const ok = validateAntigravityLaunchResult({
      status: 'launched',
      proxyServer: 'http://127.0.0.1:7890',
      httpPort: 7890,
      arguments: ['--proxy-server=http://127.0.0.1:7890'],
      warnings: []
    })
    expect(ok.status).toBe('launched')
    expect(ok.httpPort).toBe(7890)
    expect(() =>
      validateAntigravityLaunchResult({
        status: 'launched',
        proxyServer: 'http://127.0.0.1:80',
        httpPort: 80,
        arguments: [],
        warnings: []
      })
    ).toThrow()
  })
})
