import {
  DEFAULT_FILTERS,
  activeFilterCount,
  applyClientFilters,
  cloneFilters,
  needsClientFilter,
} from '../../shared/catalog-filters'
import type { CatalogCharacter } from '../../shared/character'
import { isFollowing } from '../../shared/followed-creators'
import { filterOutImported, importedIdSet } from '../../shared/import-index'
import { appendUniqueById } from '../../shared/list'
import type { Playlist } from '../../shared/playlists'
import {
  fetchCatalogPage,
  fetchCreatorBootstrap,
  fetchCreatorCharacters,
  fetchCreatorDirectoryPage,
  fetchTagsPage,
  searchCreators,
  type CreatorProfile,
  type CreatorSearchHit,
} from '../api/catalog'
import {
  appendCards,
  renderCardGrid,
  renderSkeletonGrid,
} from '../components/card-grid'
import { filterSummary, openFilterSheet } from '../components/filter-sheet'
import { mountHuntStack, type HuntStack } from '../components/hunt-stack'
import { h } from '../dom'
import { icon } from '../icons'
import { observeLoadMore } from '../infinite-scroll'
import { capById } from '../state/character-cache'
import {
  EMPTY_PAGING,
  MAX_FILTER_PAGES,
  PAGE_TARGET,
  type ShellContext,
} from '../state/shell-context'
import { renderEmptyState } from './empty-state'
import { listRow, modeRow, rowAction } from './list-row'

type BrowseScope = 'characters' | 'creators'
type BrowseViewMode = 'grid' | 'hunt'

type FollowedBrowseCursor = {
  ref: string
  offset: number
  hasMore: boolean
}

const HUNT_SEEN_CAP = 500

