import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RelayHttpRedirectPanel } from './http-redirect-panel'

describe('RelayHttpRedirectPanel', () => {
  it('renders plain-HTTP whitelist controls and safe default state without hardcoded private IPs', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayHttpRedirectPanel, {
        active: true,
        ready: true,
        busy: false
      })
    )
    expect(markup).toContain('内网 HTTP 登录 302 跳转改写')
    expect(markup).toContain('未启用')
    expect(markup).toContain('Set-Cookie')
    expect(markup).toContain('127.0.0.1:17899')
    expect(markup).toContain('添加到白名单')
    expect(markup).toContain('保存并生效')
    expect(markup).not.toContain('192.168.')
  })
})
