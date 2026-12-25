import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { APP_UPDATE_IPC_CHANNELS } from '../shared/relay/app-updates'
import { RELAY_MAINTENANCE_CHANNELS } from '../shared/relay/maintenance'
import { RELAY_UI_PREFERENCES_CHANNELS } from '../shared/relay/ui-preferences'
import { RELAY_LOCAL_PROXY_PLAN_CHANNELS } from '../shared/relay/local-proxy-plan'
import { RELAY_OWNED_RESET_CHANNELS } from '../shared/relay/owned-reset'
import { relayFloatingArgument } from '../shared/relay/floating-traffic'
import { RELAY_SIMPLE_CHANNELS } from '../shared/relay/simple'
import { RELAY_SIMPLE_SOURCE_CHANNELS } from '../shared/relay/simple-sources'
import { RELAY_SIMPLE_CONFIGURATION_CHANNELS } from '../shared/relay/simple-configuration'
import { RELAY_SIMPLE_PUBLICATION_CHANNELS } from '../shared/relay/simple-publication'
import { RELAY_HTTP_REDIRECT_CHANNELS } from '../shared/relay/http-redirect-rewrite'
import {
  RELAY_CLAUDE_AUTO_RECOVER_CHANNELS,
  RELAY_CLAUDE_AUTO_RECOVER_EVENT_CHANNEL
} from '../shared/relay/ai-clients'
import {
  RELAY_OS_UPGRADE_CHANNELS,
  RELAY_OS_UPGRADE_EVENT_CHANNEL
} from '../shared/relay/os-upgrade-check'
import { createReadonlyFloatingBridge } from './relay-floating'

