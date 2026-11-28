import type { CatalogCharacter } from '../shared/character'
import { EXTENSION_NAME, EXTENSION_VERSION } from '../shared/constants'
import {
  loadFollowedCreators,
  type FollowedCreator,
} from '../shared/followed-creators'
import {
  filterOutImported,
  importedIdSet,
  normalizeImportList,
  type ImportRecord,
} from '../shared/import-index'
import { loadPlaylists, type Playlist } from '../shared/playlists'
import {
  loadPreferences,
  normalizePreferences,
  type ShiruPreferences,
} from '../shared/preferences'
import type { CatalogTag } from '../shared/tags'
import { fetchAccountStatus } from './api/account-link'
import { fetchTagsPage } from './api/catalog'
import { DatacatClient } from './api/datacat-client'
import { UserStoreClient } from './api/user-store'
import { h } from './dom'
import { icon } from './icons'
import type { RpcClient } from './rpc-client'
import {
  emptyAccountSession,
  isLoggedIn,
  type AccountSession,
} from './state/account-session'
import { createCharacterCache } from './state/character-cache'
import { createFollowedRailLoader } from './state/followed-rail'
import {
  SHELL_TABS,
  createChildAbort,
  type PreferencesPatch,
  type ShellContext,
  type ShellTabId,
} from './state/shell-context'
import {
  createLibrarySyncController,
  type LibrarySyncController,
} from './sync/library-sync-controller'
import { createBrowseView, type BrowseView } from './ui/browse-view'
import {
  createCharacterDetailController,
  type CharacterDetailController,
} from './ui/character-detail-sheet'
import { createDiscoverView, type DiscoverView } from './ui/discover-view'
import { createLibraryView, type LibraryView } from './ui/library-view'
import { createShelfView, type ShelfView } from './ui/shelf-view'

export { SHELL_TABS, type ShellTabId }

