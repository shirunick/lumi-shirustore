import type { CatalogCharacter } from '../../shared/character'
import {
  detachForeignAccountPlaylists,
  findCollectionCollisions,
  type CollectionNameCollision,
} from '../../shared/collection-sync'
import {
  followCreator,
  unfollowCreator,
  updateFollowedCreatorNames,
} from '../../shared/followed-creators'
import { detachForeignAccountFollows } from '../../shared/follows-merge'
import {
  hydratePlaylistCharacters,
  isStubPlaylistCard,
} from '../../shared/playlists'
import {
  normalizePreferences,
  removeIgnoredRemoteIds,
} from '../../shared/preferences'
import { isDatacatCreatorRef } from '../../shared/uuid'
import {
  disconnectAccount,
  pollAccountLinkToken,
  startAccountLink,
} from '../api/account-link'
import { fetchCreatorBootstrap } from '../api/catalog'
import { syncCollectionsOnLogin } from '../api/collections-remote'
import {
  followRemote,
  refreshFollowsIfChanged,
  syncFollowsOnLogin,
  unfollowRemote,
} from '../api/follows-remote'
import { h } from '../dom'
import { icon } from '../icons'
import {
  emptyAccountSession,
  isLoggedIn,
  sessionCapabilities,
  sessionLabel,
  type AccountSession,
} from '../state/account-session'
import type { ShellContext, ShellTabId } from '../state/shell-context'
import {
  accountHealth,
  accountInitial,
  renderAccountPage,
  type AccountPageModel,
} from '../ui/account-page'
import { openCollectionCollisionSheet } from '../ui/collection-collision-sheet'

export function creatorNameKnown(name: string, ref: string): boolean {
  const trimmed = name.trim()
  if (!trimmed || trimmed === ref) return false
  return !/^(saucepan:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    trimmed,
  )
}

export function shortCreatorRef(ref: string): string {
  const bare = ref.replace(/^saucepan:/i, '')
  return bare.length > 12 ? `${bare.slice(0, 8)}…` : bare
}

type ApplySessionOptions = {
  deferCollisions?: boolean
  skipSync?: boolean
  force?: boolean
  resetIgnoredRemotes?: boolean
  silent?: boolean
}

const BACKGROUND_SYNC_MS = 5 * 60 * 1000