// 允许的 invoke channels 白名单
const validInvokeChannels = [
  ...APP_UPDATE_IPC_CHANNELS,
  ...RELAY_UI_PREFERENCES_CHANNELS,
  ...RELAY_LOCAL_PROXY_PLAN_CHANNELS,
  'relayOpenUpstreamReference',
  ...RELAY_MAINTENANCE_CHANNELS,
  ...RELAY_OWNED_RESET_CHANNELS,
  ...RELAY_SIMPLE_CHANNELS,
  ...RELAY_SIMPLE_SOURCE_CHANNELS,
  ...RELAY_SIMPLE_CONFIGURATION_CHANNELS,
  ...RELAY_SIMPLE_PUBLICATION_CHANNELS,
  'relayStatus',
  'relayWorkspaceVisible',
  'relayGuardReadiness',
  'relayGuardManagementState',
  'relayGuardManagementAction',
  'relayGuardScopedCLIState',
  'relayGuardScopedCLILaunch',
  'relayGuardScopedCLIStop',
  'relayGuardScopedStorage',
  'relayCoreState',
  'relayCorePrepare',
  'relayCoreAction',
  'relayProfilePrepare',
  'relayProfileNewPrepare',
  'relayProfileExport',
  'relayProfileNodesRead',
  'relayProfileNodesPrepare',
  'relayProfileGroupsRead',
  'relayProfileGroupSelect',
  'relayProfileGroupsPrepare',
  'relayProfileRulesRead',
  'relayProfileRulesPrepare',
  'relayProfileRuleProvidersRead',
  'relayProfileRuleProvidersPrepare',
  'relayProfileRuleSnapshotPrepare',
  'relayProfileSave',
  'relayProfileList',
  'relayLibraryList',
  'relayLibraryChange',
  'relaySubscriptionPrepare',
  'relaySubscriptionDownload',
  'relaySubscriptionSave',
  'relaySubscriptionCancel',
  'relaySubscriptionState',
  'relayResourceList',
  'relayResourcePreview',
  'relayResourcePrepare',
  'relayResourceAcquire',
  'relayResourceCheck',
  'relayResourceCancel',
  'relayResourceState',
  'relayGeoScheduleState',
  'relayGeoScheduleArm',
  'relayGeoScheduleDisarm',
  'relayGeoOriginList',
  'relayGeoOriginRead',
  'relayGeoOriginSave',
  'relayGeoOriginFetch',
  'relayGeoOriginState',
  'relayGeoOriginCancel',

  'relaySourceScheduleState',
  'relaySourceScheduleArm',
  'relaySourceScheduleDisarm',
  'relaySourceList',
  'relaySourceRegisterPrepare',
  'relaySourceUpdatePrepare',
  'relaySourceRestorePrepare',
  'relaySourceExecute',
  'relaySourceCancel',
  'relaySourceState',
  'relayProvidersInspect',
  'relayProviderPrepare',
  'relayProviderAcquire',
  'relayProviderBatchPrepare',
  'relayProviderBatchAcquire',
  'relayProviderSnapshotPrepare',
  'relayProviderSnapshotSave',
  'relayProviderCancel',
  'relayProviderState',
  'relayProfileRuntimePrepare',
  'relayProfileRuntimeCheck',
  'relayCompleteConfigurationPrepare',
  'relayCompleteConfigurationCheck',
  'relayCompleteConfigurationCancel',
  'relayTunStatus',
  'relayTunConfigurationPrepare',
  'relayTunPrepare',
  'relayTunStart',
  'relayTunProfileSwitch',
  'relayTunCancel',
  'relayTunStop',
  'relayTunRecoverOrdinary',
  'relayTunInspect',
  'relayTunRulesRead',
  'relayTunRuleChange',
  'relayTunResourcesRead',
  'relayTunResourceReplace',
  'relayTunRuleProvidersRead',
  'relayTunRuleProviderReplace',
  'relayOverrideLibraryList',
  'relayOverrideLibraryRead',
  'relayOverrideLibraryCreate',
  'relayOverrideLibrarySaveMetadata',
  'relayOverrideLibrarySaveBody',
  'relayOverrideLibraryRemove',
  'relayOverrideLibraryFetchPrepare',
  'relayOverrideLibraryFetchExecute',
  'relayOverrideLibraryFetchCancel',
  'relayOverrideLibraryBindingsRead',
  'relayOverrideLibraryBind',
  'relayOverrideLibraryRefresh',
  'relayOverrideLibraryOrder',
  'relayConfigEditRead',
  'relayConfigEditSave',
  'relayConfigEditClear',
  'relayConfigEditPreview',
  'relayConfigEditPrepare',
  'relayUpdateState',
  'relayUpdatePrepare',
  'relayUpdateExecute',
  'relayUpdateCancel',
  'relayUpdateRemove',
  'relayUpdateImportVariant',
  'relayUpdateApplySubStore',
  'relayPluginScheduleState',
  'relayPluginScheduleArm',
  'relayPluginScheduleDisarm',
  'relayPluginState',
  'relayPluginPreview',
  'relayPluginPreviewFile',
  'relayPluginPreviewOpened',
  'relayPluginOpenedPending',
  'relayPluginInstall',
  'relayPluginLogin',
  'relayPluginUpdate',
  'relayPluginRediscover',
  'relayPluginSaveProfile',
  'relayPluginRemove',
  'relayPluginCancel',
  'relaySubStoreRecover',
  'relaySubStoreState',
  'relaySubStoreAcquire',
  'relaySubStoreAdvancedAcquire',
  'relaySubStoreAdvancedStart',
  'relaySubStoreStart',
  'relaySubStoreStop',
  'relaySubStoreOpen',
  'relaySubStoreList',
  'relaySubStoreConvert',
  'relaySubStoreSave',
  'relaySubStoreCancel',
  'relayBackupRemotePrepare',
  'relayBackupRemoteExecute',
  'relayBackupRemoteCancel',
  'relayRuntimeGistPrepare',
  'relayRuntimeGistExecute',
  'relayRuntimeGistCancel',
  'relayRuntimeGistDiscoveryPrepare',
  'relayRuntimeGistDiscoveryExecute',
  'relayRuntimeGistDiscoveryCancel',
  'relayRuntimeGistSyncState',
  'relayRuntimeGistSyncArm',
  'relayRuntimeGistSyncStop',
  'relayBackupAccountList',
  'relayBackupAccountSave',
  'relayBackupAccountDisable',
  'relayBackupAccountPrepareRemote',
  'relayBackupAccountPrepareRuntime',
  'relayBackupScheduleState',
  'relayBackupScheduleArm',
  'relayBackupScheduleStop',
  'relayBackupDirectoryPrepare',
  'relayBackupDirectoryExecute',
  'relayBackupDirectoryCancel',
  'relayBackupExport',
  'relayBackupKeyExport',
  'relayBackupImportPrepare',
  'relayBackupLegacyPrepare',
  'relayBackupLegacyRelayInspect',
  'relayBackupLegacyRelayPrepare',
  'relayBackupRestore',
  'relayBackupCancel',
  'relayBackupRecoveryList',
  'relayBackupRecoveryPrepare',
  'relayBackupRecoveryCommit',
  'relayBackupRecoveryCancel',
  'relayShellThemesAcquire',
  'relayShellThemesDraft',
  'relayShellThemesCancel',
  'relayTrafficHistoryState',
  'relayTrafficHistoryReadTun',
  'relayTrafficHistoryRecord',
  'relayTrafficHistoryStop',
  'relayTrafficHistoryRetry',
  'relayTrafficHistoryImportAuthorize',
  'relayShellCSSImport',
  'relayShellThemeFilesImport',
  'relayShellTrayIconImport',
  'relayShellState',
  'relayShellInitialize',
  'relayShellSave',
  'relayShellAction',
  'relayVariantState',
  'relayVariantPrepare',
  'relayVariantExecute',
  'relayVariantSelect',
  'relayVariantRestore',
  'relayVariantRemove',
  'relayProviderResourceList',
  'relayCoreLifecycleState',
  'relayCoreLifecycleCheck',
  'relayCoreRecordPrepare',
  'relayCoreRecordArchive',
  'relaySystemProxyDraftRead',
  'relaySystemProxyDraftSave',
  'relaySystemProxyInspect',
  'relayEnsureSystemProxyListener',
  'relaySystemProxyPrepare',
  'relaySystemProxyRestorePrepare',
  'relaySystemProxyExecute',
  'relaySystemProxyState',
  'relaySystemProxyCancel',
  'relayCoreOwnerState',
  'relayCoreOwnerAction',
  'relayLocalProxyState',
  'relayProxyPageOwner',
  'relayLocalProxyPrepare',
  'relayLocalProxyAction',
  'relaySmartTools',
  'relayLocalProxyReloadPrepare',
  'relayLocalProxyReload',
  'relayDedicatedInspect',
  'relayClaudeDesktopStatus',
  'relayClaudeDesktopLaunch',
  'relayClaudeDesktopRelaunch',
  'relayClaudeProtectionState',
  ...RELAY_CLAUDE_AUTO_RECOVER_CHANNELS,
  'relayClaudeExitIpCheck',
  'relayDesktopAppsStatus',
  'relayAntigravityLaunch',
  ...RELAY_HTTP_REDIRECT_CHANNELS,
  ...RELAY_OS_UPGRADE_CHANNELS,
  'relayIsolatedProbeTargets',
  'relayIsolatedProbePrepare',
  'relayIsolatedProbeRun',
  'relayIsolatedProbeCancel',
  'relayIsolatedProbeCleanup',
  'relayIsolatedProbeState',
  'relayConnections',
  'relayConnectionAppInfo',
  'relayLogs',
  'relayLogSnapshot',
  'relayRuntimeInfo',
  'relayPreview',
  'relayGenerate',
  'relayArtifactAction',
  'relayDiagnose',
  'relayReadPreferences',
  'relaySavePreferences',
  'relayRecoveryStatus',
  'relayRecoveryPreflight',
  'relayRecoveryRestore',
  'relayCodePrepare',
  'relayCodeApply',
  'relayBrowserOpen',
  'relayBackupDirectoryOpen',
  'relayDesktopReadiness',
  'relayDesktopState',
  'relayDesktopAction',
  'relayEdgeInspect',
  'relayEdgeProfileOpen',
  'relayEdgeEntryOpen',
  // Mihomo API
  'mihomoVersion',
  'mihomoCloseConnection',
  'mihomoCloseAllConnections',
  'mihomoRules',
  'mihomoRulesDisable',
  'mihomoProxies',
  'mihomoGroups',
  'mihomoProxyProviders',
  'mihomoUpdateProxyProviders',
  'mihomoRuleProviders',
  'mihomoUpdateRuleProviders',
  'mihomoChangeProxy',
  'mihomoUnfixedProxy',
  'mihomoUpgradeGeo',
  'mihomoUpgrade',
  'mihomoUpgradeUI',
  'mihomoProxyDelay',
  'mihomoGroupDelay',
  'patchMihomoConfig',
  'mihomoSmartGroupWeights',
  'mihomoSmartFlushCache',
  'queryTrafficUsageOverview',
  'queryTrafficUsageBreakdown',
  'importTrafficUsage',
  'clearTrafficUsage',
  // AutoRun
  'relayLoginItemState',
  'checkAutoRun',
  'enableAutoRun',
  'disableAutoRun',
  // Config
  'getAppConfig',
  'patchAppConfig',
  'getControledMihomoConfig',
  'patchControledMihomoConfig',
  'setControlDns',
  'takeDnsOverrideAutoDisabledNotice',
  'resetAppConfig',
  // Profile
  'getProfileConfig',
  'setProfileConfig',
  'getCurrentProfileItem',
  'getProfileItem',
  'getProfileStr',
  'setProfileStr',
  'addProfileItem',
  'removeProfileItem',
  'updateProfileItem',
  'changeCurrentProfile',
  'addProfileUpdater',
  'removeProfileUpdater',
  // Override
  'getOverrideConfig',
  'setOverrideConfig',
  'getOverrideItem',
  'addOverrideItem',
  'removeOverrideItem',
  'updateOverrideItem',
  'getOverride',
  'setOverride',
  // File
  'getFileStr',
  'setFileStr',
  'convertMrsRuleset',
  'getRuntimeConfig',
  'getRuntimeConfigStr',
  'getSmartOverrideContent',
  'getRuleStr',
  'setRuleStr',
  'getSimpleConfig',
  'getSimpleNode',
  'createSimpleNodes',
  'saveSimpleNode',
  'removeSimpleNode',
  'getSimpleProxyGroup',
  'getSimpleRulesEditor',
  'saveSimpleRules',
  'saveSimpleRuleProvider',
  'createSimpleProxyGroup',
  'saveSimpleProxyGroup',
  'removeSimpleProxyGroup',
  'reorderSimpleProxyGroups',
  'saveSimpleDraft',
  'previewSimpleConfig',
  'publishSimpleConfig',
  'exportSimpleConfig',
  'importSimpleSubscription',
  'refreshSimpleSource',
  'removeSimpleSource',
  'setOperationMode',
  'getFilePath',
  'readTextFile',
  'readImageFileDataURL',
  'openFile',
  // Core
  'restartCore',
  'getSmartModelStatus',
  'downloadSmartModel',
  'mihomoHotReloadConfig',
  'startMonitor',
  'quitWithoutCore',
  // System
  'triggerSysProxy',
  'checkTunPermissions',
  'grantTunPermissions',
  'manualGrantCorePermition',
  'checkAdminPrivileges',
  'restartAsAdmin',
  'checkMihomoCorePermissions',
  'requestTunPermissions',
  'checkHighPrivilegeCore',
  'showTunPermissionDialog',
  'showErrorDialog',
  'openUWPTool',
  'setupFirewall',
  'getInterfaces',
  'setNativeTheme',
  'copyEnv',
  // Update
  'checkUpdate',
  'downloadAndInstallUpdate',
  'getVersion',
  'platform',
  'fetchMihomoTags',
  'installSpecificMihomoCore',
  'clearMihomoVersionCache',
  // Backup
  'webdavBackup',
  'webdavRestore',
  'listWebdavBackups',
  'webdavDelete',
  'reinitWebdavBackupScheduler',
  'exportLocalBackup',
  'importLocalBackup',
  // SubStore
  'startSubStoreFrontendServer',
  'stopSubStoreFrontendServer',
  'startSubStoreBackendServer',
  'stopSubStoreBackendServer',
  'ensureSubStoreServices',
  'downloadSubStore',
  'subStorePort',
  'subStoreFrontendPort',
  'subStoreSubs',
  'subStoreCollections',
  // Theme
  'resolveThemes',
  'fetchThemes',
  'importThemes',
  'readTheme',
  'writeTheme',
  'applyTheme',
  // Tray
  'showTrayIcon',
  'closeTrayIcon',
  'updateTrayIcon',
  'updateTrayIconImmediate',
  'getTrayTrafficStyle',
  'relayTrayTrafficFrame',
  // Window
  'showMainWindow',
  'closeMainWindow',
  'triggerMainWindow',
  'showFloatingWindow',
  'closeFloatingWindow',
  'showContextMenu',
  'setTitleBarOverlay',
  'setAlwaysOnTop',
  'isAlwaysOnTop',
  'openDevTools',
  'createHeapSnapshot',
  'relaunchApp',
  'quitApp',
  // Shortcut
  'registerShortcut',
  // Plugin
  'getPluginConfig',
  'previewPlugin',
  'installPlugin',
  'loginPlugin',
  'removePlugin',
  'updatePluginProfile',
  'patchPluginItem',
  // Misc
  'getGistUrl',
  'generateGistAgeKeyPair',
  'exportGistAgeSecretKey',
  'fetchIPInfo',
  'measureLatency',
  'getImageDataURL',
  'getAppInfo',
  'changeLanguage'
] as const

