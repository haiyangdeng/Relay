import { Button, Card, CardBody } from '@heroui/react'
import { mihomoUnfixedProxy } from '@renderer/utils/ipc'
import React, { useMemo, useState, useCallback } from 'react'
import { FaMapPin } from 'react-icons/fa6'
import { useTranslation } from 'react-i18next'
import { KeyedMutator } from 'swr'
import { showError } from '@renderer/utils/error-display'
import type { RelayProxyPageOwner } from '../../../../shared/relay/local-proxy'

export type ProxyDelay = number | null | { error: string } | { label: string; detail: string }

interface Props {
  mutateProxies: KeyedMutator<IMihomoMixedGroup[]>
  onProxyDelay: (
    proxy: IMihomoProxy | IMihomoGroup,
    group: IMihomoMixedGroup
  ) => Promise<IMihomoDelay | undefined>
  proxyDisplayMode: 'simple' | 'full'
  proxy: IMihomoProxy | IMihomoGroup
  group: IMihomoMixedGroup
  relayOwner?: RelayProxyPageOwner
  onSelect: (group: string, proxy: string) => void
  selected: boolean
  isGroupTesting?: boolean
  delayOverride?: ProxyDelay
  testDisabled?: boolean
}

function delayColor(delay: number): 'primary' | 'success' | 'warning' | 'danger' {
  if (delay === -1) return 'primary'
  if (delay === 0) return 'danger'
  if (delay < 500) return 'success'
  return 'warning'
}

