// Loopback-only plain-HTTP redirect-rewrite proxy bridge.
//
// Sits strictly on 127.0.0.1 when explicitly enabled by the user with one or
// more plain-HTTP whitelist URL prefixes. Forwards all CONNECT (HTTPS/WSS)
// tunnels raw TCP byte-for-byte and streams all non-matching HTTP traffic
// untouched through Relay's live Mihomo upstream proxy. Never decrypts TLS,
// never touches Claude dedicated ports, and persists rules strictly inside
// `<stateRoot>/http-redirect-rewrite.json` (mode 0o600).
import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import http from 'http'
import net from 'net'
import { join } from 'path'
import type { Duplex } from 'stream'
import { atomicWriteFile } from '../utils/safeFile'
import {
  buildSafeRedirectHtml,
  DEFAULT_HTTP_REDIRECT_BRIDGE_PORT,
  isRedirectStatusCode,
  shouldRewriteHttpNavigation,
  validateHttpRedirectConfig,
  type HttpRedirectRewriteConfig,
  type HttpRedirectRewriteStatus
} from '../../shared/relay/http-redirect-rewrite'

const CONFIG_FILENAME = 'http-redirect-rewrite.json'
const PREFERRED_PORT_SCAN_SPAN = 20
const REQUEST_TIMEOUT_MS = 30_000

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

function resolveProxyTargetUrl(req: http.IncomingMessage): string | null {
  const rawUrl = req.url ?? ''
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : ''
  if (!host || /[\r\n\s]/u.test(host)) return null
  const path = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`
  return `http://${host}${path}`
}

function isSelfLoop(targetUrl: string, listenPort: number | null): boolean {
  if (!listenPort) return false
  try {
    const parsed = new URL(targetUrl)
    const host = parsed.hostname.toLowerCase()
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    return (
      port === listenPort &&
      (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]')
    )
  } catch {
    return false
  }
}

function filterRequestHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (lower === 'proxy-connection') continue
    out[key] = value
  }
  return out
}

function filterConnectHeaders(headers: http.IncomingHttpHeaders): string[] {
  const lines: string[] = []
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'host') continue
    const values = Array.isArray(value) ? value : [value]
    for (const item of values) {
      if (/[\r\n]/u.test(key) || /[\r\n]/u.test(item)) continue
      lines.push(`${key}: ${item}`)
    }
  }
  return lines
}

function bindLoopbackServer(
  server: http.Server,
  preferredPort: number,
  reserved: ReadonlySet<number>
): Promise<number> {
  const candidates: number[] = []
  if (preferredPort >= 1024 && preferredPort <= 65535) {
    const end = Math.min(65535, preferredPort + PREFERRED_PORT_SCAN_SPAN)
    for (let p = preferredPort; p <= end; p++) {
      if (!reserved.has(p)) candidates.push(p)
    }
  }
  candidates.push(0)

  return new Promise((resolve, reject) => {
    let idx = 0
    const tryNext = (): void => {
      if (idx >= candidates.length) {
        reject(new Error('无法为 HTTP 302 改写代理分配本地回环端口。'))
        return
      }
      const port = candidates[idx++]
      const onError = (err: NodeJS.ErrnoException): void => {
        server.off('listening', onListening)
        if (port !== 0 && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
          tryNext()
        } else {
          reject(err)
        }
      }
      const onListening = (): void => {
        server.off('error', onError)
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('无法读取本地改写代理监听端口。'))
          return
        }
        resolve(address.port)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, '127.0.0.1')
    }
    tryNext()
  })
}

export interface HttpRedirectBridgeAdapters {
  stateRoot: string
  preferredPort?: number
  getUpstreamPort(): Promise<number | undefined>
  getReservedPorts?(): ReadonlySet<number>
}

export interface HttpRedirectBridge {
  load(): Promise<HttpRedirectRewriteStatus>
  save(raw: unknown): Promise<HttpRedirectRewriteStatus>
  status(): Promise<HttpRedirectRewriteStatus>
  activePort(): number | null
  dispose(): Promise<void>
}

