import { mkdtemp, readFile, rm, stat } from 'fs/promises'
import http from 'http'
import net from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildSafeRedirectHtml,
  matchesHttpRedirectRule,
  normalizeHttpRedirectRule,
  shouldRewriteHttpNavigation,
  validateHttpRedirectConfig
} from '../../shared/relay/http-redirect-rewrite'
import { createHttpRedirectBridge } from './http-redirect-bridge'

const tempDirs: string[] = []
const closeTasks: (() => Promise<void>)[] = []

afterEach(async () => {
  while (closeTasks.length > 0) {
    const fn = closeTasks.pop()
    if (fn) await fn().catch(() => {})
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'relay-http-redirect-'))
  tempDirs.push(dir)
  return dir
}

function listenServer(server: http.Server | net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') reject(new Error('No address'))
      else resolve(addr.port)
    })
  })
}

function proxyRequest(
  proxyPort: number,
  options: { method?: string; targetUrl: string; headers?: http.OutgoingHttpHeaders }
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: proxyPort,
        method: options.method ?? 'GET',
        path: options.targetUrl,
        headers: options.headers ?? {}
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.from(c)))
        res.on('end', () =>
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          })
        )
      }
    )
    req.on('error', reject)
    req.end()
  })
}

describe('http-redirect-rewrite shared validation', () => {
  it('normalizes plain HTTP prefixes, strips query/hash/trailing slash, and rejects unsafe inputs', () => {
    expect(
      normalizeHttpRedirectRule(
        '  http://192.0.2.10:8080/portal/tool/simulate/?userId=123&redirectUrl=http://192.0.2.10/login#top  '
      )
    ).toBe('http://192.0.2.10:8080/portal/tool/simulate')
    expect(normalizeHttpRedirectRule('http://192.0.2.10:80/')).toBe('http://192.0.2.10/')
    expect(normalizeHttpRedirectRule('http://INTRANET.EXAMPLE:8400/admin/')).toBe(
      'http://intranet.example:8400/admin'
    )

    expect(() => normalizeHttpRedirectRule('https://192.0.2.10/login')).toThrow(/明文 http:\/\//)
    expect(() => normalizeHttpRedirectRule('http://user:pass@192.0.2.10/login')).toThrow(/凭据/)
    expect(() => normalizeHttpRedirectRule('http://*.example.com/login')).toThrow(/通配符/)
    expect(() => normalizeHttpRedirectRule('http://127.0.0.1:8080/login')).toThrow(/回环/)
    expect(() => normalizeHttpRedirectRule('http://localhost:8080/login')).toThrow(/回环/)
  })

  it('matches exact path boundary without prefix confusion', () => {
    const rules = ['http://192.0.2.10:8080/auth/simulate', 'http://192.0.2.20:8400/admin']
    expect(matchesHttpRedirectRule('http://192.0.2.10:8080/auth/simulate?token=1', rules)).toBe(
      true
    )
    expect(matchesHttpRedirectRule('http://192.0.2.10:8080/auth/simulate/step2', rules)).toBe(true)
    expect(matchesHttpRedirectRule('http://192.0.2.10:8080/auth/simulateEvil', rules)).toBe(false)
    expect(matchesHttpRedirectRule('http://192.0.2.10:8081/auth/simulate', rules)).toBe(false)
    expect(matchesHttpRedirectRule('https://192.0.2.10:8080/auth/simulate', rules)).toBe(false)
  })

  it('requires GET HTML navigation headers and rejects XHR/API/script requests', () => {
    const rules = ['http://192.0.2.10:8080/auth/simulate']
    const url = 'http://192.0.2.10:8080/auth/simulate?id=1'
    expect(
      shouldRewriteHttpNavigation(
        'GET',
        { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate' },
        url,
        rules
      )
    ).toBe(true)
    expect(
      shouldRewriteHttpNavigation(
        'POST',
        { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
        url,
        rules
      )
    ).toBe(false)
    expect(
      shouldRewriteHttpNavigation(
        'GET',
        { accept: 'application/json, text/plain, */*', 'sec-fetch-mode': 'cors' },
        url,
        rules
      )
    ).toBe(false)
    expect(
      shouldRewriteHttpNavigation(
        'GET',
        { accept: 'text/html', 'sec-fetch-mode': 'cors' },
        url,
        rules
      )
    ).toBe(false)
    expect(
      shouldRewriteHttpNavigation(
        'GET',
        { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'script' },
        url,
        rules
      )
    ).toBe(false)
  })

  it('escapes script breakout characters and rejects non-http(s) Location targets', () => {
    const html = buildSafeRedirectHtml(
      '/login?next=</script><script>alert(1)</script>&a=1',
      'http://192.0.2.10:8080/auth/simulate'
    )
    expect(html).not.toBeNull()
    expect(html).not.toContain('</script><script>')
    expect(html).toContain('%3C/script%3E')
    expect(html).toContain('\\u0026a=1')
    expect(html).toContain('window.location.replace(')

    expect(
      buildSafeRedirectHtml('javascript:alert(1)', 'http://192.0.2.10:8080/auth/simulate')
    ).toBeNull()
    expect(
      buildSafeRedirectHtml('data:text/html,evil', 'http://192.0.2.10:8080/auth/simulate')
    ).toBeNull()
  })

  it('deduplicates validated config rules cleanly', () => {
    const cfg = validateHttpRedirectConfig({
      enabled: true,
      rules: ['http://192.0.2.10:8080/a?x=1', 'http://192.0.2.10:8080/a/']
    })
    expect(cfg).toEqual({ enabled: true, rules: ['http://192.0.2.10:8080/a'] })
  })
})

describe('createHttpRedirectBridge', () => {
  it('rewrites whitelisted GET HTML 302 to 200 JS redirect preserving all Set-Cookie headers while passing through non-matching traffic and CONNECT tunnels', async () => {
    const stateRoot = await makeTempDir()

    // Mock upstream Mihomo proxy (handles both plain HTTP proxy requests and CONNECT)
    const upstream = http.createServer((req, res) => {
      const target = req.url ?? ''
      if (target.startsWith('http://192.0.2.10:8080/auth/simulate')) {
        res.writeHead(302, {
          Location: 'http://192.0.2.10/loginTest?token=abc&from=1',
          'Set-Cookie': ['SESSION=s1; Path=/; HttpOnly', 'THEME=dark; Path=/'],
          'Content-Encoding': 'gzip'
        })
        res.end('redirecting')
        return
      }
      if (target.startsWith('http://192.0.2.20:8400/xxl-job-admin')) {
        res.writeHead(302, {
          Location: '/xxl-job-admin/toLogin',
          'Set-Cookie': ['XXL=ok; Path=/']
        })
        res.end()
        return
      }
      if (target.startsWith('http://192.0.2.10:8080/other-redirect')) {
        res.writeHead(302, { Location: 'http://192.0.2.10/normal' })
        res.end('normal-302')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end(`ok:${req.method}:${target}`)
    })
    const upstreamSockets = new Set<net.Socket>()
    upstream.on('connection', (sock) => {
      upstreamSockets.add(sock)
      sock.once('close', () => upstreamSockets.delete(sock))
    })
    upstream.on('connect', (req, sock) => {
      upstreamSockets.add(sock as net.Socket)
      sock.once('close', () => upstreamSockets.delete(sock as net.Socket))
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      sock.on('data', (chunk) => {
        sock.write(`TUNNEL_ECHO:${req.url}:${chunk.toString('utf8')}`)
      })
    })
    const upstreamPort = await listenServer(upstream)
    closeTasks.push(
      () =>
        new Promise<void>((resolve) => {
          upstream.close(() => resolve())
          upstream.closeAllConnections()
          for (const sock of upstreamSockets) sock.destroy()
        })
    )

    const bridge = createHttpRedirectBridge({
      stateRoot,
      preferredPort: 0,
      getUpstreamPort: async () => upstreamPort,
      getReservedPorts: () => new Set([17890, 17891])
    })
    closeTasks.push(() => bridge.dispose())

    // Disabled by default -> no listening port
    const initial = await bridge.load()
    expect(initial.enabled).toBe(false)
    expect(initial.active).toBe(false)
    expect(bridge.activePort()).toBeNull()

    // Save enabled config with two plain-HTTP whitelist rules
    const saved = await bridge.save({
      enabled: true,
      rules: [
        'http://192.0.2.10:8080/auth/simulate?userId=999',
        'http://192.0.2.20:8400/xxl-job-admin'
      ]
    })
    expect(saved.active).toBe(true)
    expect(saved.listenPort).toBeGreaterThan(1024)
    expect(saved.rules).toEqual([
      'http://192.0.2.10:8080/auth/simulate',
      'http://192.0.2.20:8400/xxl-job-admin'
    ])
    const port = saved.listenPort!

    // Persisted file is private (0o600) and stripped query params
    const configFile = join(stateRoot, 'http-redirect-rewrite.json')
    expect((await stat(configFile)).mode & 0o777).toBe(0o600)
    expect(await readFile(configFile, 'utf8')).not.toContain('userId=999')

    // 1. Whitelisted GET HTML navigation -> rewritten to 200 with Set-Cookie preserved and Location removed
    const r1 = await proxyRequest(port, {
      targetUrl:
        'http://192.0.2.10:8080/auth/simulate?userId=1&redirectUrl=http://192.0.2.10/loginTest',
      headers: {
        Host: '192.0.2.10:8080',
        Accept: 'text/html,application/xhtml+xml',
        'Sec-Fetch-Mode': 'navigate'
      }
    })
    expect(r1.statusCode).toBe(200)
    expect(r1.headers.location).toBeUndefined()
    expect(r1.headers['content-encoding']).toBeUndefined()
    expect(r1.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(r1.headers['cache-control']).toBe('no-store')
    expect(r1.headers['set-cookie']).toEqual(['SESSION=s1; Path=/; HttpOnly', 'THEME=dark; Path=/'])
    expect(r1.body).toBe(
      '<!doctype html><meta charset="utf-8"><script>window.location.replace("http://192.0.2.10/loginTest?token=abc\\u0026from=1");</script>'
    )

    // 2. Relative Location resolved to absolute URL
    const r2 = await proxyRequest(port, {
      targetUrl: 'http://192.0.2.20:8400/xxl-job-admin',
      headers: { Host: '192.0.2.20:8400', Accept: 'text/html' }
    })
    expect(r2.statusCode).toBe(200)
    expect(r2.headers['set-cookie']).toEqual(['XXL=ok; Path=/'])
    expect(r2.body).toContain(
      'window.location.replace("http://192.0.2.20:8400/xxl-job-admin/toLogin")'
    )

    // 3. Same URL with XHR/API headers -> NOT rewritten (raw 302 preserved)
    const rApi = await proxyRequest(port, {
      targetUrl: 'http://192.0.2.10:8080/auth/simulate?userId=1',
      headers: {
        Host: '192.0.2.10:8080',
        Accept: 'application/json',
        'Sec-Fetch-Mode': 'cors'
      }
    })
    expect(rApi.statusCode).toBe(302)
    expect(rApi.headers.location).toBe('http://192.0.2.10/loginTest?token=abc&from=1')

    // 4. Same URL with POST -> NOT rewritten
    const rPost = await proxyRequest(port, {
      method: 'POST',
      targetUrl: 'http://192.0.2.10:8080/auth/simulate',
      headers: { Host: '192.0.2.10:8080', Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' }
    })
    expect(rPost.statusCode).toBe(302)

    // 5. Non-whitelisted URL -> raw 302 streamed untouched
    const rOther = await proxyRequest(port, {
      targetUrl: 'http://192.0.2.10:8080/other-redirect',
      headers: { Host: '192.0.2.10:8080', Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' }
    })
    expect(rOther.statusCode).toBe(302)
    expect(rOther.headers.location).toBe('http://192.0.2.10/normal')

    // 6. CONNECT tunnel (HTTPS) -> raw TCP passthrough untouched
    const tunnelReply = await new Promise<string>((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port })
      let buf = ''
      let established = false
      sock.on('connect', () => {
        sock.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n')
      })
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (!established && buf.includes('\r\n\r\n')) {
          established = true
          buf = ''
          sock.write('HELLO_TLS')
        } else if (established && buf.includes('HELLO_TLS')) {
          sock.destroy()
          resolve(buf)
        }
      })
      sock.on('error', reject)
    })
    expect(tunnelReply).toBe('TUNNEL_ECHO:example.com:443:HELLO_TLS')

    // Status reflects 2 rewrites
    expect((await bridge.status()).rewrittenCount).toBe(2)

    // Disabling stops listener immediately
    const disabled = await bridge.save({ enabled: false, rules: saved.rules })
    expect(disabled.active).toBe(false)
    expect(disabled.listenPort).toBeNull()
    expect(bridge.activePort()).toBeNull()
  })
})