// 允许的 on/removeListener channels 白名单
const validListenChannels = [
  'relayTunUpdated',
  'relayShellThemesInvalidated',
  'relayShellUpdated',
  'relayWorkspaceVisible',
  'relayTrayTrafficDraw',
  'relayDataRestored',
  'relayBackupPreparationsInvalidated',
  'relayClaudeProtectionAlert',
  RELAY_CLAUDE_AUTO_RECOVER_EVENT_CHANNEL,
  RELAY_OS_UPGRADE_EVENT_CHANNEL,
  'mihomoLogs',
  'mihomoConnections',
  'mihomoTraffic',
  'mihomoMemory',
  'appConfigUpdated',
  'controledMihomoConfigUpdated',
  'profileConfigUpdated',
  'groupsUpdated',
  'rulesUpdated',
  'simpleConfigUpdated',
  'updateDownloadProgress',
  'pluginConfigUpdated',
  'openPluginFile',
  'dnsOverrideAutoDisabled'
] as const

// 允许的 send channels 白名单
const validSendChannels = [
  'updateTrayMenu',
  'updateFloatingWindow',
  'trayIconUpdate',
  'rendererFirstContentReady'
] as const

type InvokeChannel = (typeof validInvokeChannels)[number]
type ListenChannel = (typeof validListenChannels)[number]
type SendChannel = (typeof validSendChannels)[number]

