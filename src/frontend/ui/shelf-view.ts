import type { CatalogCharacter } from '../../shared/character'
import { unlinkSyncedPlaylist } from '../../shared/collection-sync'
import {
  addToPlaylist,
  characterFromPlaylistCard,
  createPlaylist,
  defaultPlaylists,
  deletePlaylist,
  removeFromPlaylist,
  type Playlist,
} from '../../shared/playlists'
import {
  addIgnoredRemoteId,
  removeIgnoredRemoteIds,
} from '../../shared/preferences'
import {
  addCollectionItemRemote,
  deleteSyncedCollectionRemote,
  enableCollectionSync,
  removeCollectionItemRemote,
  renameSyncedCollection,
} from '../api/collections-remote'
import type { DetailSheet } from '../components/detail-sheet'
import { h } from '../dom'
import { icon } from '../icons'
import { isLoggedIn, sessionCapabilities } from '../state/account-session'
import type { ShellContext } from '../state/shell-context'
import {
  creatorNameKnown,
  shortCreatorRef,
  type LibrarySyncController,
} from '../sync/library-sync-controller'
import { accountHealth } from './account-page'
import { renderEmptyState } from './empty-state'
import { glyph } from './glyphs'
import { listRow, rowAction, rowThumb } from './list-row'
import {
  openConfirmSheet,
  openCreateCollectionSheet,
  openOptionSheet,
  openPromptSheet,
} from './pickers'

const NEW_COLLECTION_CHOICE = '__new_collection__'

function renderShelfSection(
  title: string,
  count: number,
  body: HTMLElement,
  aside: HTMLElement | null,
): HTMLElement {
  const head = h('div', { class: 'ss-shelf-head' }, [
    h('h2', { class: 'ss-section-title', text: title }),
    h('span', { class: 'ss-section-count', text: String(count) }),
  ])
  if (aside) head.append(aside)
  return h('section', { class: 'ss-section ss-shelf-section' }, [head, body])
}