export function createBrowseView(opts: {
  ctx: ShellContext
  panel: HTMLElement
  hooks: {
    openCharacter: (character: CatalogCharacter) => void
    closeDetail: () => void
    saveToPlaylist: (
      playlistId: string,
      character: CatalogCharacter,
    ) => Promise<Playlist | null>
    toggleFollow: (
      ref: string,
      name: string,
      shouldFollow: boolean,
    ) => Promise<void>
    renderFollowedRail: () => Promise<void>
    renderCollectionsIfActive: () => void
  }
}) {
  const { ctx, panel, hooks } = opts

  let filters = cloneFilters(DEFAULT_FILTERS)
  let filterUi: { destroy: () => void } | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  let browseSerial = 0
  let stopBrowseObserver: (() => void) | null = null
  let browseAbort: AbortController | null = null
  let huntLoadCooldownUntil = 0
  let browseScope: BrowseScope = 'characters'
  let browseView: BrowseViewMode = 'grid'
  let browseHunt: HuntStack | null = null
  let browseGrid: HTMLElement | null = null

  const huntSeen = new Set<string>()
  const browseState = {
    characters: [] as CatalogCharacter[],
    paging: { ...EMPTY_PAGING },
    loading: false,
    loadingMore: false,
  }
  let followedBrowseCursors: FollowedBrowseCursor[] = []

  let creatorHits: CreatorSearchHit[] = []
  let creatorSearchSerial = 0
  let creatorDirectory: CreatorSearchHit[] = []
  let creatorDirectoryPaging = { ...EMPTY_PAGING }
  let creatorDirectoryLoading = false
  let creatorDirectoryLoadingMore = false
  let creatorDirectorySerial = 0
  let stopCreatorBrowseObserver: (() => void) | null = null

  let creatorSerial = 0
  let stopCreatorObserver: (() => void) | null = null
  let creatorGrid: HTMLElement | null = null
  const creatorState = {
    active: false,
    profile: null as CreatorProfile | null,
    characters: [] as CatalogCharacter[],
    paging: { ...EMPTY_PAGING },
    loading: false,
    loadingMore: false,
  }

  const browseSentinel = h('div', { class: 'ss-sentinel', 'aria-hidden': 'true' })
  const browseMoreStatus = h('div', { class: 'ss-load-more', hidden: true })
  const creatorBrowseSentinel = h('div', {
    class: 'ss-sentinel',
    'aria-hidden': 'true',
  })
  const creatorBrowseMoreStatus = h('div', {
    class: 'ss-load-more',
    hidden: true,
  })
  const creatorSentinel = h('div', { class: 'ss-sentinel', 'aria-hidden': 'true' })
  const creatorMoreStatus = h('div', { class: 'ss-load-more', hidden: true })

  const filterBtn = h('button', {
    class: 'ss-filter-btn',
    type: 'button',
    title: 'Filters',
  })
  const filterCount = h('span', { class: 'ss-filter-count', hidden: true })
  filterBtn.append(
    icon('filter', 16),
    h('span', { text: 'Filters' }),
    filterCount,
  )
  filterBtn.addEventListener('click', () => openFilters())

  const browseScopeRow = modeRow<BrowseScope>(
    [
      { id: 'characters', label: 'Characters' },
      { id: 'creators', label: 'Creators' },
    ],
    browseScope,
    (scope) => {
      browseScope = scope
      syncBrowseChrome()
      if (browseScope === 'creators') {
        browseHunt?.destroy()
        browseHunt = null
        void loadCreatorBrowse(true)
      } else {
        void loadBrowse(true)
      }
    },
  )

  const browseViewRow = modeRow<BrowseViewMode>(
    [
      { id: 'grid', label: 'Grid' },
      { id: 'hunt', label: 'Hunt' },
    ],
    browseView,
    (view) => {
      browseView = view
      renderBrowse()
    },
  )

  const search = h('input', {
    class: 'ss-search',
    type: 'search',
    placeholder: 'Search characters…',
    enterkeyhint: 'search',
  }) as HTMLInputElement
  const searchRow = h('div', { class: 'ss-search-row' }, [
    h('label', { class: 'ss-search-wrap' }, [icon('search', 16), search]),
    filterBtn,
  ])
  const filterBar = h('div', { class: 'ss-filter-bar', hidden: true })
  const browseBody = h('div', { class: 'ss-browse-body' })
  panel.append(browseScopeRow, searchRow, browseViewRow, filterBar, browseBody)

  search.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      if (browseScope === 'creators') void loadCreatorBrowse(true)
      else void loadBrowse(true)
    }, 300)
  })

  function updateFilterBar(): void {
    const count = activeFilterCount(filters)
    filterBtn.dataset.active = count > 0 ? 'true' : 'false'
    filterCount.hidden = count === 0
    filterCount.textContent = String(count)
    if (!count) {
      filterBar.hidden = true
      filterBar.replaceChildren()
      return
    }
    filterBar.hidden = false
    const clear = h('button', {
      class: 'ss-link-btn',
      type: 'button',
      text: 'Clear all',
    })
    clear.addEventListener('click', () => {
      filters = cloneFilters(DEFAULT_FILTERS)
      updateFilterBar()
      void loadBrowse(true)
    })
    filterBar.replaceChildren(
      h('span', {
        class: 'ss-filter-summary',
        text: filterSummary(filters),
      }),
      clear,
    )
  }

  function syncBrowseChrome(): void {
    const creators = browseScope === 'creators'
    search.placeholder = creators
      ? 'Search creators, or browse popular ones below…'
      : 'Search characters…'
    filterBtn.hidden = creators
    browseViewRow.hidden = creators
    if (creators) filterBar.hidden = true
    else updateFilterBar()
  }
  syncBrowseChrome()

  function openFilters(): void {
    if (browseScope === 'creators') return
    filterUi?.destroy()
    filterUi = openFilterSheet({
      host: ctx.root,
      filters,
      tags: ctx.getKnownTags(),
      userStore: ctx.userStore,
      signal: ctx.signal,
      onClose: () => {
        filterUi = null
      },
      onApply: (next) => {
        filters = cloneFilters(next)
        updateFilterBar()
        creatorState.active = false
        creatorState.profile = null
        creatorState.characters = []
        ctx.activateTab('browse', { skipLoad: true })
        void loadBrowse(true)
      },
      onLoadTags: async (query) => {
        const page = await fetchTagsPage(ctx.client, {
          search: query,
          signal: ctx.signal,
        })
        ctx.setKnownTags(page.tags)
        return page.tags
      },
    })
  }

  function wireBrowseObserver(): void {
    stopBrowseObserver?.()
    stopBrowseObserver = null
    if (!browseState.paging.hasMore) return
    stopBrowseObserver = observeLoadMore({
      root: ctx.content,
      sentinel: browseSentinel,
      onLoadMore: () => {
        void loadBrowse(false)
      },
    })
  }

  function wireCreatorObserver(): void {
    stopCreatorObserver?.()
    stopCreatorObserver = null
    if (!creatorState.paging.hasMore) return
    stopCreatorObserver = observeLoadMore({
      root: ctx.content,
      sentinel: creatorSentinel,
      onLoadMore: () => {
        void loadCreatorMore()
      },
    })
  }

  function huntDeck(rows: CatalogCharacter[]): CatalogCharacter[] {
    const saved = new Set(
      ctx.getPlaylists().flatMap((playlist) => playlist.characterIds),
    )
    const imported = importedIdSet(ctx.getImports())
    return rows.filter(
      (row) =>
        !huntSeen.has(row.id) && !saved.has(row.id) && !imported.has(row.id),
    )
  }

  function mountBrowseHunt(): HuntStack {
    return mountHuntStack({
      characters: huntDeck(browseState.characters),
      hasMore: browseState.paging.hasMore,
      emptyText:
        activeFilterCount(filters) || search.value.trim()
          ? 'You’ve seen every match. Loosen your filters for more.'
          : 'You’ve seen every card here.',
      enrich: async (id) => ctx.characterCache.getOrFetch(id, ctx.signal),
      onNearEnd: () => {
        if (Date.now() < huntLoadCooldownUntil) return
        setTimeout(() => void loadBrowse(false), 0)
      },
      onAction: (action, character) => {
        if (action === 'preview') {
          hooks.openCharacter(character)
          return
        }
        huntSeen.add(character.id)
        if (huntSeen.size > HUNT_SEEN_CAP) {
          const oldest = huntSeen.values().next().value
          if (oldest) huntSeen.delete(oldest)
        }
        if (action !== 'save') return
        const playlists = ctx.getPlaylists()
        const target =
          playlists.find((row) => row.id === 'starter_saved') ?? playlists[0]
        if (!target) return
        ctx.runTask(
          hooks.saveToPlaylist(target.id, character).then(() => {
            ctx.setStatus(`Saved to ${target.name} · ${character.name}`)
          }),
        )
      },
    })
  }

  function creatorBrowseRows(): CreatorSearchHit[] {
    return search.value.trim() ? creatorHits : creatorDirectory
  }

  function wireCreatorBrowseObserver(): void {
    stopCreatorBrowseObserver?.()
    stopCreatorBrowseObserver = null
    if (search.value.trim() || !creatorDirectoryPaging.hasMore) return
    stopCreatorBrowseObserver = observeLoadMore({
      root: ctx.content,
      sentinel: creatorBrowseSentinel,
      onLoadMore: () => {
        if (browseScope !== 'creators' || search.value.trim()) return
        void loadCreatorDirectory(false)
      },
    })
  }

  function renderCreatorBrowse(): void {
    searchRow.hidden = false
    browseScopeRow.hidden = false
    browseViewRow.hidden = true
    filterBar.hidden = true
    browseHunt?.destroy()
    browseHunt = null
    browseGrid = null
    stopBrowseObserver?.()
    stopBrowseObserver = null
    const query = search.value.trim()
    const rows = creatorBrowseRows()
    if (!rows.length) {
      stopCreatorBrowseObserver?.()
      stopCreatorBrowseObserver = null
      browseBody.replaceChildren(
        renderEmptyState(
          'search',
          query ? 'No creators found' : 'No creators yet',
          query
            ? 'Try another name or exact @handle.'
            : 'Pull to refresh, or search by name / @handle.',
        ),
      )
      ctx.setStatus(query ? 'No creators' : 'Creators')
      return
    }
    const follows = ctx.getFollows()
    const list = h('div', { class: 'ss-list' })
    for (const creator of rows) {
      const following = isFollowing(follows, creator.ref)
      const sample =
        creator.sampleCount > 1 ? ` · ${creator.sampleCount}+ cards` : ''
      list.append(
        listRow({
          thumb: h('div', {
            class: 'ss-creator-avatar',
            text: creator.name.slice(0, 1).toUpperCase(),
          }),
          title: creator.name,
          sub: `@${creator.ref}${sample}`,
          onOpen: () => {
            void openCreator(creator.ref, creator.name)
          },
          actions: [
            rowAction(
              following ? 'heart' : 'plus',
              following
                ? `Unfollow ${creator.name}`
                : `Follow ${creator.name}`,
              () => {
                ctx.runTask(
                  hooks
                    .toggleFollow(creator.ref, creator.name, !following)
                    .then(() => {
                      renderCreatorBrowse()
                      void hooks.renderFollowedRail()
                      ctx.setStatus(
                        following
                          ? `Removed ${creator.name} from follows`
                          : `Saved follow · ${creator.name}`,
                      )
                    }),
                )
              },
            ),
          ],
        }),
      )
    }
    if (!query && creatorDirectoryPaging.hasMore) {
      browseBody.replaceChildren(
        list,
        creatorBrowseMoreStatus,
        creatorBrowseSentinel,
      )
      wireCreatorBrowseObserver()
    } else {
      stopCreatorBrowseObserver?.()
      stopCreatorBrowseObserver = null
      browseBody.replaceChildren(list)
    }
    ctx.setStatus(
      query
        ? `${rows.length} creators`
        : `Creators · ${rows.length}${creatorDirectoryPaging.hasMore ? '+' : ''}`,
    )
  }

  async function loadCreatorBrowse(reset: boolean): Promise<void> {
    const query = search.value.trim()
    if (query) {
      stopCreatorBrowseObserver?.()
      stopCreatorBrowseObserver = null
      await loadCreatorSearch()
      return
    }
    await loadCreatorDirectory(reset)
  }

  async function loadCreatorSearch(): Promise<void> {
    const query = search.value.trim()
    const serial = ++creatorSearchSerial
    if (!query) {
      creatorHits = []
      await loadCreatorDirectory(true)
      return
    }
    browseBody.replaceChildren(renderSkeletonGrid(4))
    try {
      const hits = await searchCreators(ctx.client, query, ctx.signal)
      if (serial !== creatorSearchSerial || ctx.signal.aborted) return
      creatorHits = hits
      renderCreatorBrowse()
    } catch (error) {
      if (serial !== creatorSearchSerial || ctx.signal.aborted) return
      browseBody.replaceChildren(
        h('div', {
          class: 'ss-error',
          text:
            error instanceof Error
              ? error.message
              : 'Could not search creators',
        }),
      )
      ctx.setStatus('Creator search failed', true)
    }
  }

  async function loadCreatorDirectory(reset: boolean): Promise<void> {
    if (reset) {
      if (creatorDirectoryLoading) return
      creatorDirectoryLoading = true
      creatorDirectoryLoadingMore = false
      creatorDirectorySerial += 1
      creatorDirectory = []
      creatorDirectoryPaging = { ...EMPTY_PAGING }
      browseBody.replaceChildren(renderSkeletonGrid(4))
    } else {
      if (
        creatorDirectoryLoading ||
        creatorDirectoryLoadingMore ||
        !creatorDirectoryPaging.hasMore
      ) {
        return
      }
      creatorDirectoryLoadingMore = true
      creatorBrowseMoreStatus.hidden = false
      creatorBrowseMoreStatus.textContent = 'Loading more…'
    }
    const serial = creatorDirectorySerial
    try {
      const known = new Set(creatorDirectory.map((row) => row.ref))
      const collected: CreatorSearchHit[] = []
      let offset = reset ? 0 : creatorDirectoryPaging.nextOffset
      let paging = { ...creatorDirectoryPaging }
      let pages = 0
      while (pages < MAX_FILTER_PAGES) {
        const page = await fetchCreatorDirectoryPage(ctx.client, {
          offset,
          sort: 'chat_count',
          knownRefs: known,
          signal: ctx.signal,
        })
        if (serial !== creatorDirectorySerial || ctx.signal.aborted) return
        pages += 1
        for (const hit of page.creators) {
          if (known.has(hit.ref)) continue
          known.add(hit.ref)
          collected.push(hit)
        }
        paging = page.paging
        offset = page.paging.nextOffset
        if (!page.paging.hasMore) break
        if (collected.length >= 16) break
      }
      creatorDirectory = reset
        ? collected
        : [...creatorDirectory, ...collected]
      creatorDirectoryPaging = paging
      if (browseScope !== 'creators' || search.value.trim()) return
      renderCreatorBrowse()
      ctx.setStatus(
        `Creators · ${creatorDirectory.length}${paging.hasMore ? '+' : ''}`,
      )
    } catch (error) {
      if (serial !== creatorDirectorySerial || ctx.signal.aborted) return
      if (!creatorDirectory.length) {
        browseBody.replaceChildren(
          h('div', {
            class: 'ss-error',
            text:
              error instanceof Error
                ? error.message
                : 'Could not load creators',
          }),
        )
      } else {
        creatorBrowseMoreStatus.hidden = false
        creatorBrowseMoreStatus.textContent =
          error instanceof Error ? error.message : 'Could not load more'
      }
      ctx.setStatus('Creator browse failed', true)
    } finally {
      creatorDirectoryLoading = false
      creatorDirectoryLoadingMore = false
      if (creatorBrowseMoreStatus.textContent === 'Loading more…') {
        creatorBrowseMoreStatus.hidden = true
        creatorBrowseMoreStatus.textContent = ''
      }
    }
  }

  function renderCreator(): void {
    if (!creatorState.profile) {
      creatorState.active = false
      renderBrowse()
      return
    }
    searchRow.hidden = true
    browseScopeRow.hidden = true
    browseViewRow.hidden = true
    filterBar.hidden = true
    browseHunt?.destroy()
    browseHunt = null
    const back = h('button', { class: 'ss-back-link', type: 'button' }, [
      icon('back', 16),
      'Browse',
    ])
    back.addEventListener('click', () => {
      creatorState.active = false
      creatorState.profile = null
      creatorState.characters = []
      stopCreatorObserver?.()
      stopCreatorObserver = null
      syncBrowseChrome()
      renderBrowse()
    })
    const name = creatorState.profile.name
    const ref = creatorState.profile.ref
    const following = isFollowing(ctx.getFollows(), ref)
    const followBtn = h('button', {
      class: following ? 'ss-btn ss-btn-secondary' : 'ss-btn ss-btn-primary',
      type: 'button',
      text: following ? 'Following' : 'Follow',
    })
    followBtn.addEventListener('click', () => {
      ctx.runTask(
        (async () => {
          await hooks.toggleFollow(ref, name, !following)
          ctx.setStatus(
            following
              ? `Removed ${name} from follows`
              : `Saved follow · ${name}`,
          )
          renderCreator()
          void hooks.renderFollowedRail()
          hooks.renderCollectionsIfActive()
        })(),
      )
    })
    const banner = h('div', { class: 'ss-creator-banner' }, [
      back,
      h('div', { class: 'ss-detail-head' }, [
        h('div', {
          class: 'ss-creator-avatar',
          text: name.slice(0, 1).toUpperCase(),
        }),
        h('div', { class: 'ss-detail-head-text' }, [
          h('h2', { class: 'ss-detail-head-title', text: name }),
          h('div', {
            class: 'ss-row-sub',
            text: creatorState.loading
              ? 'Loading characters…'
              : `${creatorState.characters.length}${creatorState.paging.hasMore ? '+' : ''} characters`,
          }),
        ]),
        followBtn,
      ]),
    ])
    if (creatorState.loading) {
      browseBody.replaceChildren(banner, renderSkeletonGrid(6))
      return
    }
    if (!creatorState.characters.length) {
      browseBody.replaceChildren(
        banner,
        renderEmptyState(
          'search',
          'No characters yet',
          'This creator has no public characters on Datacat.',
        ),
      )
      return
    }
    creatorGrid = renderCardGrid(creatorState.characters, hooks.openCharacter)
    browseBody.replaceChildren(
      banner,
      creatorGrid,
      creatorMoreStatus,
      creatorSentinel,
    )
    wireCreatorObserver()
  }

  async function openCreator(ref: string, nameHint = ''): Promise<void> {
    const cleaned = ref.trim().toLowerCase()
    if (!cleaned) return
    hooks.closeDetail()
    creatorSerial += 1
    const serial = creatorSerial
    creatorState.active = true
    creatorState.loading = true
    creatorState.profile = { ref: cleaned, name: nameHint || cleaned }
    creatorState.characters = []
    creatorState.paging = { ...EMPTY_PAGING }
    ctx.activateTab('browse', { skipLoad: true })
    renderCreator()
    try {
      const page = await fetchCreatorBootstrap(ctx.client, cleaned, ctx.signal)
      if (serial !== creatorSerial || ctx.signal.aborted) return
      creatorState.profile = page.creator
      creatorState.characters = page.characters
      creatorState.paging = page.paging
      creatorState.loading = false
      renderCreator()
      ctx.setStatus(
        `${page.creator.name} · ${creatorState.characters.length} cards`,
      )
    } catch (error) {
      if (ctx.signal.aborted || serial !== creatorSerial) return
      creatorState.active = false
      creatorState.profile = null
      creatorState.characters = []
      syncBrowseChrome()
      browseBody.replaceChildren(
        h('div', {
          class: 'ss-error',
          text:
            error instanceof Error ? error.message : 'Could not load creator',
        }),
      )
      ctx.setStatus('Creator failed', true)
    } finally {
      if (serial === creatorSerial) creatorState.loading = false
    }
  }

  async function loadCreatorMore(): Promise<void> {
    if (
      !creatorState.active ||
      !creatorState.profile ||
      creatorState.loading ||
      creatorState.loadingMore ||
      !creatorState.paging.hasMore
    ) {
      return
    }
    creatorState.loadingMore = true
    creatorMoreStatus.hidden = false
    creatorMoreStatus.textContent = 'Loading more…'
    const serial = creatorSerial
    try {
      const page = await fetchCreatorCharacters(ctx.client, {
        creatorRef: creatorState.profile.ref,
        offset: creatorState.paging.nextOffset,
        signal: ctx.signal,
      })
      if (serial !== creatorSerial || ctx.signal.aborted) return
      const next = appendUniqueById(creatorState.characters, page.characters)
      const added = next.length - creatorState.characters.length
      creatorState.characters = next
      creatorState.paging = page.paging
      if (creatorGrid && added > 0) {
        appendCards(
          creatorGrid,
          next.slice(next.length - added),
          hooks.openCharacter,
        )
      } else {
        renderCreator()
      }
      if (!creatorState.paging.hasMore) {
        stopCreatorObserver?.()
        stopCreatorObserver = null
      }
      ctx.setStatus(
        `${creatorState.profile.name} · ${creatorState.characters.length} cards`,
      )
    } catch (error) {
      if (ctx.signal.aborted) return
      creatorMoreStatus.hidden = false
      creatorMoreStatus.textContent =
        error instanceof Error ? error.message : 'Could not load more'
    } finally {
      creatorState.loadingMore = false
      if (
        !creatorMoreStatus.textContent ||
        creatorMoreStatus.textContent === 'Loading more…'
      ) {
        creatorMoreStatus.hidden = true
        creatorMoreStatus.textContent = ''
      }
    }
  }

  function renderBrowse(): void {
    if (creatorState.active) {
      renderCreator()
      return
    }
    if (browseScope === 'creators') {
      renderCreatorBrowse()
      return
    }
    searchRow.hidden = false
    browseScopeRow.hidden = false
    browseViewRow.hidden = false
    const visible = filters.followedCreatorsOnly
      ? browseState.characters
      : ctx.withoutImported(browseState.characters)
    if (browseView === 'hunt' && visible.length) {
      browseGrid = null
      stopBrowseObserver?.()
      stopBrowseObserver = null
      const deck = huntDeck(browseState.characters)
      if (browseHunt) {
        browseHunt.sync(deck, browseState.paging.hasMore)
        if (browseHunt.el.parentElement !== browseBody) {
          browseBody.replaceChildren(browseHunt.el)
        }
      } else {
        browseHunt = mountBrowseHunt()
        browseBody.replaceChildren(browseHunt.el)
      }
      return
    }
    browseHunt?.destroy()
    browseHunt = null
    if (!visible.length) {
      browseGrid = null
      browseBody.replaceChildren(
        renderEmptyState(
          'search',
          'No matches',
          filters.followedCreatorsOnly
            ? ctx.getFollows().length
              ? 'No cards from your followed creators match these filters.'
              : 'Follow creators in Shelf, then try again.'
            : activeFilterCount(filters)
              ? 'Try loosening your filters or a different search.'
              : 'Try a different search.',
        ),
      )
      return
    }
    browseGrid = renderCardGrid(visible, hooks.openCharacter)
    browseBody.replaceChildren(browseGrid, browseMoreStatus, browseSentinel)
    wireBrowseObserver()
  }

  async function loadBrowse(reset: boolean): Promise<void> {
    if (reset) {
      browseState.loading = true
      browseState.loadingMore = false
      browseSerial += 1
      huntLoadCooldownUntil = 0
    } else {
      if (
        browseState.loading ||
        browseState.loadingMore ||
        !browseState.paging.hasMore
      ) {
        return
      }
      browseState.loadingMore = true
      browseMoreStatus.hidden = false
      browseMoreStatus.textContent = 'Loading more…'
    }
    const serial = browseSerial
    const reqAbort = reset
      ? (browseAbort = ctx.childSignal(browseAbort))
      : browseAbort ?? (browseAbort = ctx.childSignal(null))
    if (reset) {
      browseBody.replaceChildren(renderSkeletonGrid(6))
      browseState.characters = []
      browseState.paging = { ...EMPTY_PAGING }
      browseGrid = null
    }
    try {
      const follows = ctx.getFollows()
      if (filters.followedCreatorsOnly && !follows.length) {
        followedBrowseCursors = []
        browseState.characters = []
        browseState.paging = { ...EMPTY_PAGING }
        browseState.loading = false
        browseState.loadingMore = false
        if (serial !== browseSerial || reqAbort.signal.aborted) return
        renderBrowse()
        return
      }
      const collected: CatalogCharacter[] = []
      let paging = { ...browseState.paging }
      const imported = importedIdSet(ctx.getImports())
      const searchValue = search.value.trim()

      if (filters.followedCreatorsOnly) {
        const clientFilters = { ...filters, followedCreatorsOnly: false }
        const searchNeedle = searchValue.toLowerCase()
        const refine = (rows: CatalogCharacter[]): CatalogCharacter[] => {
          let next = applyClientFilters(rows, clientFilters)
          if (searchNeedle) {
            next = next.filter((character) => {
              const hay =
                `${character.name} ${character.description} ${character.tags.join(' ')} ${character.creatorName}`.toLowerCase()
              return hay.includes(searchNeedle)
            })
          }
          return next
        }
        if (reset) {
          const refs = follows
            .map((creator) => creator.ref.trim().toLowerCase())
            .filter(Boolean)
          const pages = await Promise.all(
            refs.map(async (ref) => {
              try {
                const page = await fetchCreatorBootstrap(
                  ctx.client,
                  ref,
                  reqAbort.signal,
                )
                return {
                  ref,
                  characters: page.characters,
                  paging: page.paging,
                }
              } catch {
                return {
                  ref,
                  characters: [] as CatalogCharacter[],
                  paging: { ...EMPTY_PAGING },
                }
              }
            }),
          )
          if (serial !== browseSerial || reqAbort.signal.aborted) return
          followedBrowseCursors = pages.map((page) => ({
            ref: page.ref,
            offset: page.paging.nextOffset,
            hasMore: page.paging.hasMore,
          }))
          collected.push(
            ...refine(
              appendUniqueById(
                [],
                pages.flatMap((page) => page.characters),
              ),
            ),
          )
        } else {
          const pending = followedBrowseCursors.filter(
            (cursor) => cursor.hasMore,
          )
          const batches = await Promise.all(
            pending.map(async (cursor) => {
              try {
                const page = await fetchCreatorCharacters(ctx.client, {
                  creatorRef: cursor.ref,
                  offset: cursor.offset,
                  signal: reqAbort.signal,
                })
                cursor.offset = page.paging.nextOffset
                cursor.hasMore = page.paging.hasMore
                return page.characters
              } catch {
                cursor.hasMore = false
                return [] as CatalogCharacter[]
              }
            }),
          )
          if (serial !== browseSerial || reqAbort.signal.aborted) return
          collected.push(...refine(appendUniqueById([], batches.flat())))
        }
        paging = {
          hasMore: followedBrowseCursors.some((cursor) => cursor.hasMore),
          nextOffset: 0,
        }
      } else {
        followedBrowseCursors = []
        let offset = reset ? 0 : browseState.paging.nextOffset
        let pages = 0
        const followedRefs = new Set(
          follows
            .map((creator) => creator.ref.trim().toLowerCase())
            .filter(Boolean),
        )
        const followedNames = new Set(
          follows
            .map((creator) => creator.name.trim().toLowerCase())
            .filter(Boolean),
        )
        const wantMore = needsClientFilter(filters) || imported.size > 0
        while (pages < MAX_FILTER_PAGES) {
          const page = await fetchCatalogPage(ctx.client, {
            offset,
            search: searchValue,
            sort: filters.sort,
            tagIds: filters.tagIds,
            signal: reqAbort.signal,
          })
          if (serial !== browseSerial || reqAbort.signal.aborted) return
          pages += 1
          const kept = filterOutImported(
            applyClientFilters(page.characters, filters, {
              followedRefs,
              followedNames,
            }),
            imported,
          )
          collected.push(...kept)
          paging = page.paging
          offset = page.paging.nextOffset
          if (!page.paging.hasMore) break
          if (!wantMore) break
          if (collected.length >= PAGE_TARGET) break
        }
      }
      const nextRows = collected
      ctx.characterCache.rememberMany(nextRows)
      const next = capById(
        reset ? nextRows : appendUniqueById(browseState.characters, nextRows),
      )
      const added = next.length - browseState.characters.length
      browseState.characters = next
      browseState.paging = paging
      if (!reset && browseHunt) {
        browseHunt.append(
          huntDeck(next.slice(next.length - added)),
          paging.hasMore,
        )
      } else if (reset || !browseGrid) {
        renderBrowse()
      } else if (added > 0) {
        appendCards(
          browseGrid,
          next.slice(next.length - added),
          hooks.openCharacter,
        )
        if (!browseState.paging.hasMore) {
          stopBrowseObserver?.()
          stopBrowseObserver = null
          browseSentinel.remove()
        }
      } else if (!browseState.paging.hasMore) {
        stopBrowseObserver?.()
        stopBrowseObserver = null
      }
    } catch (error) {
      if (reqAbort.signal.aborted || serial !== browseSerial) return
      huntLoadCooldownUntil = Date.now() + 8000
      if (reset || browseState.characters.length === 0) {
        browseBody.replaceChildren(
          h('div', {
            class: 'ss-error',
            text:
              error instanceof Error
                ? error.message
                : 'Could not load catalog',
          }),
        )
      } else {
        browseMoreStatus.hidden = false
        browseMoreStatus.textContent =
          error instanceof Error ? error.message : 'Could not load more'
      }
      ctx.setStatus(
        error instanceof Error ? error.message : 'Catalog failed',
        true,
      )
    } finally {
      if (serial === browseSerial) {
        browseState.loading = false
        browseState.loadingMore = false
      }
      if (
        !browseMoreStatus.textContent ||
        browseMoreStatus.textContent === 'Loading more…'
      ) {
        browseMoreStatus.hidden = true
        browseMoreStatus.textContent = ''
      }
    }
  }

  async function show(forceReload: boolean): Promise<void> {
    syncBrowseChrome()
    if (creatorState.active) {
      if (forceReload && creatorState.profile) {
        await openCreator(creatorState.profile.ref, creatorState.profile.name)
      } else {
        renderCreator()
      }
      return
    }
    if (browseScope === 'creators') {
      if (forceReload || search.value.trim() || !creatorDirectory.length) {
        await loadCreatorBrowse(true)
      } else {
        renderCreatorBrowse()
      }
      return
    }
    if (forceReload || browseState.characters.length === 0) {
      await loadBrowse(true)
    } else {
      renderBrowse()
    }
  }

  return {
    show,
    loadBrowse,
    render: renderBrowse,
    openCreator,
    deactivateCreator: () => {
      creatorState.active = false
    },
    updateFilterBar,
    shouldReloadOnFollowsChange: () =>
      filters.followedCreatorsOnly &&
      ctx.getActiveTab() === 'browse' &&
      browseScope === 'characters' &&
      !creatorState.active,
    destroy: () => {
      if (searchTimer) clearTimeout(searchTimer)
      stopBrowseObserver?.()
      stopBrowseObserver = null
      stopCreatorObserver?.()
      stopCreatorObserver = null
      stopCreatorBrowseObserver?.()
      stopCreatorBrowseObserver = null
      filterUi?.destroy()
      filterUi = null
      browseHunt?.destroy()
      browseHunt = null
    },
  }
}

export type BrowseView = ReturnType<typeof createBrowseView>