type IpcListener = (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
type IpcUnsubscribe = () => void

// contextBridge 每次把渲染层函数传进 preload 世界时都会生成一个新的代理包装，
// on() 与 removeListener() 收到的包装对象并不相同，跨调用按引用匹配永远无法移除监听器。
// 监听器残留后组件卸载仍在消费 IPC 消息（连接页每秒收到全量连接列表），
// 对已卸载组件持续 dispatch，update 挂在 React 内部队列上无人消费，内存无界增长。
// 因此 on() 返回一个取消闭包，闭包捕获本次实际注册进 ipcRenderer 的代理，跨调用移除可靠。
const listenerMap = new Map<ListenChannel, Set<IpcListener>>()

// 安全的 IPC API，只暴露白名单内的 channels
const electronAPI = {
  ipcRenderer: {
    invoke: (channel: InvokeChannel, ...args: unknown[]): Promise<unknown> => {
      if (validInvokeChannels.includes(channel)) {
        return ipcRenderer.invoke(channel, ...args)
      }
      return Promise.reject(new Error(`Invalid invoke channel: ${channel}`))
    },
    send: (channel: SendChannel, ...args: unknown[]): void => {
      if (validSendChannels.includes(channel)) {
        ipcRenderer.send(channel, ...args)
      }
    },
    on: (channel: ListenChannel, listener: IpcListener): IpcUnsubscribe => {
      if (validListenChannels.includes(channel)) {
        ipcRenderer.on(channel, listener)
        let byChannel = listenerMap.get(channel)
        if (!byChannel) {
          byChannel = new Set()
          listenerMap.set(channel, byChannel)
        }
        byChannel.add(listener)
        return () => {
          ipcRenderer.removeListener(channel, listener)
          byChannel.delete(listener)
          if (byChannel.size === 0) {
            listenerMap.delete(channel)
          }
        }
      }
      return () => {}
    },
    removeListener: (channel: ListenChannel, listener: IpcListener): void => {
      if (validListenChannels.includes(channel)) {
        // 仅移除同一次调用注册的监听器。跨调用场景请使用 on() 返回的取消闭包，
        // 因为 contextBridge 每次传函数都会生成新代理，这里无法匹配旧代理。
        ipcRenderer.removeListener(channel, listener)
        listenerMap.get(channel)?.delete(listener)
      }
    },
    removeAllListeners: (channel: ListenChannel): void => {
      if (validListenChannels.includes(channel)) {
        const listeners = listenerMap.get(channel)
        if (listeners) {
          listeners.forEach((listener) => {
            ipcRenderer.removeListener(channel, listener)
          })
          listeners.clear()
        }
      }
    }
  },
  process: {
    platform: process.platform
  }
}

const api = {
  webUtils: webUtils
}

if (process.argv.includes(relayFloatingArgument)) {
  // A non-isolated floating context receives no API, including the main API.
  if (process.contextIsolated) {
    const floating = createReadonlyFloatingBridge(ipcRenderer)
    try {
      contextBridge.exposeInMainWorld('relayFloatingTraffic', floating.api)
    } catch (error) {
      floating.dispose()
      console.error(error)
    }
  }
} else if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
