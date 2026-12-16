import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { RelayProfileGroups } from '../../../../shared/relay/profiles'
import { RelayCachedProxyGroup } from './cached-proxy-group'
import { cachedProxyGroups } from './proxy-library-model'

vi.mock('@heroui/react', () => ({ Button: () => null }))
vi.mock('@renderer/components/base/collapse-input', () => ({ default: () => null }))

const fixture = vi.hoisted(() => ({
  localSearch: '',
  measurements: new Map(
    ['HK', 'JP', 'HK provider', 'US provider'].map((name) => [name, { name, milliseconds: 10 }])
  )
}))
vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>()
  return {
    ...actual,
    useState<T>(initial?: T | (() => T)) {
      if (initial instanceof Map) return actual.useState(fixture.measurements)
      if (initial === '' && fixture.localSearch) {
        const search = fixture.localSearch
        fixture.localSearch = ''
        return actual.useState(search)
      }
      return actual.useState(initial)
    }
  }
})

const snapshot: RelayProfileGroups = {
  profile: {
    id: 'a',
    name: 'A',
    sha256: 'a'.repeat(64),
    createdAt: '',
    summary: { proxies: 2, groups: 1, rules: 0, proxyProviders: 1, ruleProviders: 0 }
  },
  groups: [{ name: 'Proxy', type: 'select', proxies: ['HK', 'JP'], use: ['provider'] }],
  targets: ['HK', 'JP'],
  providers: ['provider']
}

function render(search: string, localSearch = ''): string {
  fixture.localSearch = localSearch
  return renderToStaticMarkup(
    createElement(RelayCachedProxyGroup, {
      group: cachedProxyGroups(snapshot, { search })[0],
      profile: snapshot.profile,
      locked: false,
      canSelect: () => true,
      onSelect: vi.fn(),
      beginProbe: vi.fn(),
      endProbe: vi.fn()
    })
  )
}

describe('cached group search after a delay test', () => {
  it('keeps filtered declarations out of the additional measurements', () => {
    const html = render(' hK ')
    expect(html).toContain('title="HK"')
    expect(html).not.toContain('JP')
    expect(html).toContain('HK provider')
    expect(html).not.toContain('US provider')
  })

  it('intersects group and global searches, including measured provider members', () => {
    const html = render('HK', ' PROVIDER ')
    expect(html).not.toContain('title="HK"')
    expect(html).toContain('HK provider')
    expect(html).not.toContain('US provider')
    expect(html).not.toContain('没有匹配的节点')
    expect(render('Proxy', 'missing')).not.toContain('组内其他直属成员')
  })

  it.each(['', ' pROxy '])('preserves full group results for "%s"', (query) => {
    const html = render(query)
    expect(html).toContain('title="JP"')
    expect(html).toContain('US provider')
    expect(html.match(/10 ms/g)).toHaveLength(4)
  })
})
