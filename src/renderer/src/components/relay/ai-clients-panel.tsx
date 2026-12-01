import { useRef, useState } from 'react'
import type {
  AiClientAssociation,
  ClaudeDesktopLaunchResult,
  ClaudeDesktopProtectionStatus
} from '../../../../shared/relay/ai-clients'
import type { LocalProxyState } from '../../../../shared/relay/local-proxy'

const DESKTOP_STATE_LABELS: Record<ClaudeDesktopProtectionStatus['desktopState'], string> = {
  notInstalled: '未安装（/Applications/Claude.app 不存在）',
  closed: '未运行（可通过下方按钮以防直连模式启动）',
  protected: '已锁定专用代理运行中（断网不直连）',
  unprotected: '⚠️ 正以未锁定代理方式运行（代理断网/关闭时会直连，请先 ⌘Q 退出）',
  unconfirmed: '进程启动参数未确认（请先 ⌘Q 退出 Claude）'
}

export function RelayAiClientsPanel({
  state,
  claudeCodePort,
  busy,
  onBusy,
  onAssociate
}: {
  state?: LocalProxyState
  claudeCodePort: number
  busy: boolean
  onBusy(value: boolean): void
  onAssociate(port: number, route: string): void
}): React.JSX.Element {
  const [report, setReport] = useState<AiClientAssociation>(),
    [claudeStatus, setClaudeStatus] = useState<ClaudeDesktopProtectionStatus>(),
    [notice, setNotice] = useState(''),
    [claudeNotice, setClaudeNotice] = useState(''),
    operation = useRef(false)
  const current =
    report?.owned.running === true &&
    state?.phase === 'running' &&
    state.owned &&
    !state.pending &&
    !state.uncertain &&
    !!state.instanceId &&
    !!state.pid &&
    !!state.configurationRevision &&
    report.owned.instanceId === state.instanceId &&
    report.owned.pid === state.pid &&
    report.owned.configurationRevision === state.configurationRevision
  const dedicated = current ? report.owned.dedicated : undefined
  const httpPort = report?.owned.httpLive ? dedicated?.httpPort : undefined
  const socksPort = report?.owned.socksLive ? dedicated?.socksPort : undefined
  const inspect = async (): Promise<void> => {
    if (operation.current) return
    operation.current = true
    onBusy(true)
    setReport(undefined)
    setNotice('核对本次实例的监听端口…')
    try {
      const request =
        Number.isInteger(claudeCodePort) && claudeCodePort >= 1024 && claudeCodePort <= 65535
          ? { claudeCodePort }
          : undefined
      const [assoc, desktop] = await Promise.all([
        window.electron.ipcRenderer.invoke(
          'relayDedicatedInspect',
          request
        ) as Promise<AiClientAssociation>,
        window.electron.ipcRenderer
          .invoke('relayClaudeDesktopStatus')
          .then((value) => value as ClaudeDesktopProtectionStatus)
          .catch(() => undefined)
      ])
      setReport(assoc)
      if (desktop) setClaudeStatus(desktop)
      setNotice('监听与 Claude 防直连状态检查已完成。')
    } catch {
      setNotice('监听归属未确认，请刷新实例状态后重新检查。')
    } finally {
      operation.current = false
      onBusy(false)
    }
  }
  const inspectClaudeOnly = async (): Promise<void> => {
    if (operation.current) return
    operation.current = true
    onBusy(true)
    setClaudeNotice('正在核验 Claude 桌面端与 CLI 防直连状态…')
    try {
      const desktop = (await window.electron.ipcRenderer.invoke(
        'relayClaudeDesktopStatus'
      )) as ClaudeDesktopProtectionStatus
      setClaudeStatus(desktop)
      setClaudeNotice('Claude 防直连状态已更新。')
    } catch (error) {
      setClaudeNotice(error instanceof Error ? error.message : 'Claude 状态核验失败。')
    } finally {
      operation.current = false
      onBusy(false)
    }
  }
  const launchProtectedClaude = async (): Promise<void> => {
    if (operation.current) return
    operation.current = true
    onBusy(true)
    setClaudeNotice('正在核验固定节点专用代理并以防直连模式启动 Claude 桌面端…')
    try {
      const result = (await window.electron.ipcRenderer.invoke(
        'relayClaudeDesktopLaunch'
      )) as ClaudeDesktopLaunchResult
      setClaudeNotice(
        result.warnings.join(' ') ||
          (result.status === 'activated'
            ? `已切换到受保护的 Claude 窗口（${result.proxyServer}）。`
            : `已以防直连模式启动 Claude（${result.proxyServer}）。`)
      )
      const desktop = (await window.electron.ipcRenderer
        .invoke('relayClaudeDesktopStatus')
        .catch(() => undefined)) as ClaudeDesktopProtectionStatus | undefined
      if (desktop) setClaudeStatus(desktop)
    } catch (error) {
      setClaudeNotice(error instanceof Error ? error.message : '安全启动 Claude 桌面端失败。')
    } finally {
      operation.current = false
      onBusy(false)
    }
  }
  const copyAddress = async (address: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(address)
      setNotice('已复制代理地址。')
    } catch {
      setNotice('复制失败，请手动选择并复制显示的地址。')
    }
  }
  return (
    <section className="relay-panel">
      <h2>AI 客户端与指定节点代理</h2>
      <p>
        在「本地代理」开启 AI
        专用监听，选择一个具体节点并启动，再在此检查地址。经此地址发出的请求只走所选节点，节点不可用时请求失败。客户端需要使用显示的代理地址，未交给此入口的流量不受它限制。
      </p>
      <div className="relay-action">
        <button disabled={busy || !!state?.pending} onClick={() => void inspect()}>
          检查本次监听与客户端关联
        </button>
        <button disabled={busy || !!state?.pending} onClick={() => void launchProtectedClaude()}>
          安全启动 Claude 桌面端（断网不直连）
        </button>
        <button disabled={busy || !!state?.pending} onClick={() => void inspectClaudeOnly()}>
          核验 Claude 防直连状态
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {claudeNotice && <p role="status">{claudeNotice}</p>}
      {claudeStatus && (
        <div className="relay-output">
          <h3>Claude 防直连状态（无需 Apple 系统扩展）</h3>
          <p>
            Claude 桌面端：{DESKTOP_STATE_LABELS[claudeStatus.desktopState]}
            {claudeStatus.runningProxyServer
              ? `（当前锁定：${claudeStatus.runningProxyServer}）`
              : ''}
          </p>
          <p>
            Claude Code（~/.claude/settings.json）：
            {!claudeStatus.claudeCode.exists
              ? '未发现配置文件'
              : claudeStatus.claudeCode.pinnedToDedicated
                ? `已锁定固定节点专用端口（${claudeStatus.claudeCode.configuredProxy}）`
                : `未锁定专用端口（当前：${claudeStatus.claudeCode.configuredProxy ?? '未设置'}）`}
          </p>
          <p>
            防直连启动会强制锁定单一专用代理（不设 DIRECT 回退，通过代理端远端解析域名）、禁用 QUIC
            与非代理 WebRTC；代理断网或 Relay 退出时窗口保持断网，不会回退到本地直连。
          </p>
          {claudeStatus.warnings.length > 0 && (
            <ul>
              {claudeStatus.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {report && (
        <div>
          <p>
            Code当前草稿端口 {claudeCodePort}：
            {current &&
            report.claudeCode.requestedPort === claudeCodePort &&
            report.claudeCode.listenerLive
              ? '已确认属于本次实例'
              : '请重新核对关联'}
          </p>
          {dedicated && (httpPort || socksPort) && <p>指定节点：{dedicated.route}</p>}
          {(
            [
              ['HTTP', 'http', httpPort],
              ['SOCKS5', 'socks5', socksPort]
            ] as const
          ).map(([label, protocol, port]) => {
            const address = port ? `${protocol}://127.0.0.1:${port}` : undefined
            return (
              <p key={label}>
                专用 {label}：{address ? <code>{address}</code> : '未确认监听'}{' '}
                {address && (
                  <button disabled={busy} onClick={() => void copyAddress(address)}>
                    复制 {label} 地址
                  </button>
                )}
              </p>
            )
          })}
          <button
            disabled={busy || !httpPort}
            onClick={() => {
              if (httpPort && dedicated) onAssociate(httpPort, dedicated.route)
            }}
          >
            配置 Claude Code 使用此入口
          </button>
          <p>
            Codex配置：{report.codex.exists ? '文件存在' : '未发现文件'}
            。这里仅检查文件是否存在；不会自动修改设置或拦截桌面版、终端的直连请求。
          </p>
          <p>
            Relay 专用登录浏览器 HTTP {report.browserProxy.httpPort ?? '—'}：
            {current && report.browserProxy.ownedLive ? '已确认本次监听' : '未确认本次监听'}。
          </p>
          <p>
            登录回调与开发内网例外继续使用Code配置中的NO_PROXY。点击配置会备份并更新Claude
            Code的代理与登录浏览器；已打开的CLI会话需重新启动才能读取新设置。
          </p>
          <ul>
            {report.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