export function createShelfView(opts: {
  ctx: ShellContext
  panel: HTMLElement
  sync: LibrarySyncController
  hooks: {
    openCharacter: (character: CatalogCharacter) => void
    openCreator: (ref: string, nameHint?: string) => Promise<void>
    renderFollowedRail: () => Promise<void>
  }
}) {
  const { ctx, panel, sync, hooks } = opts
  let openPlaylistId: string | null = null

  async function saveToPlaylist(
    playlistId: string,
    character: CatalogCharacter,
  ): Promise<Playlist | null> {
    const previous = ctx.getPlaylists()
    const next = addToPlaylist(previous, playlistId, character)
    await ctx.persistPlaylists(next)
    const current = next.find((row) => row.id === playlistId) ?? null
    const accountSession = ctx.getAccountSession()
    const caps = sessionCapabilities(accountSession)
    if (
      !current ||
      current.syncMode !== 'synced' ||
      !caps.collectionsWrite ||
      !isLoggedIn(accountSession)
    ) {
      return current
    }
    try {
      const updated = await addCollectionItemRemote(
        ctx.client,
        current,
        character.id,
        { signal: ctx.signal },
      )
      const withRemote = next.map((row) =>
        row.id === updated.id ? updated : row,
      )
      await ctx.persistPlaylists(withRemote)
      return updated
    } catch (error) {
      await ctx.persistPlaylists(previous)
      throw error
    }
  }

  async function createCollectionFlow(
    host: HTMLElement,
  ): Promise<Playlist | null> {
    const accountSession = ctx.getAccountSession()
    const loggedIn = isLoggedIn(accountSession)
    const canWrite =
      loggedIn && sessionCapabilities(accountSession).collectionsWrite
    const result = await openCreateCollectionSheet({
      host,
      sync: {
        available: canWrite,
        defaultOn: false,
        hint: loggedIn
          ? 'Read-only link. Relink once collection write access is granted.'
          : 'Link Datacat on the account page to sync.',
      },
    })
    if (!result) return null
    let created = createPlaylist(result.name)
    await ctx.persistPlaylists([created, ...ctx.getPlaylists()])
    if (result.sync && canWrite) {
      try {
        const outcome = await enableCollectionSync(ctx.client, created, {
          signal: ctx.signal,
          accountId: accountSession.account?.uuid,
          lookupCharacter: (id) => ctx.characterCache.get(id),
          onBound: async (bound) => {
            await ctx.persistPlaylists(
              ctx
                .getPlaylists()
                .map((row) => (row.id === bound.id ? bound : row)),
            )
          },
        })
        ctx.setAccountSession({ ...ctx.getAccountSession(), collectionsEtag: null })
        const prefs = ctx.getPreferences()
        const cleanedIgnored = outcome.playlist.remoteId
          ? removeIgnoredRemoteIds(prefs.ignoredRemoteCollectionIds, [
              outcome.playlist.remoteId,
            ])
          : prefs.ignoredRemoteCollectionIds ?? []
        await ctx.persistPreferences({
          collectionsEtag: undefined,
          ignoredRemoteCollectionIds: cleanedIgnored.length
            ? cleanedIgnored
            : undefined,
        })
        await ctx.persistPlaylists(
          ctx
            .getPlaylists()
            .map((row) =>
              row.id === outcome.playlist.id ? outcome.playlist : row,
            ),
        )
        created = outcome.playlist
        if (outcome.partialError) {
          ctx.setStatus(
            `“${result.name}” syncing; some cards will retry (${outcome.partialError.message})`,
            true,
          )
          return created
        }
      } catch (error) {
        ctx.setAccountSession({ ...ctx.getAccountSession(), collectionsEtag: null })
        await ctx.persistPreferences({ collectionsEtag: undefined })
        ctx.setStatus(
          `Created “${result.name}” locally. ${error instanceof Error ? error.message : 'Datacat sync failed'}`,
          true,
        )
        return created
      }
    } else {
      ctx.setAccountSession({ ...ctx.getAccountSession(), collectionsEtag: null })
      await ctx.persistPreferences({ collectionsEtag: undefined })
    }
    ctx.setStatus(
      created.syncMode === 'synced'
        ? `“${result.name}” created and syncing`
        : `Collection “${result.name}” created`,
    )
    return created
  }

  async function pickPlaylist(): Promise<Playlist | null> {
    if (!ctx.getPlaylists().length) {
      ctx.setPlaylistsInMemory(defaultPlaylists())
    }
    const playlists = ctx.getPlaylists()
    const host =
      ctx.root.querySelector<HTMLElement>('.ss-sheet-backdrop') ?? ctx.root
    const choice = await openOptionSheet({
      host,
      title: 'Save to collection',
      options: [
        ...playlists.map((playlist) => ({
          id: playlist.id,
          label: `${playlist.name} · ${playlist.characterIds.length}`,
        })),
        { id: NEW_COLLECTION_CHOICE, label: '+ New collection', accent: true },
      ],
    })
    if (!choice) return null
    if (choice === NEW_COLLECTION_CHOICE) return createCollectionFlow(host)
    return ctx.getPlaylists().find((playlist) => playlist.id === choice) ?? null
  }

  async function saveCharacterToCollection(
    character: CatalogCharacter,
    sheet: DetailSheet,
  ): Promise<void> {
    const target = await pickPlaylist()
    if (!target) return
    await saveToPlaylist(target.id, character)
    sheet.setSaved(true, `Saved · ${target.name}`)
    ctx.setStatus(`Saved to ${target.name}`)
    if (ctx.getActiveTab() === 'collections') render()
  }

  function shelfStatusChip(): HTMLElement {
    const accountSession = ctx.getAccountSession()
    const loggedIn = isLoggedIn(accountSession)
    const synced = sync.syncedCollectionCount()
    const health = accountHealth(
      accountSession,
      sync.getPendingCollisions(),
      sync.getAccountPhase(),
    )
    const label = !loggedIn
      ? 'Local only'
      : synced
        ? `Synced with Datacat · ${synced}`
        : 'Datacat linked'
    const chip = h(
      'button',
      {
        class: 'ss-shelf-status',
        type: 'button',
        'data-health': health,
        title: loggedIn ? 'Datacat account' : 'Link Datacat to sync',
      },
      [
        glyph(loggedIn ? 'cloud' : 'device', 14),
        h('span', { class: 'ss-shelf-status-label', text: label }),
      ],
    )
    chip.addEventListener('click', () => sync.openAccountPage())
    return chip
  }

  function renderCollisionBanner(): HTMLElement {
    const review = h('button', {
      class: 'ss-shelf-banner-action',
      type: 'button',
      text: 'Review',
    })
    review.addEventListener('click', () => {
      ctx.runTask(sync.resolvePendingCollisions())
    })
    const dismiss = h(
      'button',
      {
        class: 'ss-shelf-banner-dismiss',
        type: 'button',
        title: 'Dismiss',
        'aria-label': 'Dismiss',
      },
      [icon('close', 14)],
    )
    dismiss.addEventListener('click', () => {
      sync.dismissCollisionBanner()
      render()
    })
    const n = sync.getPendingCollisions()
    return h('div', { class: 'ss-shelf-banner', role: 'status' }, [
      h('span', { class: 'ss-shelf-banner-icon' }, [glyph('alert', 16)]),
      h('span', {
        class: 'ss-shelf-banner-text',
        text: `${n} ${n === 1 ? 'collection shares a name' : 'collections share a name'} with Datacat`,
      }),
      review,
      dismiss,
    ])
  }

  function renderPlaylistDetail(playlist: Playlist): void {
    const back = h('button', { class: 'ss-back-link', type: 'button' }, [
      icon('back', 16),
      'Shelf',
    ])
    back.addEventListener('click', () => {
      openPlaylistId = null
      render()
    })
    const isStarter = playlist.id === 'starter_saved'
    const accountSession = ctx.getAccountSession()
    const caps = sessionCapabilities(accountSession)
    const deleteBtn = rowAction(
      'trash',
      isStarter ? 'Clear collection' : 'Delete collection',
      () => {
        ctx.runTask(
          (async () => {
            if (isStarter) {
              const confirmed = await openConfirmSheet({
                host: ctx.root,
                title: `Clear “${playlist.name}”?`,
                confirmLabel: 'Clear',
              })
              if (!confirmed) return
              await ctx.persistPlaylists(
                deletePlaylist(ctx.getPlaylists(), playlist.id),
              )
              openPlaylistId = null
              render()
              ctx.setStatus('Collection cleared')
              return
            }
            const latestSession = ctx.getAccountSession()
            const latestCaps = sessionCapabilities(latestSession)
            if (playlist.syncMode === 'synced' && playlist.remoteId) {
              const canDeleteRemote =
                isLoggedIn(latestSession) && latestCaps.collectionsWrite
              if (canDeleteRemote) {
                const choice = await openOptionSheet({
                  host: ctx.root,
                  title: `Delete “${playlist.name}”?`,
                  options: [
                    {
                      id: 'remote',
                      label: 'Delete on Datacat and this device',
                    },
                    {
                      id: 'local',
                      label: 'Remove local copy only',
                      meta: 'Leaves the collection on Datacat',
                    },
                  ],
                })
                if (!choice) return
                if (choice === 'remote') {
                  try {
                    const current =
                      ctx
                        .getPlaylists()
                        .find((row) => row.id === playlist.id) ?? playlist
                    await deleteSyncedCollectionRemote(ctx.client, current, {
                      signal: ctx.signal,
                    })
                    ctx.setAccountSession({
                      ...ctx.getAccountSession(),
                      collectionsEtag: null,
                    })
                    const cleanedIgnored = removeIgnoredRemoteIds(
                      ctx.getPreferences().ignoredRemoteCollectionIds,
                      [playlist.remoteId],
                    )
                    await ctx.persistPreferences({
                      collectionsEtag: undefined,
                      ignoredRemoteCollectionIds: cleanedIgnored.length
                        ? cleanedIgnored
                        : undefined,
                    })
                  } catch (error) {
                    ctx.setStatus(
                      error instanceof Error
                        ? error.message
                        : 'Could not delete Datacat collection',
                      true,
                    )
                    return
                  }
                } else {
                  const nextIgnored = addIgnoredRemoteId(
                    ctx.getPreferences().ignoredRemoteCollectionIds,
                    playlist.remoteId,
                  )
                  await ctx.persistPreferences({
                    ignoredRemoteCollectionIds: nextIgnored.length
                      ? nextIgnored
                      : undefined,
                  })
                }
              } else {
                const confirmed = await openConfirmSheet({
                  host: ctx.root,
                  title: `Remove local copy of “${playlist.name}”?`,
                  body: 'Your Datacat collection stays online.',
                  confirmLabel: 'Remove local copy',
                })
                if (!confirmed) return
                const nextIgnored = addIgnoredRemoteId(
                  ctx.getPreferences().ignoredRemoteCollectionIds,
                  playlist.remoteId,
                )
                await ctx.persistPreferences({
                  ignoredRemoteCollectionIds: nextIgnored.length
                    ? nextIgnored
                    : undefined,
                })
              }
            } else {
              const confirmed = await openConfirmSheet({
                host: ctx.root,
                title: `Delete “${playlist.name}”?`,
                confirmLabel: 'Delete',
              })
              if (!confirmed) return
              if (playlist.unlinkedRemoteId) {
                const nextIgnored = addIgnoredRemoteId(
                  ctx.getPreferences().ignoredRemoteCollectionIds,
                  playlist.unlinkedRemoteId,
                )
                await ctx.persistPreferences({
                  ignoredRemoteCollectionIds: nextIgnored.length
                    ? nextIgnored
                    : undefined,
                })
              }
            }
            await ctx.persistPlaylists(
              deletePlaylist(ctx.getPlaylists(), playlist.id),
            )
            openPlaylistId = null
            render()
            ctx.setStatus('Collection deleted')
          })(),
        )
      },
      true,
    )
    const renameBtn = rowAction('sparkle', `Rename ${playlist.name}`, () => {
      ctx.runTask(
        openPromptSheet({
          host: ctx.root,
          title: 'Collection name',
          initialValue: playlist.name,
          confirmLabel: 'Save',
        }).then(async (name) => {
          if (!name || name === playlist.name) return
          if (
            playlist.syncMode === 'synced' &&
            playlist.visibility === 'published'
          ) {
            const ok = await openConfirmSheet({
              host: ctx.root,
              title: 'Rename published collection?',
              body: 'The new name shows publicly on Datacat right away.',
              confirmLabel: 'Rename',
            })
            if (!ok) return
          }
          const beforeRename = ctx.getPlaylists()
          let next = beforeRename.map((row) =>
            row.id === playlist.id ? { ...row, name } : row,
          )
          await ctx.persistPlaylists(next)
          const current = next.find((row) => row.id === playlist.id)
          const latestSession = ctx.getAccountSession()
          const latestCaps = sessionCapabilities(latestSession)
          if (
            current &&
            current.syncMode === 'synced' &&
            latestCaps.collectionsWrite &&
            isLoggedIn(latestSession)
          ) {
            try {
              const renamed = await renameSyncedCollection(
                ctx.client,
                current,
                name,
                { signal: ctx.signal },
              )
              next = next.map((row) =>
                row.id === renamed.id ? renamed : row,
              )
              await ctx.persistPlaylists(next)
            } catch (error) {
              await ctx.persistPlaylists(
                ctx.getPlaylists().map((row) =>
                  row.id === playlist.id
                    ? { ...row, name: playlist.name }
                    : row,
                ),
              )
              throw error
            }
          } else {
            ctx.setAccountSession({
              ...ctx.getAccountSession(),
              collectionsEtag: null,
            })
            await ctx.persistPreferences({ collectionsEtag: undefined })
          }
          render()
          ctx.setStatus(`Renamed to “${name}”`)
        }),
      )
    })
    const head = h('div', { class: 'ss-detail-head ss-shelf-detail-head' }, [
      h('div', { class: 'ss-detail-head-text' }, [
        h('h2', { class: 'ss-detail-head-title', text: playlist.name }),
        h('div', {
          class: 'ss-row-sub',
          text: `${playlist.cards.length} ${playlist.cards.length === 1 ? 'card' : 'cards'}`,
        }),
      ]),
      renameBtn,
      deleteBtn,
    ])
    const syncRow = h('section', { class: 'ss-sync-card' })
    if (!isStarter) {
      const synced = playlist.syncMode === 'synced'
      const loggedIn = isLoggedIn(accountSession)
      const readOnly = loggedIn && !synced && !caps.collectionsWrite
      const published = synced && playlist.visibility === 'published'
      const toggle = h('button', {
        class: 'ss-switch',
        type: 'button',
        role: 'switch',
        'aria-checked': synced ? 'true' : 'false',
        'data-on': synced ? 'true' : 'false',
        title: 'Sync with Datacat',
        'aria-label': 'Sync with Datacat',
        disabled: readOnly,
      })
      toggle.addEventListener('click', () => {
        if (toggle.disabled) return
        toggle.disabled = true
        ctx.runTask(
          (async () => {
            try {
              const current = ctx
                .getPlaylists()
                .find((row) => row.id === playlist.id)
              if (!current) return
              if (current.syncMode === 'synced') {
                const ok = await openConfirmSheet({
                  host: ctx.root,
                  title: 'Stop syncing?',
                  body: 'The Datacat collection stays online. A local copy remains here.',
                  confirmLabel: 'Stop syncing',
                })
                if (!ok) return
                await ctx.persistPlaylists(
                  ctx
                    .getPlaylists()
                    .map((row) =>
                      row.id === current.id ? unlinkSyncedPlaylist(row) : row,
                    ),
                )
                render()
                ctx.setStatus('Collection is local-only now')
                return
              }
              const latestSession = ctx.getAccountSession()
              const latestCaps = sessionCapabilities(latestSession)
              if (!isLoggedIn(latestSession)) {
                sync.openAccountPage()
                return
              }
              if (!latestCaps.collectionsWrite) {
                ctx.setStatus(
                  'Relink Datacat after collections:write is granted',
                  true,
                )
                return
              }
              const outcome = await enableCollectionSync(ctx.client, current, {
                signal: ctx.signal,
                accountId: latestSession.account?.uuid,
                lookupCharacter: (id) => ctx.characterCache.get(id),
                onBound: async (bound) => {
                  await ctx.persistPlaylists(
                    ctx
                      .getPlaylists()
                      .map((row) => (row.id === bound.id ? bound : row)),
                  )
                },
              })
              ctx.setAccountSession({
                ...ctx.getAccountSession(),
                collectionsEtag: null,
              })
              const prefs = ctx.getPreferences()
              const cleanedIgnored = outcome.playlist.remoteId
                ? removeIgnoredRemoteIds(prefs.ignoredRemoteCollectionIds, [
                    outcome.playlist.remoteId,
                  ])
                : prefs.ignoredRemoteCollectionIds ?? []
              await ctx.persistPreferences({
                collectionsEtag: undefined,
                ignoredRemoteCollectionIds: cleanedIgnored.length
                  ? cleanedIgnored
                  : undefined,
              })
              await ctx.persistPlaylists(
                ctx
                  .getPlaylists()
                  .map((row) =>
                    row.id === outcome.playlist.id ? outcome.playlist : row,
                  ),
              )
              void sync.hydrateStubPlaylistCards(outcome.playlist.id)
              render()
              if (outcome.partialError) {
                ctx.setStatus(
                  `Collection synced; some cards will retry (${outcome.partialError.message})`,
                  true,
                )
              } else if (outcome.skippedCount > 0) {
                ctx.setStatus(
                  `Syncing with Datacat · ${outcome.skippedCount} unavailable ${outcome.skippedCount === 1 ? 'card' : 'cards'} skipped`,
                )
              } else {
                ctx.setStatus('Syncing with Datacat')
              }
            } finally {
              if (toggle.isConnected) {
                toggle.disabled = readOnly
              }
            }
          })(),
        )
      })
      const state = synced
        ? loggedIn
          ? published
            ? 'published'
            : 'synced'
          : 'paused'
        : readOnly
          ? 'readonly'
          : 'local'
      const sub =
        state === 'published'
          ? 'On: published on Datacat. Edits are public.'
          : state === 'synced'
            ? 'On: private on Datacat, kept in sync.'
            : state === 'paused'
              ? 'Paused: link Datacat again to resume syncing.'
              : state === 'readonly'
                ? 'Read-only link. Relink once collection write access is granted.'
                : 'Off: only on this device.'
      let control: HTMLElement = toggle
      if (!loggedIn && !synced) {
        const linkBtn = h(
          'button',
          {
            class: 'ss-btn ss-btn-secondary ss-sync-card-link',
            type: 'button',
          },
          [
            glyph('link', 14),
            h('span', { class: 'ss-btn-label', text: 'Link Datacat' }),
          ],
        )
        linkBtn.addEventListener('click', () => sync.openAccountPage())
        control = linkBtn
      }
      syncRow.dataset.state = state
      syncRow.append(
        h('div', { class: 'ss-sync-card-main' }, [
          h('span', { class: 'ss-sync-card-icon' }, [
            glyph(
              state === 'paused' ? 'cloudOff' : synced ? 'cloud' : 'device',
              18,
            ),
          ]),
          h('div', { class: 'ss-switch-copy' }, [
            h('div', { class: 'ss-row-title', text: 'Sync with Datacat' }),
            h('div', { class: 'ss-sync-card-sub', text: sub }),
          ]),
          control,
        ]),
      )
      if (published) {
        syncRow.append(
          h('div', { class: 'ss-sync-card-note' }, [
            glyph('globe', 14),
            h('span', {
              text: 'Anyone on Datacat can see this collection, including its name and cards.',
            }),
          ]),
        )
      }
    }
    const aside = h('aside', { class: 'ss-shelf-detail-aside' }, [
      back,
      head,
      ...(isStarter ? [] : [syncRow]),
    ])
    if (!playlist.cards.length) {
      panel.replaceChildren(
        h('div', { class: 'ss-shelf-detail' }, [
          aside,
          h('div', { class: 'ss-shelf-detail-main' }, [
            renderEmptyState(
              'bookmark',
              'Empty collection',
              'Swipe right in Hunt or tap Save on a character to add it here.',
            ),
          ]),
        ]),
      )
      return
    }
    const list = h('div', { class: 'ss-list ss-shelf-detail-list' })
    for (const card of playlist.cards) {
      const character = characterFromPlaylistCard(card)
      list.append(
        listRow({
          thumb: rowThumb(character.imageUrl, character.name),
          title: character.name,
          sub: character.creatorName || 'Saved card',
          onOpen: () => hooks.openCharacter(character),
          actions: [
            rowAction(
              'close',
              `Remove ${character.name}`,
              () => {
                ctx.runTask(
                  (async () => {
                    const previous = ctx.getPlaylists()
                    const next = removeFromPlaylist(
                      previous,
                      playlist.id,
                      character.id,
                    )
                    await ctx.persistPlaylists(next)
                    const current = next.find((row) => row.id === playlist.id)
                    const latestSession = ctx.getAccountSession()
                    const latestCaps = sessionCapabilities(latestSession)
                    if (
                      current &&
                      current.syncMode === 'synced' &&
                      latestCaps.collectionsWrite &&
                      isLoggedIn(latestSession)
                    ) {
                      try {
                        const updated = await removeCollectionItemRemote(
                          ctx.client,
                          current,
                          character.id,
                          { signal: ctx.signal },
                        )
                        await ctx.persistPlaylists(
                          next.map((row) =>
                            row.id === updated.id ? updated : row,
                          ),
                        )
                      } catch (error) {
                        await ctx.persistPlaylists(previous)
                        throw error
                      }
                    }
                    render()
                    ctx.setStatus(`Removed ${character.name}`)
                  })(),
                )
              },
              true,
            ),
          ],
        }),
      )
    }
    panel.replaceChildren(
      h('div', { class: 'ss-shelf-detail' }, [
        aside,
        h('div', { class: 'ss-shelf-detail-main' }, [list]),
      ]),
    )
  }

  function render(): void {
    const playlists = ctx.getPlaylists()
    if (openPlaylistId) {
      const playlist =
        playlists.find((row) => row.id === openPlaylistId) ?? null
      if (!playlist) {
        openPlaylistId = null
      } else {
        renderPlaylistDetail(playlist)
        return
      }
    }
    const grid = h('div', { class: 'ss-collection-grid' })
    const online = isLoggedIn(ctx.getAccountSession())
    for (const playlist of playlists) {
      const covers = playlist.cards
        .map((card) => card.imageUrl)
        .filter(Boolean)
        .slice(0, 4)
      const mosaic = h('div', {
        class: 'ss-collection-mosaic',
        'data-count': String(covers.length),
      })
      if (covers.length) {
        for (const url of covers) {
          mosaic.append(h('img', { src: url, alt: '', loading: 'lazy' }))
        }
      } else {
        mosaic.append(
          h('div', { class: 'ss-collection-empty' }, [icon('folder', 24)]),
        )
      }
      const synced = playlist.syncMode === 'synced'
      const syncLabel = synced
        ? online
          ? playlist.visibility === 'published'
            ? 'Published on Datacat'
            : 'Synced with Datacat'
          : 'Datacat sync paused, not linked'
        : 'Local only'
      const count = playlist.characterIds.length
      const tile = h(
        'button',
        {
          class: 'ss-collection',
          type: 'button',
          'aria-label': `${playlist.name}, ${count} ${count === 1 ? 'card' : 'cards'}, ${syncLabel}`,
        },
        [
          h('div', { class: 'ss-collection-art' }, [
            mosaic,
            ...(synced
              ? [
                  h(
                    'span',
                    {
                      class: 'ss-collection-badge',
                      'data-state': online ? 'online' : 'offline',
                      title: syncLabel,
                    },
                    [glyph(online ? 'cloud' : 'cloudOff', 13)],
                  ),
                ]
              : []),
          ]),
          h('div', { class: 'ss-collection-meta' }, [
            h('div', { class: 'ss-row-title', text: playlist.name }),
            h('div', {
              class: 'ss-row-sub',
              text: `${count} ${count === 1 ? 'card' : 'cards'}`,
            }),
          ]),
        ],
      )
      tile.addEventListener('click', () => {
        openPlaylistId = playlist.id
        render()
        void sync.hydrateStubPlaylistCards(playlist.id)
      })
      grid.append(tile)
    }
    const addBtn = h(
      'button',
      { class: 'ss-collection ss-collection-add', type: 'button' },
      [
        h('div', { class: 'ss-collection-mosaic' }, [
          h('div', { class: 'ss-collection-empty' }, [icon('plus', 24)]),
        ]),
        h('div', { class: 'ss-collection-meta' }, [
          h('div', { class: 'ss-row-title', text: 'New collection' }),
          h('div', {
            class: 'ss-row-sub',
            text: ctx.isStoreReady() ? 'Starts local' : 'Loading…',
          }),
        ]),
      ],
    )
    addBtn.addEventListener('click', () => {
      ctx.runTask(
        createCollectionFlow(ctx.root).then((created) => {
          if (created) render()
        }),
      )
    })
    grid.append(addBtn)

    const follows = ctx.getFollows()
    const followGrid = h('div', { class: 'ss-follow-grid' })
    if (!follows.length) {
      followGrid.append(
        renderEmptyState(
          'heart',
          'No followed creators yet',
          'Open a creator page and tap Follow to keep them here.',
        ),
      )
    } else {
      for (const creator of follows) {
        const known = creatorNameKnown(creator.name, creator.ref)
        const displayName = known ? creator.name : 'Unnamed creator'
        const openBtn = h(
          'button',
          {
            class: 'ss-follow-open',
            type: 'button',
          },
          [
            h('span', {
              class: 'ss-follow-avatar',
              text: known ? creator.name.slice(0, 1).toUpperCase() : '?',
            }),
            h('span', { class: 'ss-follow-text' }, [
              h('span', {
                class: 'ss-follow-name',
                'data-known': known ? 'true' : 'false',
                text: displayName,
              }),
              h('span', {
                class: 'ss-follow-ref',
                text: `@${known ? creator.ref : shortCreatorRef(creator.ref)}`,
              }),
            ]),
          ],
        )
        openBtn.addEventListener('click', () => {
          void hooks.openCreator(creator.ref, creator.name)
        })
        const unfollow = rowAction(
          'close',
          `Unfollow ${displayName}`,
          () => {
            ctx.runTask(
              sync.toggleFollow(creator.ref, creator.name, false).then(() => {
                render()
                void hooks.renderFollowedRail()
                ctx.setStatus(`Removed ${displayName} from follows`)
              }),
            )
          },
          true,
        )
        unfollow.classList.add('ss-follow-remove')
        followGrid.append(
          h('div', { class: 'ss-follow-chip' }, [openBtn, unfollow]),
        )
      }
    }

    const children: HTMLElement[] = []
    if (sync.getPendingCollisions() > 0 && !sync.isCollisionBannerDismissed()) {
      children.push(renderCollisionBanner())
    }
    children.push(
      renderShelfSection(
        'Collections',
        playlists.length,
        grid,
        shelfStatusChip(),
      ),
      renderShelfSection(
        'Followed creators',
        follows.length,
        followGrid,
        null,
      ),
    )
    panel.replaceChildren(h('div', { class: 'ss-shelf' }, children))
  }

  return {
    getOpenPlaylistId: () => openPlaylistId,
    render,
    saveToPlaylist,
    saveCharacterToCollection,
  }
}

export type ShelfView = ReturnType<typeof createShelfView>
