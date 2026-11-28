import {
  buildAffinityProfile,
  rankByAffinity,
  type AffinitySeed,
} from '../../shared/affinity'
import type { CatalogSort } from '../../shared/catalog-filters'
import type { CatalogCharacter, Paging } from '../../shared/character'
import { importedIdSet } from '../../shared/import-index'
import { appendUniqueById } from '../../shared/list'
import { fetchCatalogPage, fetchFreshPage } from '../api/catalog'
import {
  appendCards,
  renderCardGrid,
  renderSection,
  renderSkeletonGrid,
} from '../components/card-grid'
import { createRail, type RailHandle } from '../components/rail'
import { h } from '../dom'
import { observeLoadMore } from '../infinite-scroll'
import { capById } from '../state/character-cache'
import {
  FOLLOWED_RAIL_CREATOR_STEP,
  FOLLOWED_RAIL_DEFAULT_CREATORS,
} from '../state/followed-rail'
import { EMPTY_PAGING, type ShellContext } from '../state/shell-context'
import { renderEmptyState } from './empty-state'
import { modeRow } from './list-row'

type DiscoverMode = 'fresh' | 'popular' | 'top'
type FeedMode = Exclude<DiscoverMode, 'fresh'>

const DISCOVER_MODES: Array<{ id: DiscoverMode; label: string }> = [
  { id: 'fresh', label: 'Fresh' },
  { id: 'popular', label: 'Popular' },
  { id: 'top', label: 'Top rated' },
]

const FEED_SORT: Record<FeedMode, CatalogSort> = {
  popular: 'chat_count',
  top: 'score',
}

const RAIL_INITIAL = 10
const RAIL_STEP = 8