export function createHttpRedirectBridge(adapters: HttpRedirectBridgeAdapters): HttpRedirectBridge {
  const configPath = join(adapters.stateRoot, CONFIG_FILENAME)
  const preferredPort = adapters.preferredPort ?? DEFAULT_HTTP_REDIRECT_BRIDGE_PORT
  const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 64 })

  let config: HttpRedirectRewriteConfig = { enabled: false, rules: [] }
  let server: http.Server | null = null
  let listenPort: number | null = null
  let rewrittenCount = 0
  let lastError: string | null = null
  let disposed = false
  let serializeChain: Promise<unknown> = Promise.resolve()
  const activeSockets = new Set<Duplex>()

  const trackSocket = (socket: Duplex): void => {
    activeSockets.add(socket)
    const cleanup = (): void => {
      activeSockets.delete(socket)
    }
    socket.once('close', cleanup)
    socket.once('error', cleanup)
  }

  const handleConnect = (req: http.IncomingMessage, clientSocket: Duplex, head: Buffer): void => {
    trackSocket(clientSocket)
    const authority = (req.url ?? '').trim()
    if (!authority || /[\r\n\s]/u.test(authority)) {
      clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    void adapters
      .getUpstreamPort()
      .then((upstreamPort) => {
        if (!upstreamPort || upstreamPort === listenPort) {
          clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
          return
        }
        const upstreamSocket = net.connect({ host: '127.0.0.1', port: upstreamPort })
        trackSocket(upstreamSocket)

        const teardown = (): void => {
          if (!clientSocket.destroyed) clientSocket.destroy()
          if (!upstreamSocket.destroyed) upstreamSocket.destroy()
        }
        clientSocket.once('close', teardown)
        upstreamSocket.once('close', teardown)
        clientSocket.on('error', teardown)
        upstreamSocket.on('error', () => {
          if (!clientSocket.destroyed) {
            clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
          }
          teardown()
        })

        upstreamSocket.once('connect', () => {
          const extra = filterConnectHeaders(req.headers)
          const requestLines = [
            `CONNECT ${authority} HTTP/1.1`,
            `Host: ${authority}`,
            'Proxy-Connection: keep-alive',
            ...extra,
            '',
            ''
          ]
          upstreamSocket.write(requestLines.join('\r\n'))
          if (head.length > 0) upstreamSocket.write(head)
          upstreamSocket.pipe(clientSocket)
          clientSocket.pipe(upstreamSocket)
        })
      })
      .catch(() => {
        if (!clientSocket.destroyed) {
          clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
        }
      })
  }

  const handleRequest = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const targetUrl = resolveProxyTargetUrl(req)
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Bad Request')
      return
    }
    if (isSelfLoop(targetUrl, listenPort)) {
      res.writeHead(508, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Loop Detected')
      return
    }

    const rulesSnapshot = config.enabled ? [...config.rules] : []
    const eligibleForRewrite = shouldRewriteHttpNavigation(
      req.method,
      req.headers,
      targetUrl,
      rulesSnapshot
    )

    void adapters
      .getUpstreamPort()
      .then((upstreamPort) => {
        if (!upstreamPort || upstreamPort === listenPort) {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('Upstream proxy unavailable')
          }
          return
        }

        const upstreamReq = http.request(
          {
            host: '127.0.0.1',
            port: upstreamPort,
            agent: upstreamAgent,
            method: req.method,
            path: targetUrl,
            headers: filterRequestHeaders(req.headers),
            timeout: REQUEST_TIMEOUT_MS
          },
          (upstreamRes) => {
            const rawLocation = upstreamRes.headers.location
            const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation
            if (
              eligibleForRewrite &&
              isRedirectStatusCode(upstreamRes.statusCode) &&
              typeof location === 'string' &&
              location.trim().length > 0
            ) {
              const html = buildSafeRedirectHtml(location, targetUrl)
              if (html !== null) {
                upstreamRes.resume()
                const headers: http.OutgoingHttpHeaders = {
                  'Content-Type': 'text/html; charset=utf-8',
                  'Cache-Control': 'no-store',
                  'Content-Length': Buffer.byteLength(html, 'utf8'),
                  'X-Relay-Redirect-Rewritten': '1'
                }
                const setCookies = upstreamRes.headers['set-cookie']
                if (setCookies && setCookies.length > 0) {
                  headers['Set-Cookie'] = setCookies
                }
                rewrittenCount += 1
                res.writeHead(200, headers)
                res.end(html)
                return
              }
            }
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
            upstreamRes.pipe(res)
          }
        )

        upstreamReq.on('timeout', () => {
          upstreamReq.destroy(new Error('Upstream proxy request timed out'))
        })
        upstreamReq.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('Bad Gateway')
          } else if (!res.writableEnded) {
            res.end()
          }
        })
        req.on('aborted', () => {
          upstreamReq.destroy()
        })
        req.pipe(upstreamReq)
      })
      .catch(() => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Bad Gateway')
        }
      })
  }

  const stopServer = async (): Promise<void> => {
    const current = server
    server = null
    listenPort = null
    upstreamAgent.destroy()
    if (!current) return
    await new Promise<void>((resolve) => {
      current.close(() => resolve())
      current.closeAllConnections?.()
      for (const sock of activeSockets) {
        if (!sock.destroyed) sock.destroy()
      }
      activeSockets.clear()
    })
  }

  const syncServer = async (): Promise<void> => {
    if (disposed || !config.enabled || config.rules.length === 0) {
      await stopServer()
      lastError = null
      return
    }
    if (server && listenPort !== null) {
      lastError = null
      return
    }
    const candidate = http.createServer()
    candidate.on('connection', (sock) => trackSocket(sock))
    candidate.on('connect', handleConnect)
    candidate.on('request', handleRequest)

    const reserved = new Set<number>(adapters.getReservedPorts?.() ?? [])
    const upstreamPort = await adapters.getUpstreamPort().catch(() => undefined)
    if (upstreamPort) reserved.add(upstreamPort)

    try {
      const boundPort = await bindLoopbackServer(candidate, preferredPort, reserved)
      if (disposed) {
        await new Promise<void>((resolve) => candidate.close(() => resolve()))
        return
      }
      server = candidate
      listenPort = boundPort
      lastError = null
    } catch (error) {
      await new Promise<void>((resolve) => candidate.close(() => resolve()))
      lastError = error instanceof Error ? error.message : '启动本地 HTTP 302 改写代理失败。'
    }
  }

  const currentStatus = async (): Promise<HttpRedirectRewriteStatus> => {
    const upstreamPort = (await adapters.getUpstreamPort().catch(() => undefined)) ?? null
    return {
      enabled: config.enabled,
      rules: [...config.rules],
      active: !!server && listenPort !== null,
      listenPort,
      upstreamPort,
      rewrittenCount,
      lastError
    }
  }

  const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = serializeChain.then(fn, fn)
    serializeChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  return {
    load(): Promise<HttpRedirectRewriteStatus> {
      return serialized(async () => {
        if (disposed) return currentStatus()
        if (!existsSync(configPath)) {
          config = { enabled: false, rules: [] }
          await syncServer()
          return currentStatus()
        }
        try {
          const raw = JSON.parse(await readFile(configPath, 'utf8'))
          config = validateHttpRedirectConfig(raw)
        } catch {
          config = { enabled: false, rules: [] }
        }
        await syncServer()
        return currentStatus()
      })
    },
    save(raw: unknown): Promise<HttpRedirectRewriteStatus> {
      return serialized(async () => {
        if (disposed) throw new Error('Relay 正在退出，未保存 HTTP 302 改写规则。')
        const validated = validateHttpRedirectConfig(raw)
        await atomicWriteFile(configPath, JSON.stringify(validated, null, 2) + '\n', {
          mode: 0o600
        })
        config = validated
        await syncServer()
        return currentStatus()
      })
    },
    status(): Promise<HttpRedirectRewriteStatus> {
      return serialized(async () => {
        if (!disposed && config.enabled && config.rules.length > 0 && !server) {
          await syncServer()
        }
        return currentStatus()
      })
    },
    activePort(): number | null {
      return server && listenPort !== null && config.enabled && config.rules.length > 0
        ? listenPort
        : null
    },
    dispose(): Promise<void> {
      return serialized(async () => {
        disposed = true
        await stopServer()
      })
    }
  }
}