const ProxyItemBase: React.FC<Props> = (props) => {
  const { t } = useTranslation()
  const {
    mutateProxies,
    proxyDisplayMode,
    group,
    proxy,
    selected,
    onSelect,
    relayOwner,
    onProxyDelay,
    isGroupTesting = false,
    delayOverride,
    testDisabled = false
  } = props

  const delay = useMemo(() => {
    if (delayOverride !== undefined)
      return delayOverride && typeof delayOverride === 'object' && 'label' in delayOverride
        ? -1
        : typeof delayOverride === 'object'
          ? 0
          : delayOverride
    if (proxy.history.length > 0) {
      return proxy.history[proxy.history.length - 1].delay
    }
    return -1
  }, [proxy.history, delayOverride])

  const [loading, setLoading] = useState(false)

  const isLoading = loading || isGroupTesting

  const delayText = useMemo(() => {
    if (isLoading) return t('proxies.delay.testing')
    if (delayOverride && typeof delayOverride === 'object')
      return 'label' in delayOverride ? delayOverride.label : '失败'
    if (delay === -1) return t('proxies.delay.test')
    if (delay === 0) return t('proxies.delay.timeout')
    return delay.toString()
  }, [delay, delayOverride, isLoading, t])

  const onDelay = useCallback((): void => {
    if (testDisabled || loading) return
    setLoading(true)
    void onProxyDelay(proxy, group)
      .catch(showError)
      .finally(() => {
        mutateProxies()
        setLoading(false)
      })
  }, [proxy, group, onProxyDelay, mutateProxies, testDisabled, loading])

  const unpin = async (): Promise<void> => {
    try {
      if (relayOwner) await mihomoUnfixedProxy(group.name, relayOwner)
      else await mihomoUnfixedProxy(group.name)
      await mutateProxies()
    } catch (error) {
      showError(error)
    }
  }

  const fixed = useMemo(() => group.fixed && group.fixed === proxy.name, [group.fixed, proxy.name])

  return (
    <Card
      as="div"
      onPress={() => onSelect(group.name, proxy.name)}
      isPressable
      fullWidth
      shadow="sm"
      data-relay-node={fixed ? 'fixed' : selected ? 'selected' : 'available'}
      className={`${
        fixed
          ? 'bg-secondary/30 border-r-2 border-r-secondary border-l-2 border-l-secondary'
          : selected
            ? 'bg-primary/30 border-r-2 border-r-primary border-l-2 border-l-primary'
            : 'bg-content2'
      }`}
      radius="sm"
    >
      <CardBody className="p-1">
        {proxyDisplayMode === 'full' ? (
          <div className="flex flex-col gap-1">
            <div className="flex justify-between items-center pl-1">
              <div className="text-ellipsis overflow-hidden whitespace-nowrap">
                <div className="flag-emoji inline" title={proxy.name}>
                  {proxy.name}
                </div>
              </div>
              {fixed && (
                <Button
                  isIconOnly
                  title={t('proxies.unpin')}
                  color="danger"
                  onPress={unpin}
                  variant="light"
                  className="h-5 p-0 text-sm"
                >
                  <FaMapPin className="text-md le" />
                </Button>
              )}
            </div>
            <div className="flex justify-between items-center pl-1">
              <div className="flex gap-1 items-center">
                <div className="text-foreground-400 text-xs bg-default-100 px-1 rounded-md">
                  {proxy.type}
                </div>
                {['tfo', 'udp', 'xudp', 'mptcp', 'smux'].map(
                  (protocol) =>
                    proxy[protocol as keyof IMihomoProxy] && (
                      <div
                        key={protocol}
                        className="text-foreground-400 text-xs bg-default-100 px-1 rounded-md"
                      >
                        {protocol}
                      </div>
                    )
                )}
              </div>
              <Button
                isIconOnly={!isLoading}
                title={
                  delayOverride && typeof delayOverride === 'object'
                    ? 'detail' in delayOverride
                      ? delayOverride.detail
                      : delayOverride.error
                    : proxy.type
                }
                isLoading={isLoading}
                isDisabled={testDisabled}
                color={delayColor(delay)}
                onPress={onDelay}
                variant="light"
                className="h-full text-sm ml-auto -mt-0.5 px-2 relative w-min whitespace-nowrap"
              >
                <div className="w-full h-full flex items-center justify-end">{delayText}</div>
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex justify-between items-center pl-1">
            <div className="text-ellipsis overflow-hidden whitespace-nowrap">
              <div className="flag-emoji inline" title={proxy.name}>
                {proxy.name}
              </div>
            </div>
            <div className="flex justify-end">
              {fixed && (
                <Button
                  isIconOnly
                  title={t('proxies.unpin')}
                  color="danger"
                  onPress={unpin}
                  variant="light"
                  className="h-5 p-0 text-sm"
                >
                  <FaMapPin className="text-md le" />
                </Button>
              )}
              <Button
                isIconOnly={!isLoading}
                title={
                  delayOverride && typeof delayOverride === 'object'
                    ? 'detail' in delayOverride
                      ? delayOverride.detail
                      : delayOverride.error
                    : proxy.type
                }
                isLoading={isLoading}
                isDisabled={testDisabled}
                color={delayColor(delay)}
                onPress={onDelay}
                variant="light"
                className="h-full text-sm px-2 relative w-min whitespace-nowrap"
              >
                <div className="w-full h-full flex items-center justify-end">{delayText}</div>
              </Button>
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  )
}

const ProxyItem = React.memo(ProxyItemBase, (prevProps, nextProps) => {
  // 必要时重新渲染
  return (
    prevProps.proxy.name === nextProps.proxy.name &&
    prevProps.proxy.history === nextProps.proxy.history &&
    prevProps.selected === nextProps.selected &&
    prevProps.proxyDisplayMode === nextProps.proxyDisplayMode &&
    prevProps.group.name === nextProps.group.name &&
    prevProps.group.fixed === nextProps.group.fixed &&
    prevProps.isGroupTesting === nextProps.isGroupTesting &&
    prevProps.delayOverride === nextProps.delayOverride &&
    prevProps.testDisabled === nextProps.testDisabled &&
    prevProps.onProxyDelay === nextProps.onProxyDelay &&
    prevProps.onSelect === nextProps.onSelect &&
    prevProps.mutateProxies === nextProps.mutateProxies &&
    prevProps.group.testUrl === nextProps.group.testUrl
  )
})

ProxyItem.displayName = 'ProxyItem'

export default ProxyItem