export function mountShell(opts: {
  root: HTMLElement
  rpc: RpcClient
}): { destroy: () => void } {
  const { root, rpc } = opts
  const client = new DatacatClient(rpc)
  const userStore = new UserStoreClient(rpc)
  const characterCache = createCharacterCache(client)
  const abort = new AbortController()

  let active: ShellTabId = 'discover'
  let knownTags: CatalogTag[] = []
  let imports: ImportRecord[] = []
  let playlists: Playlist[] = loadPlaylists()
  let follows: FollowedCreator[] = loadFollowedCreators()
  let accountSession: AccountSession = emptyAccountSession()
  let preferences: ShiruPreferences = loadPreferences()
  let dirtyPlaylists = false
  let dirtyImports = false
  let dirtyFollows = false
  let storeReady = false
  let statusTimer: ReturnType<typeof setTimeout> | null = null

  let sync!: LibrarySyncController
  let shelf!: ShelfView
  let detail!: CharacterDetailController
  let library!: LibraryView
  let discover!: DiscoverView
  let browse!: BrowseView

  const followedRail = createFollowedRailLoader(client, (namesByRef) => {
    sync.applyResolvedCreatorNames(namesByRef)
  })

  const refreshBtn = h('button', {
    class: 'ss-icon-btn',
    type: 'button',
    title: 'Refresh',
    'aria-label': 'Refresh',
  })
  refreshBtn.append(icon('refresh'))
  refreshBtn.addEventListener('click', () => {
    void showActiveTab(true)
  })

  const accountBtn = h('button', {
    class: 'ss-account-btn',
    type: 'button',
    title: 'Link Datacat account',
    'aria-label': 'Link Datacat account',
  }) as HTMLButtonElement
  accountBtn.addEventListener('click', () => {
    if (sync.isAccountOpen()) {
      sync.closeAccountPage()
      return
    }
    sync.openAccountPage()
  })

  const tabButtons = new Map<ShellTabId, HTMLButtonElement>()
  const tabsRow = h('div', { class: 'ss-tabs', role: 'tablist' })
  for (const tab of SHELL_TABS) {
    const button = h('button', {
      class: 'ss-tab',
      type: 'button',
      role: 'tab',
      'data-tab': tab.id,
      'data-active': tab.id === active ? 'true' : 'false',
      text: tab.label,
    })
    button.addEventListener('click', () => setTab(tab.id))
    tabButtons.set(tab.id, button)
    tabsRow.append(button)
  }
  const nav = h('div', { class: 'ss-nav' }, [tabsRow, refreshBtn, accountBtn])

  const discoverPanel = h('section', {
    class: 'ss-panel',
    role: 'tabpanel',
  })
  const browsePanel = h('section', {
    class: 'ss-panel',
    role: 'tabpanel',
    hidden: true,
  })
  const libraryPanel = h('section', {
    class: 'ss-panel',
    role: 'tabpanel',
    hidden: true,
  })
  const collectionsPanel = h('section', {
    class: 'ss-panel',
    role: 'tabpanel',
    hidden: true,
  })
  const accountPanel = h('section', {
    class: 'ss-panel ss-account-page',
    role: 'region',
    'aria-label': 'Datacat account',
    hidden: true,
  })

  const panels = new Map<ShellTabId, HTMLElement>([
    ['discover', discoverPanel],
    ['browse', browsePanel],
    ['library', libraryPanel],
    ['collections', collectionsPanel],
  ])

  const content = h('div', { class: 'ss-content' }, [
    discoverPanel,
    browsePanel,
    libraryPanel,
    collectionsPanel,
    accountPanel,
  ])
  const status = h('div', {
    class: 'ss-toast',
    role: 'status',
    hidden: true,
  })
  const version = h('div', {
    class: 'ss-version',
    text: `${EXTENSION_NAME} v${EXTENSION_VERSION}`,
  })

  root.replaceChildren(nav, content, status)

  function setStatus(message: string, error = false): void {
    if (statusTimer) clearTimeout(statusTimer)
    if (!message.trim()) {
      status.hidden = true
      return
    }
    status.dataset.tone = error ? 'error' : 'ok'
    status.textContent = message
    status.hidden = false
    statusTimer = setTimeout(
      () => {
        status.hidden = true
      },
      error ? 6000 : 2600,
    )
  }

  function runTask(promise: Promise<unknown>): void {
    void promise.catch((error: unknown) => {
      if (abort.signal.aborted) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      setStatus(error instanceof Error ? error.message : 'Action failed', true)
    })
  }

  function syncRefreshVisibility(): void {
    refreshBtn.hidden =
      sync?.isAccountOpen() || (active !== 'discover' && active !== 'browse')
  }

  function activateTab(id: ShellTabId, options?: { skipLoad?: boolean }): void {
    if (sync.isAccountOpen()) sync.closeAccountPage()
    active = id
    for (const [key, button] of tabButtons) {
      button.dataset.active = key === id ? 'true' : 'false'
    }
    for (const [key, panel] of panels) {
      panel.hidden = key !== id
    }
    syncRefreshVisibility()
    if (!options?.skipLoad) {
      void showActiveTab(false)
    }
  }

  function setTab(id: ShellTabId): void {
    if (id !== 'browse') {
      browse.deactivateCreator()
    }
    if (id !== 'discover') {
      discover.clearInactiveFeeds()
    }
    activateTab(id)
  }

  function refreshViewsAfterImportsChange(): void {
    if (active === 'library') library.render()
    if (active === 'discover') discover.renderActive()
    if (active === 'browse') browse.render()
  }

  const ctx: ShellContext = {
    root,
    content,
    client,
    userStore,
    characterCache,
    followedRail,
    signal: abort.signal,

    getActiveTab: () => active,
    activateTab,
    syncRefreshVisibility,
    isStoreReady: () => storeReady,

    getPlaylists: () => playlists,
    setPlaylistsInMemory: (next) => {
      playlists = next
    },
    persistPlaylists: async (next) => {
      dirtyPlaylists = true
      playlists = next
      try {
        await userStore.savePlaylists(next, abort.signal)
      } catch (error) {
        setStatus(
          error instanceof Error ? error.message : 'Collection sync failed',
          true,
        )
        throw error
      }
    },

    getImports: () => imports,
    persistImports: async (next) => {
      dirtyImports = true
      imports = next
      try {
        await userStore.saveImports(next, abort.signal)
      } catch (error) {
        setStatus(
          error instanceof Error ? error.message : 'Import index sync failed',
          true,
        )
        throw error
      }
    },
    withoutImported: (rows: CatalogCharacter[]) =>
      filterOutImported(rows, importedIdSet(imports)),

    getFollows: () => follows,
    setFollowsInMemory: (next) => {
      follows = next
    },
    persistFollows: async (next) => {
      dirtyFollows = true
      follows = next
      try {
        await userStore.saveFollows(next, abort.signal)
      } catch (error) {
        setStatus(
          error instanceof Error ? error.message : 'Follow sync failed',
          true,
        )
        throw error
      }
      if (browse.shouldReloadOnFollowsChange()) {
        void browse.loadBrowse(true)
      }
    },

    getPreferences: () => preferences,
    setPreferencesInMemory: (next) => {
      preferences = next
    },
    persistPreferences: async (patch: PreferencesPatch) => {
      preferences = normalizePreferences({
        ...preferences,
        ...patch,
        updatedAt: new Date().toISOString(),
      })
      try {
        await userStore.savePreferences(preferences, abort.signal)
      } catch {
        return
      }
    },

    getAccountSession: () => accountSession,
    setAccountSession: (next) => {
      accountSession = next
    },

    getKnownTags: () => knownTags,
    setKnownTags: (next) => {
      knownTags = next
    },

    setStatus,
    runTask,
    childSignal: (current) => createChildAbort(abort.signal, current),
  }

  sync = createLibrarySyncController({
    ctx,
    accountBtn,
    accountPanel,
    panels,
    hooks: {
      getOpenPlaylistId: () => shelf.getOpenPlaylistId(),
      renderCollections: () => shelf.render(),
      renderFollowedRail: () => discover.renderFollowedRail(),
      showActiveTab: (forceReload) => showActiveTab(forceReload),
    },
  })

  shelf = createShelfView({
    ctx,
    panel: collectionsPanel,
    sync,
    hooks: {
      openCharacter: (ch) => detail.openCharacter(ch),
      openCreator: (ref, nameHint) => browse.openCreator(ref, nameHint),
      renderFollowedRail: () => discover.renderFollowedRail(),
    },
  })

  detail = createCharacterDetailController({
    ctx,
    hooks: {
      saveCharacterToCollection: (ch, sheet) =>
        shelf.saveCharacterToCollection(ch, sheet),
      openCreator: (ref, nameHint) => browse.openCreator(ref, nameHint),
      refreshViewsAfterImportsChange,
    },
  })

  library = createLibraryView({
    ctx,
    panel: libraryPanel,
    versionEl: version,
    hooks: {
      openCharacter: (ch) => detail.openCharacter(ch),
      refreshViewsAfterImportsChange,
    },
  })

  discover = createDiscoverView({
    ctx,
    panel: discoverPanel,
    hooks: {
      openCharacter: (ch) => detail.openCharacter(ch),
    },
  })

  browse = createBrowseView({
    ctx,
    panel: browsePanel,
    hooks: {
      openCharacter: (ch) => detail.openCharacter(ch),
      closeDetail: () => detail.closeDetail(),
      saveToPlaylist: (playlistId, ch) => shelf.saveToPlaylist(playlistId, ch),
      toggleFollow: (ref, name, shouldFollow) =>
        sync.toggleFollow(ref, name, shouldFollow),
      renderFollowedRail: () => discover.renderFollowedRail(),
      renderCollectionsIfActive: () => {
        if (active === 'collections') shelf.render()
      },
    },
  })

  sync.syncAccountChip()
  syncRefreshVisibility()

  async function showActiveTab(forceReload: boolean): Promise<void> {
    if (forceReload) {
      await sync.refreshFollowsOnTabReload()
    }
    if (active === 'discover') {
      await discover.show(forceReload)
      return
    }
    if (active === 'browse') {
      await browse.show(forceReload)
      return
    }
    if (active === 'library') {
      library.render()
      return
    }
    if (active === 'collections') {
      void sync.flushBackgroundSyncIfDue()
      shelf.render()
      void sync.hydrateUnknownFollowNames()
      void sync.hydrateStubPlaylistCards(shelf.getOpenPlaylistId() ?? undefined)
    }
  }

  function applyImportsFromHost(next: ImportRecord[]): void {
    if (dirtyImports) return
    imports = next
    detail.syncImportedFromHost()
    refreshViewsAfterImportsChange()
  }

  const stopImportPush = rpc.onPush((message) => {
    if (message.type !== 'imports_changed') return
    applyImportsFromHost(normalizeImportList(message.value))
  })

  void rpc
    .request({ type: 'health' }, abort.signal)
    .then(async (result) => {
      if (result.type !== 'health_result') return
      setStatus(`${result.health.extension} backend ok`)
      try {
        const [
          syncedPlaylists,
          syncedImports,
          syncedFollows,
          ,
          syncedPreferences,
        ] = await Promise.all([
          userStore.loadPlaylists(abort.signal),
          userStore.loadImports(abort.signal),
          userStore.loadFollows(abort.signal),
          userStore.loadFilterPresets(abort.signal),
          userStore.loadPreferences(abort.signal),
        ])
        preferences = syncedPreferences
        if (!dirtyPlaylists) playlists = syncedPlaylists
        if (!dirtyImports) imports = syncedImports
        if (!dirtyFollows) follows = syncedFollows
        storeReady = true
        if (active === 'collections') shelf.render()
        if (active === 'library') library.render()
        if (active === 'discover') {
          discover.renderAffinityRail()
          void discover.renderFollowedRail()
        }
        if (browse.shouldReloadOnFollowsChange()) {
          void browse.loadBrowse(true)
        }
        try {
          const statusRes = await fetchAccountStatus(client, {
            signal: abort.signal,
          })
          if (isLoggedIn(statusRes)) {
            await sync.applyAccountSession(statusRes, { deferCollisions: true })
          } else {
            accountSession = emptyAccountSession()
            sync.syncAccountChip()
          }
        } catch {
          accountSession = emptyAccountSession()
          sync.syncAccountChip()
        }
      } catch {
        storeReady = false
      }
      try {
        const tags = await fetchTagsPage(client, { signal: abort.signal })
        knownTags = tags.tags
      } catch {
        knownTags = []
      }
      browse.updateFilterBar()
      await discover.loadFresh(true)
    })
    .catch((error: unknown) => {
      if (abort.signal.aborted) return
      setStatus(
        error instanceof Error ? error.message : 'Backend unavailable',
        true,
      )
    })

  return {
    destroy: () => {
      abort.abort()
      stopImportPush()
      if (statusTimer) clearTimeout(statusTimer)
      sync.destroy()
      discover.destroy()
      browse.destroy()
      detail.destroy()
      root.replaceChildren()
    },
  }
}
