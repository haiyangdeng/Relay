import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DEFAULT_HTTP_REDIRECT_BRIDGE_PORT,
  MAX_HTTP_REDIRECT_RULES,
  normalizeHttpRedirectRule,
  type HttpRedirectRewriteStatus
} from '../../../../shared/relay/http-redirect-rewrite'

function cleanIpcError(error: unknown, channel: string, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  const prefix = new RegExp(`^Error invoking remote method '${channel}': (?:Error: )?`)
  return error.message.replace(prefix, '').trim() || fallback
}

export function RelayHttpRedirectPanel({
  active,
  ready,
  busy,
  onUpdated
}: {
  active: boolean
  ready: boolean
  busy: boolean
  onUpdated?: () => void
}): React.JSX.Element {
  const [status, setStatus] = useState<HttpRedirectRewriteStatus | null>(null)
  const [draftEnabled, setDraftEnabled] = useState(false)
  const [draftRules, setDraftRules] = useState<string[]>([])
  const [inputText, setInputText] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const mounted = useRef(true)

  const syncFromStatus = useCallback((next: HttpRedirectRewriteStatus) => {
    setStatus(next)
    setDraftEnabled(next.enabled)
    setDraftRules(next.rules)
  }, [])

  const load = useCallback(async () => {
    if (!ready) return
    setLoading(true)
    try {
      const next = (await window.electron.ipcRenderer.invoke(
        'relayHttpRedirectState'
      )) as HttpRedirectRewriteStatus
      if (!mounted.current) return
      syncFromStatus(next)
      setError('')
    } catch (err) {
      if (!mounted.current) return
      setError(cleanIpcError(err, 'relayHttpRedirectState', '读取 HTTP 302 改写状态失败。'))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [ready, syncFromStatus])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (active && ready) void load()
  }, [active, ready, load])

  const persist = async (enabled: boolean, rules: string[], successMessage: string) => {
    setSaving(true)
    setNotice('')
    setError('')
    try {
      const next = (await window.electron.ipcRenderer.invoke('relayHttpRedirectSave', {
        enabled,
        rules
      })) as HttpRedirectRewriteStatus
      if (!mounted.current) return
      syncFromStatus(next)
      setNotice(
        next.lastError
          ? `规则已保存，但本地改写端口未就绪：${next.lastError}`
          : next.active && next.listenPort
            ? `${successMessage}（监听 127.0.0.1:${next.listenPort}，Antigravity「代理启动」将自动使用该端口）`
            : successMessage
      )
      onUpdated?.()
    } catch (err) {
      if (!mounted.current) return
      setError(cleanIpcError(err, 'relayHttpRedirectSave', '保存 HTTP 302 改写配置失败。'))
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  const addRulesFromInput = () => {
    setError('')
    setNotice('')
    const lines = inputText
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
    if (lines.length === 0) {
      setError('请输入至少一条明文 http:// 白名单地址。')
      return
    }
    const next = [...draftRules]
    const seen = new Set(next)
    let added = 0
    for (const line of lines) {
      try {
        const normalized = normalizeHttpRedirectRule(line)
        if (!seen.has(normalized)) {
          if (next.length >= MAX_HTTP_REDIRECT_RULES) {
            setError(`白名单最多保留 ${MAX_HTTP_REDIRECT_RULES} 条规则。`)
            return
          }
          seen.add(normalized)
          next.push(normalized)
          added += 1
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '白名单地址格式无效。')
        return
      }
    }
    setDraftRules(next)
    setInputText('')
    if (added > 0) {
      setNotice(
        `已加入 ${added} 条明文 HTTP 白名单前缀（已自动去除查询参数），请点击「保存并生效」。`
      )
    } else {
      setNotice('输入地址已在白名单中。')
    }
  }

  const removeRule = (target: string) => {
    setDraftRules((prev) => prev.filter((item) => item !== target))
    setError('')
    setNotice('已移除该规则，请点击「保存并生效」。')
  }

  const dirty =
    status !== null &&
    (draftEnabled !== status.enabled ||
      draftRules.length !== status.rules.length ||
      draftRules.some((r, idx) => r !== status.rules[idx]))

  const locked = !ready || busy || saving || loading
  const stateLabel =
    status?.active && status.listenPort
      ? `运行中 · 127.0.0.1:${status.listenPort}${status.rewrittenCount > 0 ? ` · 已改写 ${status.rewrittenCount} 次` : ''}`
      : draftEnabled && draftRules.length === 0
        ? '已开启但白名单为空（未监听）'
        : '未启用'

  return (
    <section
      className="relay-panel relay-http-redirect"
      aria-label="内网 HTTP 302 跳转改写（Antigravity 内置浏览器）"
    >
      <div className="relay-heading">
        <h2>内网 HTTP 登录 302 跳转改写</h2>
        <span className="relay-check-state">{stateLabel}</span>
      </div>
      <p>
        仅对下方明文 <code>http://</code> 白名单的浏览器页面导航（<code>GET</code> 且{' '}
        <code>Accept: text/html</code>）将 <code>301/302/303/307/308</code> 改写为 <code>200</code>{' '}
        页面跳转，同时完整保留 <code>Set-Cookie</code>。所有 HTTPS（
        <code>CONNECT</code>）与非命中请求全透传，无需安装证书，不影响 Claude 专用代理。
      </p>
      <p>
        开启并保存后，本地回环代理（默认 <code>127.0.0.1:{DEFAULT_HTTP_REDIRECT_BRIDGE_PORT}</code>
        ）会自动对接上方 <strong>Antigravity「代理启动」</strong>；白名单仅保存在本机私有目录。
      </p>

      <div className="relay-http-redirect-controls">
        <label className="relay-http-redirect-toggle">
          <input
            type="checkbox"
            checked={draftEnabled}
            disabled={locked}
            onChange={(e) => {
              setDraftEnabled(e.target.checked)
              setError('')
              setNotice('')
            }}
          />
          <span>启用明文 HTTP 302 跳转改写（自动用于 Antigravity 代理启动）</span>
        </label>
        <div className="relay-http-redirect-actions">
          <button
            type="button"
            className="is-primary"
            disabled={locked || (!dirty && status !== null)}
            onClick={() =>
              void persist(
                draftEnabled,
                draftRules,
                draftEnabled && draftRules.length > 0
                  ? '已保存并启用 HTTP 302 改写规则'
                  : '已保存 HTTP 302 改写设置'
              )
            }
          >
            {saving ? '保存中…' : '保存并生效'}
          </button>
        </div>
      </div>

      <div className="relay-http-redirect-adder">
        <textarea
          rows={2}
          value={inputText}
          disabled={locked}
          placeholder="每行输入一条明文 http:// 地址，例如 http://192.0.2.10:8080/auth/login（粘贴带 ?参数的完整地址时会自动保留纯路径前缀）"
          aria-label="新增明文 HTTP 白名单地址"
          onChange={(e) => setInputText(e.target.value)}
        />
        <button type="button" disabled={locked || !inputText.trim()} onClick={addRulesFromInput}>
          添加到白名单
        </button>
      </div>

      {draftRules.length === 0 ? (
        <small>当前未配置任何明文 HTTP 白名单地址（默认关闭，不启动额外端口）。</small>
      ) : (
        <ul className="relay-http-redirect-list">
          {draftRules.map((rule) => (
            <li key={rule}>
              <code>{rule}</code>
              <button
                type="button"
                disabled={locked}
                aria-label={`移除 ${rule}`}
                onClick={() => removeRule(rule)}
              >
                移除
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p className="relay-http-redirect-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="relay-desktop-apps-notice" role="status">
          {notice}
        </p>
      )}
    </section>
  )
}