export function createDiscoverView(opts: {
  ctx: ShellContext
  panel: HTMLElement
  hooks: {
    openCharacter: (character: CatalogCharacter) => void
  }
}) {
  const { ctx, panel, hooks } = opts

  let discoverMode: DiscoverMode = 'fresh'
  let freshSerial = 0
  let stopFreshObserver: (() => void) | null = null
  let freshAbort: AbortController | null = null
  const feedAborts: Partial<Record<FeedMode, AbortController>> = {}

  let followedRailSerial = 0
  let affinityShown = 0
  let affinityRail: RailHandle | null = null
  let affinityLoadingMore = false
  let followedShown = 0
  let followedCreatorCount = FOLLOWED_RAIL_DEFAULT_CREATORS
  let followedRailHandle: RailHandle | null = null
  let followedLoadingMore = false

  const freshState = {
    last24h: [] as CatalogCharacter[],
    thisWeek: [] as CatalogCharacter[],
    paging: {
      last24h: { ...EMPTY_PAGING },
      thisWeek: { ...EMPTY_PAGING },
    },
    loading: false,
    loadingMore: false,
  }

  const feedState = {} as Record<
    FeedMode,
    {
      characters: CatalogCharacter[]
      paging: Paging
      loading: boolean
      loadingMore: boolean
      serial: number
      grid: HTMLElement | null
    }
  >
  for (const mode of Object.keys(FEED_SORT) as FeedMode[]) {
    feedState[mode] = {
      characters: [],
      paging: { ...EMPTY_PAGING },
      loading: false,
      loadingMore: false,
      serial: 0,
      grid: null,
    }
  }

  const freshSentinel = h('div', { class: 'ss-sentinel', 'aria-hidden': 'true' })
  const freshMoreStatus = h('div', { class: 'ss-load-more', hidden: true })
  const discoverAffinity = h('div', {
    class: 'ss-discover-affinity',
    hidden: true,
  })
  const discoverFollowed = h('div', {
    class: 'ss-discover-affinity',
    hidden: true,
  })
  const discoverBody = h('div', { class: 'ss-discover-body' })
  const discoverModeRow = modeRow(DISCOVER_MODES, discoverMode, (mode) => {
    discoverMode = mode
    void show(false)
  })
  panel.append(
    discoverAffinity,
    discoverFollowed,
    discoverModeRow,
    discoverBody,
  )

  function affinitySeeds(): AffinitySeed[] {
    const seeds: AffinitySeed[] = []
    for (const playlist of ctx.getPlaylists()) {
      for (const card of playlist.cards) {
        seeds.push({
          tags: card.tags,
          creatorName: card.creatorName,
          creatorRef: card.creatorRef,
        })
      }
    }
    return seeds
  }

  function wireFreshObserver(): void {
    stopFreshObserver?.()
    stopFreshObserver = null
    const mode = discoverMode
    const hasMore =
      mode === 'fresh'
        ? freshState.paging.last24h.hasMore ||
          freshState.paging.thisWeek.hasMore
        : feedState[mode].paging.hasMore
    if (!hasMore) return
    stopFreshObserver = observeLoadMore({
      root: ctx.content,
      sentinel: freshSentinel,
      onLoadMore: () => {
        if (discoverMode !== mode) return
        void (mode === 'fresh' ? loadFresh(false) : loadFeed(mode, false))
      },
    })
  }

  function renderFeed(mode: FeedMode): void {
    const feed = feedState[mode]
    if (feed.loading) {
      discoverBody.replaceChildren(renderSkeletonGrid(6))
      return
    }
    if (!feed.characters.length) {
      feed.grid = null
      discoverBody.replaceChildren(
        renderEmptyState(
          'sparkle',
          'Nothing here yet',
          'Pull to refresh or check Browse.',
        ),
      )
      return
    }
    const rows = ctx.withoutImported(feed.characters)
    if (!rows.length) {
      feed.grid = null
      discoverBody.replaceChildren(
        renderEmptyState(
          'sparkle',
          'Nothing here yet',
          'Pull to refresh or check Browse.',
        ),
      )
      return
    }
    feed.grid = renderCardGrid(rows, hooks.openCharacter)
    discoverBody.replaceChildren(feed.grid, freshMoreStatus, freshSentinel)
    wireFreshObserver()
  }

  async function loadFeed(mode: FeedMode, reset: boolean): Promise<void> {
    const feed = feedState[mode]
    if (!reset && (feed.loading || feed.loadingMore || !feed.paging.hasMore)) {
      return
    }
    const serial = reset ? ++feed.serial : feed.serial
    const reqAbort = reset
      ? (feedAborts[mode] = ctx.childSignal(feedAborts[mode] ?? null))
      : feedAborts[mode] ?? ctx.childSignal(null)
    feedAborts[mode] = reqAbort
    if (reset) {
      feed.loading = true
      feed.loadingMore = false
      feed.characters = []
      feed.paging = { ...EMPTY_PAGING }
      feed.grid = null
      if (discoverMode === mode) {
        discoverBody.replaceChildren(renderSkeletonGrid(6))
      }
    } else {
      feed.loadingMore = true
      freshMoreStatus.hidden = false
      freshMoreStatus.textContent = 'Loading more…'
    }
    try {
      const page = await fetchCatalogPage(ctx.client, {
        offset: reset ? 0 : feed.paging.nextOffset,
        sort: FEED_SORT[mode],
        signal: reqAbort.signal,
      })
      if (serial !== feed.serial || reqAbort.signal.aborted) return
      const kept = ctx.withoutImported(page.characters)
      ctx.characterCache.rememberMany(kept)
      const next = capById(appendUniqueById(feed.characters, kept))
      const added = next.slice(Math.max(0, next.length - kept.length))
      feed.characters = next
      feed.paging = page.paging
      feed.loading = false
      if (discoverMode !== mode || ctx.getActiveTab() !== 'discover') return
      renderAffinityRail()
      if (reset || !feed.grid) {
        renderFeed(mode)
      } else if (added.length) {
        appendCards(feed.grid, added, hooks.openCharacter)
      }
      if (!feed.paging.hasMore) {
        stopFreshObserver?.()
        stopFreshObserver = null
      }
    } catch (error) {
      if (
        reqAbort.signal.aborted ||
        serial !== feed.serial ||
        discoverMode !== mode
      ) {
        return
      }
      const message =
        error instanceof Error ? error.message : 'Could not load feed'
      if (!feed.characters.length) {
        discoverBody.replaceChildren(
          h('div', { class: 'ss-error', text: message }),
        )
      } else {
        freshMoreStatus.hidden = false
        freshMoreStatus.textContent = message
      }
      ctx.setStatus(message, true)
    } finally {
      if (serial === feed.serial) {
        feed.loading = false
        feed.loadingMore = false
      }
      if (freshMoreStatus.textContent === 'Loading more…') {
        freshMoreStatus.hidden = true
        freshMoreStatus.textContent = ''
      }
    }
  }

  function freshCards(): CatalogCharacter[] {
    return ctx.withoutImported(
      appendUniqueById(freshState.last24h, freshState.thisWeek),
    )
  }

  function affinityPool(): CatalogCharacter[] {
    return ctx.withoutImported(
      appendUniqueById(
        appendUniqueById(freshCards(), feedState.popular.characters),
        feedState.top.characters,
      ),
    )
  }

  function affinityRows(limit: number): CatalogCharacter[] {
    const profile = buildAffinityProfile(affinitySeeds())
    const likedIds = new Set(
      ctx.getPlaylists().flatMap((playlist) => playlist.characterIds),
    )
    return rankByAffinity(affinityPool(), profile, {
      excludeIds: new Set([...likedIds, ...importedIdSet(ctx.getImports())]),
      limit,
    })
  }

  function destroyAffinityRail(): void {
    affinityRail?.destroy()
    affinityRail = null
  }

  function renderAffinityRail(): void {
    const limit = Math.max(affinityShown || RAIL_INITIAL, RAIL_INITIAL)
    const rows = affinityRows(limit)
    if (rows.length < 3) {
      destroyAffinityRail()
      affinityShown = 0
      discoverAffinity.hidden = true
      discoverAffinity.replaceChildren()
      return
    }
    const scrollLeft = affinityRail?.track.scrollLeft ?? 0
    destroyAffinityRail()
    affinityShown = rows.length
    affinityRail = createRail({
      onNearEnd: () => {
        void loadMoreAffinity()
      },
    })
    appendCards(affinityRail.track, rows, hooks.openCharacter)
    discoverAffinity.hidden = false
    discoverAffinity.replaceChildren(
      renderSection('More like your saves', affinityRail.root),
    )
    affinityRail.track.scrollLeft = scrollLeft
    affinityRail.refresh()
  }

  async function loadMoreAffinity(): Promise<void> {
    if (affinityLoadingMore || !affinityRail) return
    const next = affinityRows(affinityShown + RAIL_STEP)
    if (next.length > affinityShown) {
      const added = next.slice(affinityShown)
      affinityShown = next.length
      appendCards(affinityRail.track, added, hooks.openCharacter)
      affinityRail.refresh()
      return
    }
    affinityLoadingMore = true
    try {
      const before = affinityPool().length
      let grew = false
      for (const mode of ['popular', 'top'] as FeedMode[]) {
        const feed = feedState[mode]
        const virgin = feed.characters.length === 0 && feed.serial === 0
        if (virgin) await loadFeed(mode, true)
        else if (feed.paging.hasMore) await loadFeed(mode, false)
        else continue
        if (affinityPool().length > before) {
          grew = true
          break
        }
      }
      if (
        !grew &&
        (freshState.paging.last24h.hasMore ||
          freshState.paging.thisWeek.hasMore)
      ) {
        await loadFresh(false)
      }
      if (affinityPool().length <= before) return
      affinityShown += RAIL_STEP
      renderAffinityRail()
    } finally {
      affinityLoadingMore = false
    }
  }

  function destroyFollowedRailHandle(): void {
    followedRailHandle?.destroy()
    followedRailHandle = null
  }

  async function renderFollowedRail(): Promise<void> {
    const serial = ++followedRailSerial
    const follows = ctx.getFollows()
    if (!follows.length) {
      destroyFollowedRailHandle()
      followedShown = 0
      followedCreatorCount = FOLLOWED_RAIL_DEFAULT_CREATORS
      discoverFollowed.hidden = true
      discoverFollowed.replaceChildren()
      return
    }
    const collected = await ctx.followedRail.load(follows, ctx.signal, {
      creatorCount: followedCreatorCount,
    })
    if (serial !== followedRailSerial || ctx.signal.aborted) return
    ctx.characterCache.rememberMany(collected)
    const available = ctx.withoutImported(collected)
    const limit = Math.max(followedShown || RAIL_INITIAL, RAIL_INITIAL)
    const rows = available.slice(0, limit)
    if (rows.length < 3) {
      destroyFollowedRailHandle()
      followedShown = 0
      discoverFollowed.hidden = true
      discoverFollowed.replaceChildren()
      return
    }
    const scrollLeft = followedRailHandle?.track.scrollLeft ?? 0
    destroyFollowedRailHandle()
    followedShown = rows.length
    followedRailHandle = createRail({
      onNearEnd: () => {
        void loadMoreFollowed(available)
      },
    })
    appendCards(followedRailHandle.track, rows, hooks.openCharacter)
    discoverFollowed.hidden = false
    discoverFollowed.replaceChildren(
      renderSection('More from your followed creators', followedRailHandle.root),
    )
    followedRailHandle.track.scrollLeft = scrollLeft
    followedRailHandle.refresh()
  }

  async function loadMoreFollowed(
    available: CatalogCharacter[],
  ): Promise<void> {
    if (followedLoadingMore || !followedRailHandle) return
    if (followedShown < available.length) {
      const next = available.slice(followedShown, followedShown + RAIL_STEP)
      if (!next.length) return
      followedShown += next.length
      appendCards(followedRailHandle.track, next, hooks.openCharacter)
      followedRailHandle.refresh()
      return
    }
    const follows = ctx.getFollows()
    if (followedCreatorCount >= follows.length) return
    followedLoadingMore = true
    try {
      followedCreatorCount = Math.min(
        follows.length,
        followedCreatorCount + FOLLOWED_RAIL_CREATOR_STEP,
      )
      followedShown += RAIL_STEP
      await renderFollowedRail()
    } finally {
      followedLoadingMore = false
    }
  }

  function renderDiscover(): void {
    if (discoverMode !== 'fresh') {
      renderFeed(discoverMode)
      return
    }
    const cards = freshCards()
    if (!cards.length) {
      discoverBody.replaceChildren(
        renderEmptyState(
          'sparkle',
          'Nothing fresh right now',
          'New Datacat uploads appear here. Pull to refresh or check Browse.',
        ),
      )
      return
    }
    discoverBody.replaceChildren(
      renderCardGrid(cards, hooks.openCharacter),
      freshMoreStatus,
      freshSentinel,
    )
    wireFreshObserver()
  }

  async function loadFresh(reset: boolean): Promise<void> {
    if (reset) {
      freshState.loading = true
      freshState.loadingMore = false
      freshSerial += 1
    } else {
      if (
        freshState.loading ||
        freshState.loadingMore ||
        (!freshState.paging.last24h.hasMore &&
          !freshState.paging.thisWeek.hasMore)
      ) {
        return
      }
      freshState.loadingMore = true
      freshMoreStatus.hidden = false
      freshMoreStatus.textContent = 'Loading more…'
    }
    const serial = freshSerial
    const reqAbort = reset
      ? (freshAbort = ctx.childSignal(freshAbort))
      : freshAbort ?? (freshAbort = ctx.childSignal(null))
    if (reset) {
      if (discoverMode === 'fresh') {
        discoverBody.replaceChildren(renderSkeletonGrid(6))
      }
      freshState.last24h = []
      freshState.thisWeek = []
      freshState.paging = {
        last24h: { ...EMPTY_PAGING },
        thisWeek: { ...EMPTY_PAGING },
      }
    }
    try {
      const page = await fetchFreshPage(ctx.client, {
        offset24: reset ? 0 : freshState.paging.last24h.nextOffset,
        offsetWeek: reset ? 0 : freshState.paging.thisWeek.nextOffset,
        signal: reqAbort.signal,
      })
      if (serial !== freshSerial || reqAbort.signal.aborted) return
      ctx.characterCache.rememberMany([
        ...page.windows.last24h,
        ...page.windows.thisWeek,
      ])
      freshState.last24h = capById(
        reset
          ? page.windows.last24h
          : appendUniqueById(freshState.last24h, page.windows.last24h),
      )
      freshState.thisWeek = capById(
        reset
          ? page.windows.thisWeek
          : appendUniqueById(freshState.thisWeek, page.windows.thisWeek),
      )
      freshState.paging = page.paging
      renderAffinityRail()
      void renderFollowedRail()
      if (discoverMode === 'fresh') renderDiscover()
    } catch (error) {
      if (
        reqAbort.signal.aborted ||
        serial !== freshSerial ||
        discoverMode !== 'fresh'
      ) {
        return
      }
      if (
        reset ||
        freshState.last24h.length + freshState.thisWeek.length === 0
      ) {
        discoverBody.replaceChildren(
          h('div', {
            class: 'ss-error',
            text:
              error instanceof Error
                ? error.message
                : 'Could not load Fresh feed',
          }),
        )
      } else {
        freshMoreStatus.hidden = false
        freshMoreStatus.textContent =
          error instanceof Error ? error.message : 'Could not load more'
      }
      ctx.setStatus('Fresh failed', true)
    } finally {
      if (serial === freshSerial) {
        freshState.loading = false
        freshState.loadingMore = false
      }
      if (
        !freshMoreStatus.textContent ||
        freshMoreStatus.textContent === 'Loading more…'
      ) {
        freshMoreStatus.hidden = true
        freshMoreStatus.textContent = ''
      }
    }
  }

  async function show(forceReload: boolean): Promise<void> {
    if (discoverMode !== 'fresh') {
      renderAffinityRail()
      void renderFollowedRail()
      const feed = feedState[discoverMode]
      if (forceReload || !feed.characters.length) {
        await loadFeed(discoverMode, true)
      } else {
        renderDiscover()
      }
      return
    }
    const hasFresh =
      freshState.last24h.length + freshState.thisWeek.length > 0
    if (forceReload || !hasFresh) {
      await loadFresh(true)
    } else {
      renderAffinityRail()
      void renderFollowedRail()
      renderDiscover()
    }
  }

  function renderActive(): void {
    if (discoverMode === 'fresh') renderDiscover()
    else renderFeed(discoverMode)
  }

  function clearInactiveFeeds(): void {
    for (const mode of Object.keys(feedState) as FeedMode[]) {
      if (mode === discoverMode) continue
      feedState[mode].characters = []
      feedState[mode].grid = null
    }
  }

  return {
    show,
    loadFresh,
    renderActive,
    renderAffinityRail,
    renderFollowedRail,
    clearInactiveFeeds,
    destroy: () => {
      stopFreshObserver?.()
      stopFreshObserver = null
      destroyAffinityRail()
      destroyFollowedRailHandle()
    },
  }
}

export type DiscoverView = ReturnType<typeof createDiscoverView>