export function createLibrarySyncController(opts: {
  ctx: ShellContext
  accountBtn: HTMLButtonElement
  accountPanel: HTMLElement
  panels: ReadonlyMap<ShellTabId, HTMLElement>
  hooks: {
    getOpenPlaylistId: () => string | null
    renderCollections: () => void
    renderFollowedRail: () => Promise<void>
    showActiveTab: (forceReload: boolean) => Promise<void>
  }
}) {
  const { ctx, accountBtn, accountPanel, panels, hooks } = opts

  let syncEpoch = 0
  let pendingCollisions = 0
  let pendingCollisionList: CollectionNameCollision[] = []
  let collisionBannerDismissed = false
  let accountOpen = false
  let accountPhase: AccountPageModel['phase'] = 'home'
  let accountError: string | null = null
  let accountUserCode: string | null = null
  let accountAuthUri: string | null = null
  let accountLinkAbort: AbortController | null = null
  let backgroundTimer: ReturnType<typeof setInterval> | null = null
  let backgroundSyncRunning = false
  let backgroundSyncDue = false
  let stopVisibilityListener: (() => void) | null = null

  const attemptedHydrateCreatorRefs = new Set<string>()
  const attemptedHydrateCardIds = new Set<string>()
  let hydratingCreators = false
  let hydratingCards = false

  function stopBackgroundSync(): void {
    if (backgroundTimer !== null) {
      clearInterval(backgroundTimer)
      backgroundTimer = null
    }
    stopVisibilityListener?.()
    stopVisibilityListener = null
  }

  function armBackgroundSync(): void {
    if (!isLoggedIn(ctx.getAccountSession())) return
    if (backgroundTimer !== null) return
    backgroundTimer = setInterval(() => {
      void runBackgroundSync()
    }, BACKGROUND_SYNC_MS)
    if (typeof document !== 'undefined') {
      const onVisibility = () => {
        if (document.visibilityState !== 'visible') return
        if (ctx.getActiveTab() !== 'collections' && !accountOpen) return
        void flushBackgroundSyncIfDue()
      }
      document.addEventListener('visibilitychange', onVisibility)
      stopVisibilityListener = () => {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }

  async function flushBackgroundSyncIfDue(): Promise<void> {
    if (!backgroundSyncDue) return
    await runBackgroundSync()
  }

  async function runBackgroundSync(): Promise<void> {
    if (backgroundSyncRunning || ctx.signal.aborted) return
    if (accountPhase === 'syncing' || accountPhase === 'linking') {
      backgroundSyncDue = true
      return
    }
    if (!isLoggedIn(ctx.getAccountSession())) {
      backgroundSyncDue = false
      stopBackgroundSync()
      return
    }
    if (
      (typeof document !== 'undefined' &&
        document.visibilityState === 'hidden') ||
      (ctx.getActiveTab() !== 'collections' && !accountOpen)
    ) {
      backgroundSyncDue = true
      return
    }
    backgroundSyncDue = false
    backgroundSyncRunning = true
    try {
      await applyAccountSession(ctx.getAccountSession(), {
        deferCollisions: true,
        silent: true,
      })
    } catch {
      backgroundSyncDue = true
    } finally {
      backgroundSyncRunning = false
    }
  }

  function syncedCollectionCount(): number {
    return ctx
      .getPlaylists()
      .filter((row) => row.syncMode === 'synced' && row.remoteId).length
  }

  function applyResolvedCreatorNames(
    namesByRef: ReadonlyMap<string, string>,
  ): void {
    const { creators, changed } = updateFollowedCreatorNames(
      ctx.getFollows(),
      namesByRef,
    )
    if (!changed) return
    ctx.setFollowsInMemory(creators)
    void ctx.persistFollows(creators).catch(() => {})
    if (ctx.getActiveTab() === 'collections') hooks.renderCollections()
  }

  async function hydrateUnknownFollowNames(): Promise<void> {
    if (hydratingCreators || ctx.signal.aborted) return
    const missing = ctx
      .getFollows()
      .filter(
        (creator) =>
          !creatorNameKnown(creator.name, creator.ref) &&
          !attemptedHydrateCreatorRefs.has(creator.ref),
      )
      .slice(0, 12)
    if (!missing.length) return
    hydratingCreators = true
    try {
      for (const row of missing) attemptedHydrateCreatorRefs.add(row.ref)
      const resolved = new Map<string, string>()
      let cursor = 0
      const workers = Array.from(
        { length: Math.min(2, missing.length) },
        async () => {
          while (cursor < missing.length && !ctx.signal.aborted) {
            const target = missing[cursor]!
            cursor += 1
            try {
              const page = await fetchCreatorBootstrap(
                ctx.client,
                target.ref,
                ctx.signal,
              )
              ctx.characterCache.rememberMany(page.characters)
              if (
                page.creator.name &&
                page.creator.name.toLowerCase() !== target.ref
              ) {
                resolved.set(target.ref, page.creator.name)
              }
            } catch {
              continue
            }
          }
        },
      )
      await Promise.all(workers)
      if (ctx.signal.aborted || !resolved.size) return
      applyResolvedCreatorNames(resolved)
    } finally {
      hydratingCreators = false
    }
  }

  function hydratePlaylistsFromCache(): boolean {
    const cached: CatalogCharacter[] = []
    for (const playlist of ctx.getPlaylists()) {
      for (const card of playlist.cards) {
        if (!isStubPlaylistCard(card)) continue
        const hit = ctx.characterCache.get(card.id)
        if (hit) cached.push(hit)
      }
    }
    if (!cached.length) return false
    const { playlists: next, changed } = hydratePlaylistCharacters(
      ctx.getPlaylists(),
      cached,
    )
    if (!changed) return false
    ctx.setPlaylistsInMemory(next)
    void ctx.persistPlaylists(next).catch(() => {})
    return true
  }

  async function hydrateStubPlaylistCards(
    priorityPlaylistId?: string,
  ): Promise<void> {
    if (ctx.signal.aborted) return
    const cacheChanged = hydratePlaylistsFromCache()
    if (cacheChanged && ctx.getActiveTab() === 'collections') {
      hooks.renderCollections()
    }
    if (hydratingCards) return

    const currentPlaylists = ctx.getPlaylists()
    const queue: string[] = []
    const seen = new Set<string>()
    const enqueue = (id: string) => {
      if (seen.has(id) || attemptedHydrateCardIds.has(id)) return
      seen.add(id)
      queue.push(id)
    }

    if (priorityPlaylistId) {
      const target = currentPlaylists.find(
        (row) => row.id === priorityPlaylistId,
      )
      if (target) {
        for (const card of target.cards.slice(0, 24)) {
          if (isStubPlaylistCard(card)) enqueue(card.id)
        }
      }
    }
    for (const playlist of currentPlaylists) {
      let coversNeeded = 0
      for (const card of playlist.cards) {
        if (coversNeeded >= 4) break
        if (!card.imageUrl) {
          enqueue(card.id)
          coversNeeded += 1
        } else {
          coversNeeded += 1
        }
      }
    }

    const batch = queue.slice(0, 16)
    if (!batch.length) return
    hydratingCards = true
    try {
      for (const id of batch) attemptedHydrateCardIds.add(id)
      const fetched: CatalogCharacter[] = []
      let cursor = 0
      const workers = Array.from(
        { length: Math.min(2, batch.length) },
        async () => {
          while (cursor < batch.length && !ctx.signal.aborted) {
            const id = batch[cursor]!
            cursor += 1
            try {
              const ch = await ctx.characterCache.getOrFetch(id, ctx.signal)
              fetched.push(ch)
            } catch {
              continue
            }
          }
        },
      )
      await Promise.all(workers)
      if (ctx.signal.aborted || !fetched.length) return
      const { playlists: next, changed } = hydratePlaylistCharacters(
        ctx.getPlaylists(),
        fetched,
      )
      if (!changed) return
      await ctx.persistPlaylists(next).catch(() => {})
      if (ctx.getActiveTab() === 'collections') hooks.renderCollections()
    } finally {
      hydratingCards = false
    }
  }

  function syncAccountChip(): void {
    const accountSession = ctx.getAccountSession()
    const loggedIn = isLoggedIn(accountSession)
    const health = accountHealth(accountSession, pendingCollisions, accountPhase)
    const healthLabel =
      health === 'attention'
        ? 'needs attention'
        : health === 'syncing'
          ? 'syncing'
          : 'in sync'
    const label = loggedIn
      ? `${sessionLabel(accountSession)}, ${healthLabel}`
      : 'Link Datacat account'
    accountBtn.dataset.active = loggedIn ? 'true' : 'false'
    accountBtn.dataset.health = health
    accountBtn.dataset.open = accountOpen ? 'true' : 'false'
    accountBtn.title = label
    accountBtn.setAttribute('aria-label', label)
    accountBtn.setAttribute('aria-pressed', accountOpen ? 'true' : 'false')
    accountBtn.replaceChildren()
    if (loggedIn) {
      accountBtn.append(
        h('span', { class: 'ss-account-chip-avatar' }, [
          h('span', { text: accountInitial(accountSession) }),
          h('span', { class: 'ss-account-chip-dot', 'aria-hidden': 'true' }),
        ]),
        h('span', {
          class: 'ss-account-chip-label',
          text: sessionLabel(accountSession),
        }),
      )
    } else {
      accountBtn.append(
        icon('user', 16),
        h('span', { class: 'ss-account-chip-label', text: 'Link' }),
      )
    }
  }

  function paintAccountPage(): void {
    syncAccountChip()
    if (!accountOpen) return
    const preferences = ctx.getPreferences()
    renderAccountPage(
      accountPanel,
      {
        session: ctx.getAccountSession(),
        phase: accountPhase,
        userCode: accountUserCode,
        authorizationUri: accountAuthUri,
        error: accountError,
        pendingCollisions,
        followCount: ctx.getFollows().length,
        syncedCollectionCount: syncedCollectionCount(),
        syncFollows: preferences.syncFollows,
      },
      {
        onToggleFollowSync: () => {
          void setFollowSync(!ctx.getPreferences().syncFollows)
        },
        onBack: () => closeAccountPage(),
        onStartLink: () => {
          void startAccountLinkFlow()
        },
        onCancelLink: () => {
          accountLinkAbort?.abort()
          accountLinkAbort = null
          accountUserCode = null
          accountAuthUri = null
          accountPhase = 'home'
          accountError = null
          paintAccountPage()
        },
        onOpenDatacat: () => {
          if (accountAuthUri) {
            window.open(accountAuthUri, '_blank', 'noopener')
          }
        },
        onDisconnect: () => {
          void (async () => {
            accountError = null
            try {
              await disconnectAccount(ctx.client, { signal: ctx.signal })
              await applyAccountSession(emptyAccountSession(), {
                skipSync: true,
              })
              accountPhase = 'home'
              paintAccountPage()
            } catch (error) {
              accountError =
                error instanceof Error ? error.message : 'Disconnect failed'
              paintAccountPage()
            }
          })()
        },
        onResolveCollisions: () => {
          void resolvePendingCollisions()
        },
        onSyncNow: () => {
          void (async () => {
            accountPhase = 'syncing'
            accountError = null
            paintAccountPage()
            await applyAccountSession(ctx.getAccountSession(), {
              deferCollisions: true,
              force: true,
              resetIgnoredRemotes: true,
            })
            accountPhase = 'home'
            paintAccountPage()
          })()
        },
      },
    )
  }

  function openAccountPage(): void {
    accountOpen = true
    accountPhase = 'home'
    accountError = null
    for (const panel of panels.values()) panel.hidden = true
    accountPanel.hidden = false
    ctx.syncRefreshVisibility()
    paintAccountPage()
    void flushBackgroundSyncIfDue()
  }

  function closeAccountPage(): void {
    if (!accountOpen) return
    accountOpen = false
    accountLinkAbort?.abort()
    accountLinkAbort = null
    accountPhase = 'home'
    accountPanel.hidden = true
    syncAccountChip()
    ctx.syncRefreshVisibility()
    const active = ctx.getActiveTab()
    for (const [key, panel] of panels) {
      panel.hidden = key !== active
    }
    void hooks.showActiveTab(false)
  }

  async function resolvePendingCollisions(): Promise<void> {
    if (!pendingCollisionList.length) return
    const accountSession = ctx.getAccountSession()
    const resolved = await openCollectionCollisionSheet({
      host: ctx.root,
      client: ctx.client,
      collisions: pendingCollisionList,
      playlists: ctx.getPlaylists(),
      accountId: accountSession.account?.uuid,
      lookupCharacter: (id) => ctx.characterCache.get(id),
      onPersist: async (next) => {
        await ctx.persistPlaylists(next)
      },
      signal: ctx.signal,
    })
    await ctx.persistPlaylists(resolved)
    const boundIds = resolved
      .map((row) => row.remoteId)
      .filter((id): id is string => Boolean(id))
    const currentIgnored = ctx.getPreferences().ignoredRemoteCollectionIds
    if (boundIds.length && currentIgnored?.length) {
      const cleaned = removeIgnoredRemoteIds(currentIgnored, boundIds)
      await ctx.persistPreferences({
        ignoredRemoteCollectionIds: cleaned.length ? cleaned : undefined,
      })
    }
    pendingCollisionList = findCollectionCollisions(
      resolved,
      pendingCollisionList.map((row) => row.remote),
      ctx.getPreferences().ignoredRemoteCollectionIds,
    )
    pendingCollisions = pendingCollisionList.length
    if (pendingCollisions) collisionBannerDismissed = false
    if (ctx.getActiveTab() === 'collections') hooks.renderCollections()
    paintAccountPage()
    void hydrateStubPlaylistCards(hooks.getOpenPlaylistId() ?? undefined)
  }

  async function startAccountLinkFlow(): Promise<void> {
    accountError = null
    accountLinkAbort?.abort()
    accountLinkAbort = new AbortController()
    const linkSignal = accountLinkAbort.signal
    try {
      const link = await startAccountLink(ctx.client, { signal: linkSignal })
      accountUserCode = link.userCode
      accountAuthUri = link.authorizationUriComplete
      accountPhase = 'linking'
      paintAccountPage()
      window.open(link.authorizationUriComplete, '_blank', 'noopener')
      const session = await pollAccountLinkToken(ctx.client, link, {
        signal: linkSignal,
        onPending: () => {
          accountPhase = 'linking'
          paintAccountPage()
        },
      })
      accountPhase = 'syncing'
      paintAccountPage()
      await applyAccountSession(session, { deferCollisions: true })
      accountPhase = 'home'
      accountUserCode = null
      accountAuthUri = null
      paintAccountPage()
      ctx.setStatus(
        pendingCollisions
          ? `Linked · ${pendingCollisions} collection ${pendingCollisions === 1 ? 'name needs' : 'names need'} review`
          : 'Datacat account linked',
      )
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      accountPhase = 'home'
      accountError =
        error instanceof Error ? error.message : 'Could not link account'
      paintAccountPage()
    } finally {
      accountLinkAbort = null
    }
  }

  async function applyAccountSession(
    next: AccountSession,
    options: ApplySessionOptions = {},
  ): Promise<void> {
    const epoch = ++syncEpoch
    const isStale = () => epoch !== syncEpoch || ctx.signal.aborted
    const prevSession = ctx.getAccountSession()
    const preferences = ctx.getPreferences()
    const prevLinkedId = (
      prevSession.account?.uuid ||
      preferences.linkedAccountUuid ||
      ''
    )
      .trim()
      .toLowerCase()
    const nextAccountId = (next.account?.uuid || '').trim().toLowerCase()

    if (!isLoggedIn(next)) {
      stopBackgroundSync()
      backgroundSyncDue = false
      ctx.setAccountSession(emptyAccountSession())
      pendingCollisions = 0
      pendingCollisionList = []
      await ctx.persistPreferences({
        followsEtag: undefined,
        collectionsEtag: undefined,
      })
      if (isStale()) return
      syncAccountChip()
      if (ctx.getActiveTab() === 'collections') hooks.renderCollections()
      paintAccountPage()
      return
    }

    const switchedAccount = Boolean(
      prevLinkedId && nextAccountId && prevLinkedId !== nextAccountId,
    )
    if (switchedAccount) {
      attemptedHydrateCardIds.clear()
      attemptedHydrateCreatorRefs.clear()
      ctx.followedRail.invalidate()
      await ctx.persistPlaylists(
        detachForeignAccountPlaylists(ctx.getPlaylists(), prevLinkedId),
      )
      if (isStale()) return
      await ctx.persistFollows(
        detachForeignAccountFollows(ctx.getFollows(), prevLinkedId),
      )
      if (isStale()) return
      await ctx.persistPreferences({
        linkedAccountUuid: nextAccountId,
        followsEtag: undefined,
        collectionsEtag: undefined,
        followsBootstrapped: undefined,
        ignoredRemoteCollectionIds: undefined,
      })
      if (isStale()) return
      next = {
        ...next,
        followsEtag: null,
        collectionsEtag: null,
      }
    } else if (options.resetIgnoredRemotes || options.force) {
      next = {
        ...next,
        followsEtag: options.force
          ? null
          : next.followsEtag ?? preferences.followsEtag ?? null,
        collectionsEtag: options.force
          ? null
          : next.collectionsEtag ?? preferences.collectionsEtag ?? null,
      }
      if (
        options.resetIgnoredRemotes &&
        preferences.ignoredRemoteCollectionIds?.length
      ) {
        await ctx.persistPreferences({
          ignoredRemoteCollectionIds: undefined,
          ...(options.force
            ? { followsEtag: undefined, collectionsEtag: undefined }
            : {}),
        })
        if (isStale()) return
      }
    } else if (nextAccountId && nextAccountId === prevLinkedId) {
      next = {
        ...next,
        followsEtag: next.followsEtag ?? preferences.followsEtag ?? null,
        collectionsEtag:
          next.collectionsEtag ?? preferences.collectionsEtag ?? null,
      }
    }

    ctx.setAccountSession(next)
    syncAccountChip()
    armBackgroundSync()
    if (options.skipSync) {
      paintAccountPage()
      return
    }
    try {
      const currentPrefs = ctx.getPreferences()
      let nextFollowsBootstrapped = currentPrefs.followsBootstrapped === true
      if (currentPrefs.syncFollows) {
        const followSync = await syncFollowsOnLogin(
          ctx.client,
          ctx.getAccountSession(),
          ctx.getFollows(),
          {
            signal: ctx.signal,
            pushLocalOnly: !nextFollowsBootstrapped,
            force: options.force === true,
          },
        )
        if (isStale()) return
        ctx.setAccountSession(followSync.session)
        nextFollowsBootstrapped = true
        if (followSync.changed) {
          await ctx.persistFollows(followSync.follows)
          if (isStale()) return
        }
      }
      const collectionSync = await syncCollectionsOnLogin(
        ctx.client,
        ctx.getAccountSession(),
        ctx.getPlaylists(),
        {
          signal: ctx.signal,
          force: options.force === true || pendingCollisions > 0,
          ignoredRemoteIds: options.resetIgnoredRemotes
            ? []
            : ctx.getPreferences().ignoredRemoteCollectionIds,
          lookupCharacter: (id) => ctx.characterCache.get(id),
        },
      )
      if (isStale()) return
      ctx.setAccountSession(collectionSync.session)
      if (collectionSync.changed) {
        await ctx.persistPlaylists(collectionSync.playlists)
        if (isStale()) return
        pendingCollisionList = collectionSync.collisions
        pendingCollisions = pendingCollisionList.length
        if (pendingCollisions) collisionBannerDismissed = false
      }
      const latestSession = ctx.getAccountSession()
      await ctx.persistPreferences({
        linkedAccountUuid:
          nextAccountId || ctx.getPreferences().linkedAccountUuid,
        followsEtag: latestSession.followsEtag ?? undefined,
        collectionsEtag: latestSession.collectionsEtag ?? undefined,
        followsBootstrapped: nextFollowsBootstrapped ? true : undefined,
        ignoredRemoteCollectionIds: collectionSync.ignoredRemoteIds.length
          ? collectionSync.ignoredRemoteIds
          : undefined,
      })
      if (isStale()) return
      if (pendingCollisionList.length && !options.deferCollisions) {
        await resolvePendingCollisions()
        if (isStale()) return
      }
      if (ctx.getActiveTab() === 'collections') hooks.renderCollections()
      void hooks.renderFollowedRail()
      void hydrateUnknownFollowNames()
      void hydrateStubPlaylistCards(hooks.getOpenPlaylistId() ?? undefined)
      paintAccountPage()
    } catch (error) {
      if (isStale()) return
      if (options.silent) {
        backgroundSyncDue = true
        return
      }
      ctx.setStatus(
        error instanceof Error ? error.message : 'Datacat sync failed',
        true,
      )
      if (accountOpen) {
        accountError =
          error instanceof Error ? error.message : 'Datacat sync failed'
        paintAccountPage()
      }
    }
  }

  async function setFollowSync(enabled: boolean): Promise<void> {
    const previous = ctx.getPreferences()
    const nextPrefs = normalizePreferences({
      ...previous,
      syncFollows: enabled,
      ...(enabled
        ? {}
        : { followsEtag: undefined, followsBootstrapped: undefined }),
      updatedAt: new Date().toISOString(),
    })
    ctx.setPreferencesInMemory(nextPrefs)
    accountError = null
    paintAccountPage()
    try {
      await ctx.userStore.savePreferences(nextPrefs, ctx.signal)
    } catch (error) {
      ctx.setPreferencesInMemory(previous)
      accountError =
        error instanceof Error ? error.message : 'Could not change follow sync'
      paintAccountPage()
      return
    }
    try {
      const accountSession = ctx.getAccountSession()
      if (enabled && isLoggedIn(accountSession)) {
        const followSync = await syncFollowsOnLogin(
          ctx.client,
          accountSession,
          ctx.getFollows(),
          {
            signal: ctx.signal,
            pushLocalOnly: true,
          },
        )
        ctx.setAccountSession(followSync.session)
        await ctx.persistFollows(followSync.follows)
        await ctx.persistPreferences({
          followsEtag: followSync.session.followsEtag ?? undefined,
          followsBootstrapped: true,
        })
        if (ctx.getActiveTab() === 'collections') hooks.renderCollections()
        void hooks.renderFollowedRail()
        void hydrateUnknownFollowNames()
      }
      ctx.setStatus(
        enabled ? 'Follows sync with Datacat' : 'Follows stay on this Shelf',
      )
    } catch (error) {
      accountError =
        error instanceof Error ? error.message : 'Follow sync failed'
    }
    paintAccountPage()
  }

  async function toggleFollow(
    ref: string,
    name: string,
    shouldFollow: boolean,
  ): Promise<void> {
    const previous = ctx.getFollows()
    const accountSession = ctx.getAccountSession()
    const caps = sessionCapabilities(accountSession)
    const remoteRef = isDatacatCreatorRef(ref)
    const canSyncRemote =
      remoteRef &&
      ctx.getPreferences().syncFollows &&
      isLoggedIn(accountSession) &&
      caps.followsWrite
    const accountId = accountSession.account?.uuid?.toLowerCase()
    let next = shouldFollow
      ? followCreator(previous, { ref, name })
      : unfollowCreator(previous, ref)
    if (shouldFollow && canSyncRemote && accountId) {
      next = next.map((row) =>
        row.ref === ref.trim().toLowerCase()
          ? { ...row, syncedAccountId: accountId }
          : row,
      )
    }
    await ctx.persistFollows(next)
    if (!canSyncRemote) {
      return
    }
    try {
      if (shouldFollow) {
        await followRemote(ctx.client, ref, { signal: ctx.signal })
      } else {
        await unfollowRemote(ctx.client, ref, { signal: ctx.signal })
      }
      ctx.setAccountSession({ ...ctx.getAccountSession(), followsEtag: null })
      await ctx.persistPreferences({ followsEtag: undefined })
    } catch (error) {
      await ctx.persistFollows(previous)
      throw error
    }
  }

  async function refreshFollowsOnTabReload(): Promise<void> {
    const active = ctx.getActiveTab()
    const accountSession = ctx.getAccountSession()
    if (
      !ctx.getPreferences().syncFollows ||
      !isLoggedIn(accountSession) ||
      (active !== 'discover' && active !== 'collections')
    ) {
      return
    }
    try {
      const refreshed = await refreshFollowsIfChanged(
        ctx.client,
        accountSession,
        ctx.getFollows(),
        { signal: ctx.signal },
      )
      ctx.setAccountSession(refreshed.session)
      if (refreshed.changed) {
        await ctx.persistFollows(refreshed.follows)
        void hydrateUnknownFollowNames()
      }
      await ctx.persistPreferences({
        followsEtag: refreshed.session.followsEtag ?? undefined,
      })
    } catch (error) {
      void error
    }
  }

  return {
    isAccountOpen: () => accountOpen,
    getAccountPhase: () => accountPhase,
    getPendingCollisions: () => pendingCollisions,
    isCollisionBannerDismissed: () => collisionBannerDismissed,
    dismissCollisionBanner: () => {
      collisionBannerDismissed = true
    },
    syncedCollectionCount,
    openAccountPage,
    closeAccountPage,
    syncAccountChip,
    paintAccountPage,
    applyAccountSession,
    resolvePendingCollisions,
    toggleFollow,
    refreshFollowsOnTabReload,
    flushBackgroundSyncIfDue,
    applyResolvedCreatorNames,
    hydrateUnknownFollowNames,
    hydrateStubPlaylistCards,
    destroy: () => {
      stopBackgroundSync()
      accountLinkAbort?.abort()
      accountLinkAbort = null
    },
  }
}

export type LibrarySyncController = ReturnType<
  typeof createLibrarySyncController
>
