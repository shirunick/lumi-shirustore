import {
  downgradeMissingRemote,
  findCollectionCollisions,
  linkAndMergeLocal,
  localOnlyCharacterIds,
  renameLocalForKeepSeparate,
  type CollectionNameCollision,
  type RemoteCollectionSummary,
} from '../../shared/collection-sync'
import type { CatalogCharacter } from '../../shared/character'
import { normalizeIgnoredRemoteIds } from '../../shared/preferences'
import { isRecord } from '../../shared/protocol'
import {
  createPlaylist,
  normalizePlaylist,
  playlistCardFromCharacter,
  type Playlist,
  type PlaylistCard,
} from '../../shared/playlists'
import { isUuid } from '../../shared/uuid'
import { uuidv7 } from '../../shared/uuidv7'
import type { AccountSession } from '../state/account-session'
import { sessionCapabilities } from '../state/account-session'
import { DatacatApiError, DatacatClient } from './datacat-client'
import { collectCursorPages } from './library-paging'

function freshIdempotencyKey(): string {
  return uuidv7()
}

function withSignal(
  signal?: AbortSignal | undefined,
): { signal: AbortSignal } | Record<string, never> {
  return signal ? { signal } : {}
}

function stubCard(characterId: string): PlaylistCard {
  return {
    id: characterId,
    name: 'Saved character',
    creatorName: '',
    creatorRef: '',
    imageUrl: '',
    tags: [],
    score: null,
  }
}

function cardForId(
  characterId: string,
  existingById: ReadonlyMap<string, PlaylistCard>,
  lookupCharacter?: ((id: string) => CatalogCharacter | undefined) | undefined,
): PlaylistCard {
  const existing = existingById.get(characterId)
  if (existing && existing.imageUrl) return existing
  const cached = lookupCharacter?.(characterId)
  if (cached) return playlistCardFromCharacter(cached)
  return existing ?? stubCard(characterId)
}

function isSkippableItemError(error: unknown): boolean {
  if (!(error instanceof DatacatApiError)) return false
  return (
    error.status === 404 ||
    error.status === 410 ||
    error.status === 423 ||
    error.code === 'CHARACTER_NOT_FOUND' ||
    error.code === 'SOURCE_DISABLED' ||
    error.code === 'DELETED_CONTENT_BLACKOUT' ||
    error.code === 'CONTENT_UNDER_MODERATION'
  )
}

function parseSummaryOne(row: unknown): RemoteCollectionSummary | null {
  if (!isRecord(row)) return null
  const id = String(row.id || '')
    .trim()
    .toLowerCase()
  if (!isUuid(id)) return null
  const visibility = row.visibility === 'published' ? 'published' : 'private'
  return {
    id,
    title: String(row.title || '').trim() || 'Collection',
    description:
      typeof row.description === 'string' || row.description === null
        ? (row.description as string | null)
        : null,
    visibility,
    version: String(row.version || '').trim() || 'v0',
  }
}

function parseSummaries(data: unknown): RemoteCollectionSummary[] {
  if (!isRecord(data) || !Array.isArray(data.items)) return []
  return data.items
    .map(parseSummaryOne)
    .filter((row): row is RemoteCollectionSummary => row !== null)
}

function parseCharacterIds(data: unknown): string[] {
  if (!isRecord(data) || !Array.isArray(data.items)) return []
  return data.items
    .map((row) =>
      isRecord(row)
        ? String(row.characterId || '')
            .trim()
            .toLowerCase()
        : '',
    )
    .filter(isUuid)
}

export async function listCollections(
  client: DatacatClient,
  options: {
    etag?: string | null | undefined
    signal?: AbortSignal | undefined
  } = {},
): Promise<{
  items: RemoteCollectionSummary[]
  etag: string | null
  notModified: boolean
}> {
  const collected = await collectCursorPages(client, '/account/collections', {
    etag: options.etag,
    signal: options.signal,
  })
  if (collected.notModified) {
    return {
      items: [],
      etag: collected.etag,
      notModified: true,
    }
  }
  const byId = new Map<string, RemoteCollectionSummary>()
  for (const page of collected.pages) {
    for (const summary of parseSummaries(page)) {
      if (!byId.has(summary.id)) {
        byId.set(summary.id, summary)
      }
    }
  }
  return {
    items: [...byId.values()],
    etag: collected.etag,
    notModified: false,
  }
}

export async function fetchCollectionDetail(
  client: DatacatClient,
  remoteId: string,
  options: {
    etag?: string | null | undefined
    signal?: AbortSignal | undefined
  } = {},
): Promise<{
  summary: RemoteCollectionSummary
  characterIds: string[]
  etag: string | null
}> {
  const collected = await collectCursorPages(
    client,
    `/account/collections/${remoteId}`,
    {
      etag: options.etag,
      signal: options.signal,
    },
  )
  const firstPage = collected.pages[0]
  if (!firstPage || !isRecord(firstPage.collection)) {
    throw new DatacatApiError('Invalid collection detail')
  }
  const summary = parseSummaryOne(firstPage.collection)
  if (!summary) throw new DatacatApiError('Invalid collection detail')
  const seen = new Set<string>()
  const characterIds: string[] = []
  for (const page of collected.pages) {
    for (const id of parseCharacterIds(page)) {
      if (seen.has(id)) continue
      seen.add(id)
      characterIds.push(id)
    }
  }
  return {
    summary,
    characterIds,
    etag: collected.etag,
  }
}

function toStrongIfMatch(etag: string): string {
  const trimmed = etag.trim()
  if (/^W\//i.test(trimmed)) return trimmed.slice(2).trim()
  return trimmed
}

async function fetchCanonicalCollectionEtag(
  client: DatacatClient,
  remoteId: string,
  signal?: AbortSignal,
): Promise<{ etag: string; summary: RemoteCollectionSummary }> {
  const path = `/account/collections/${remoteId}?limit=100`
  const res = await client.requestJsonRaw(path, { ...withSignal(signal) })
  const headerEtag = res.headers.ETag || res.headers.etag || ''
  const body = isRecord(res.data) ? res.data : {}
  const summary = parseSummaryOne(body.collection)
  if (!headerEtag) {
    throw new DatacatApiError(
      'Datacat did not return an ETag validator for this collection.',
    )
  }
  if (!summary) {
    throw new DatacatApiError('Invalid collection detail')
  }
  return { etag: toStrongIfMatch(headerEtag), summary }
}

async function withFreshCollectionEtag(
  client: DatacatClient,
  remoteId: string,
  signal: AbortSignal | undefined,
  write: (etag: string) => Promise<unknown>,
): Promise<{ etag: string; summary: RemoteCollectionSummary; response: unknown }> {
  const fresh = await fetchCanonicalCollectionEtag(client, remoteId, signal)
  try {
    const response = await write(fresh.etag)
    return { ...fresh, response }
  } catch (error) {
    if (
      !(error instanceof DatacatApiError) ||
      (error.status !== 412 && error.code !== 'PRECOMMIT_CONDITION_FAILED')
    ) {
      throw error
    }
    const retry = await fetchCanonicalCollectionEtag(client, remoteId, signal)
    const response = await write(retry.etag)
    return { ...retry, response }
  }
}

type CollectionSyncResult = {
  playlists: Playlist[]
  session: AccountSession
  collisions: CollectionNameCollision[]
  ignoredRemoteIds: string[]
  changed: boolean
}

export async function syncCollectionsOnLogin(
  client: DatacatClient,
  session: AccountSession,
  local: Playlist[],
  options: {
    signal?: AbortSignal | undefined
    force?: boolean | undefined
    ignoredRemoteIds?: readonly string[] | undefined
    lookupCharacter?: ((id: string) => CatalogCharacter | undefined) | undefined
  } = {},
): Promise<CollectionSyncResult> {
  const inputIgnored = normalizeIgnoredRemoteIds(options.ignoredRemoteIds)
  const caps = sessionCapabilities(session)
  if (!caps.collectionsRead) {
    return {
      playlists: local,
      session,
      collisions: [],
      ignoredRemoteIds: inputIgnored,
      changed: false,
    }
  }

  const accountId = session.account?.uuid?.toLowerCase() || undefined
  const etagToSend = options.force ? null : session.collectionsEtag

  const remoteList = await listCollections(client, {
    etag: etagToSend,
    signal: options.signal,
  })

  if (remoteList.notModified) {
    return {
      playlists: local,
      session: { ...session, collectionsEtag: remoteList.etag },
      collisions: [],
      ignoredRemoteIds: inputIgnored,
      changed: false,
    }
  }

  const remoteById = new Map(remoteList.items.map((row) => [row.id, row]))
  let next = local
    .map((playlist) => normalizePlaylist(playlist))
    .filter((row): row is Playlist => row !== null)
  const collisions: CollectionNameCollision[] = []
  let mutatedIndexOnServer = false

  next = next.map((playlist) => {
    if (playlist.remoteId) {
      if (!remoteById.has(playlist.remoteId)) {
        return downgradeMissingRemote(playlist)
      }
      return playlist
    }
    if (playlist.unlinkedRemoteId && !remoteById.has(playlist.unlinkedRemoteId)) {
      const cleaned = { ...playlist, updatedAt: new Date().toISOString() }
      delete cleaned.unlinkedRemoteId
      return cleaned
    }
    return playlist
  })

  const boundIds = new Set(
    next
      .map((row) => row.remoteId)
      .filter((id): id is string => typeof id === 'string' && isUuid(id)),
  )
  const prunedIgnored = inputIgnored.filter(
    (id) => remoteById.has(id) && !boundIds.has(id),
  )
  const skipSet = new Set<string>(prunedIgnored)
  for (const row of next) {
    if (
      row.syncMode === 'local' &&
      row.unlinkedRemoteId &&
      remoteById.has(row.unlinkedRemoteId) &&
      !boundIds.has(row.unlinkedRemoteId)
    ) {
      skipSet.add(row.unlinkedRemoteId)
    }
  }

  for (const remote of remoteList.items) {
    const bound = next.find((row) => row.remoteId === remote.id)
    if (bound) {
      if (bound.remoteVersion && bound.remoteVersion === remote.version) {
        const syncedMeta: Playlist = {
          ...bound,
          name: remote.title,
          description: remote.description,
          visibility: remote.visibility,
          syncMode: 'synced',
          remoteId: remote.id,
          remoteVersion: remote.version,
          ...(accountId !== undefined ? { remoteAccountId: accountId } : {}),
          remoteOrigin: bound.remoteOrigin ?? 'local',
        }
        next = next.map((row) => (row.id === syncedMeta.id ? syncedMeta : row))
        continue
      }

      const detail = await fetchCollectionDetail(client, remote.id, {
        signal: options.signal,
      })
      const existingById = new Map(bound.cards.map((c) => [c.id, c]))
      const isInitialBind = !bound.remoteVersion

      if (!isInitialBind) {
        const updated: Playlist = {
          ...bound,
          updatedAt: new Date().toISOString(),
          name: detail.summary.title,
          description: detail.summary.description,
          visibility: detail.summary.visibility,
          syncMode: 'synced',
          remoteId: remote.id,
          remoteVersion: detail.summary.version,
          remoteEtag: detail.etag,
          ...(accountId !== undefined ? { remoteAccountId: accountId } : {}),
          remoteOrigin: bound.remoteOrigin ?? 'local',
          characterIds: detail.characterIds,
          cards: detail.characterIds.map((id) =>
            cardForId(id, existingById, options.lookupCharacter),
          ),
        }
        next = next.map((row) => (row.id === updated.id ? updated : row))
        continue
      }

      const mergedIds = [
        ...new Set([...bound.characterIds, ...detail.characterIds]),
      ]
      let pushedCount = 0
      if (caps.collectionsWrite) {
        const pending = localOnlyCharacterIds(
          { ...bound, characterIds: mergedIds },
          detail.characterIds,
        )
        for (const characterId of pending) {
          try {
            await client.requestJson(
              `/account/collections/${remote.id}/items/${characterId}`,
              { method: 'PUT', ...withSignal(options.signal) },
            )
            pushedCount += 1
          } catch (err) {
            if (isSkippableItemError(err)) continue
          }
        }
      }
      if (pushedCount > 0) mutatedIndexOnServer = true
      const updated: Playlist = {
        ...bound,
        updatedAt: new Date().toISOString(),
        name: detail.summary.title,
        description: detail.summary.description,
        visibility: detail.summary.visibility,
        syncMode: 'synced',
        remoteId: remote.id,
        remoteVersion: pushedCount > 0 ? null : detail.summary.version,
        remoteEtag: pushedCount > 0 ? null : detail.etag,
        ...(accountId !== undefined ? { remoteAccountId: accountId } : {}),
        remoteOrigin: bound.remoteOrigin ?? 'local',
        characterIds: mergedIds,
        cards: mergedIds.map((id) =>
          cardForId(id, existingById, options.lookupCharacter),
        ),
      }
      next = next.map((row) => (row.id === updated.id ? updated : row))
      continue
    }

    if (skipSet.has(remote.id)) {
      continue
    }

    const titleHits = next.filter(
      (row) =>
        row.id !== 'starter_saved' &&
        row.syncMode === 'local' &&
        !row.remoteId &&
        row.name.trim().toLowerCase() === remote.title.trim().toLowerCase(),
    )
    if (titleHits.length) {
      for (const localHit of titleHits) {
        collisions.push({ local: localHit, remote })
      }
      continue
    }

    const detail = await fetchCollectionDetail(client, remote.id, {
      signal: options.signal,
    })
    const emptyMap = new Map<string, PlaylistCard>()
    const mirror = createPlaylist(detail.summary.title)
    const mirrored: Playlist = {
      ...mirror,
      updatedAt: new Date().toISOString(),
      description: detail.summary.description,
      visibility: detail.summary.visibility,
      syncMode: 'synced',
      remoteId: remote.id,
      remoteVersion: detail.summary.version,
      remoteEtag: detail.etag,
      ...(accountId !== undefined ? { remoteAccountId: accountId } : {}),
      remoteOrigin: 'mirror',
      characterIds: detail.characterIds,
      cards: detail.characterIds.map((characterId) =>
        cardForId(characterId, emptyMap, options.lookupCharacter),
      ),
    }
    next = [mirrored, ...next]
  }

  const unresolved = findCollectionCollisions(
    next,
    remoteList.items,
    skipSet,
  )
  for (const hit of unresolved) {
    if (
      !collisions.some(
        (row) =>
          row.local.id === hit.local.id && row.remote.id === hit.remote.id,
      )
    ) {
      collisions.push(hit)
    }
  }

  return {
    playlists: next,
    session: {
      ...session,
      collectionsEtag: mutatedIndexOnServer ? null : remoteList.etag,
    },
    collisions,
    ignoredRemoteIds: prunedIgnored,
    changed: true,
  }
}

type EnableCollectionSyncOutcome = {
  playlist: Playlist
  skippedCount: number
  partialError: Error | null
}

export async function enableCollectionSync(
  client: DatacatClient,
  playlist: Playlist,
  options: {
    signal?: AbortSignal | undefined
    accountId?: string | null | undefined
    lookupCharacter?: ((id: string) => CatalogCharacter | undefined) | undefined
    onBound?: ((bound: Playlist) => Promise<void> | void) | undefined
  } = {},
): Promise<EnableCollectionSyncOutcome> {
  if (playlist.id === 'starter_saved') {
    throw new DatacatApiError('The Hunt collection stays local-only')
  }
  const accountId =
    typeof options.accountId === 'string' && options.accountId.trim()
      ? options.accountId.trim().toLowerCase()
      : undefined
  const { unlinkedRemoteId, ...playlistBase } = playlist

  let remoteId = playlist.remoteId
  let summary: RemoteCollectionSummary | null = null
  let reattachedDetail: {
    summary: RemoteCollectionSummary
    characterIds: string[]
    etag: string | null
  } | null = null

  if (!remoteId && unlinkedRemoteId) {
    try {
      reattachedDetail = await fetchCollectionDetail(client, unlinkedRemoteId, {
        signal: options.signal,
      })
      remoteId = reattachedDetail.summary.id
      summary = reattachedDetail.summary
    } catch (error) {
      if (!(error instanceof DatacatApiError && error.status === 404)) {
        throw error
      }
    }
  }

  if (!remoteId) {
    const created = await client.requestJson('/account/collections', {
      method: 'POST',
      body: {
        title: playlist.name,
        description: playlist.description,
      },
      headers: { 'Idempotency-Key': freshIdempotencyKey() },
      ...withSignal(options.signal),
    })
    if (!isRecord(created) || !isRecord(created.collection)) {
      throw new DatacatApiError('Invalid create collection response')
    }
    summary = parseSummaryOne(created.collection)
    if (!summary) {
      throw new DatacatApiError('Invalid create collection response')
    }
    remoteId = summary.id
  }

  let remoteEtag: string | null = reattachedDetail ? reattachedDetail.etag : null
  let remoteVersion: string | null = summary
    ? summary.version
    : playlist.remoteVersion
  let effectiveName = playlist.name
  let effectiveDescription = summary ? summary.description : playlist.description
  let effectiveVisibility = summary
    ? summary.visibility
    : playlist.visibility ?? 'private'

  if (
    reattachedDetail &&
    playlist.name.trim() &&
    playlist.name.trim() !== reattachedDetail.summary.title.trim()
  ) {
    const renamed = await renameSyncedCollection(
      client,
      {
        ...playlistBase,
        syncMode: 'synced',
        remoteId,
        remoteEtag: reattachedDetail.etag,
      },
      playlist.name.trim(),
      withSignal(options.signal),
    )
    effectiveName = renamed.name
    effectiveDescription = renamed.description
    effectiveVisibility = renamed.visibility ?? effectiveVisibility
    remoteVersion = renamed.remoteVersion
    remoteEtag = null
  }

  const existingById = new Map(playlist.cards.map((card) => [card.id, card]))
  const mergedCharacterIds = reattachedDetail
    ? [...new Set([...playlist.characterIds, ...reattachedDetail.characterIds])]
    : [...playlist.characterIds]
  const mergedCards = reattachedDetail
    ? mergedCharacterIds.map((id) =>
        cardForId(id, existingById, options.lookupCharacter),
      )
    : playlist.cards

  const bound: Playlist = {
    ...playlistBase,
    name: effectiveName,
    updatedAt: new Date().toISOString(),
    syncMode: 'synced',
    remoteId,
    remoteVersion,
    remoteEtag,
    description: effectiveDescription,
    visibility: effectiveVisibility,
    ...(accountId !== undefined ? { remoteAccountId: accountId } : {}),
    remoteOrigin: playlist.remoteOrigin ?? 'local',
    characterIds: mergedCharacterIds,
    cards: mergedCards,
  }

  await options.onBound?.(bound)

  const itemsToPush = reattachedDetail
    ? localOnlyCharacterIds(bound, reattachedDetail.characterIds)
    : playlist.characterIds

  let skippedCount = 0
  let pushedCount = 0
  let partialError: Error | null = null

  for (const characterId of itemsToPush) {
    try {
      await client.requestJson(
        `/account/collections/${remoteId}/items/${characterId}`,
        { method: 'PUT', ...withSignal(options.signal) },
      )
      pushedCount += 1
    } catch (error) {
      if (isSkippableItemError(error)) {
        skippedCount += 1
        continue
      }
      partialError =
        error instanceof Error
          ? error
          : new DatacatApiError('Failed to upload collection items')
      break
    }
  }

  const finalPlaylist: Playlist =
    pushedCount > 0
      ? { ...bound, remoteVersion: null, remoteEtag: null }
      : bound

  return {
    playlist: finalPlaylist,
    skippedCount,
    partialError,
  }
}

export async function renameSyncedCollection(
  client: DatacatClient,
  playlist: Playlist,
  title: string,
  options: { signal?: AbortSignal } = {},
): Promise<Playlist> {
  if (!playlist.remoteId) {
    throw new DatacatApiError('Collection is not synced')
  }
  const remoteId = playlist.remoteId
  const { summary, response } = await withFreshCollectionEtag(
    client,
    remoteId,
    options.signal,
    (ifMatch) =>
      client.requestJson(`/account/collections/${remoteId}`, {
        method: 'PUT',
        body: { title, description: playlist.description },
        headers: { 'If-Match': ifMatch },
        ...withSignal(options.signal),
      }),
  )

  const updatedSummary = isRecord(response)
    ? parseSummaryOne(response.collection)
    : null

  return {
    ...playlist,
    updatedAt: new Date().toISOString(),
    name: updatedSummary ? updatedSummary.title : title,
    description: updatedSummary
      ? updatedSummary.description
      : playlist.description,
    visibility: updatedSummary
      ? updatedSummary.visibility
      : summary.visibility,
    remoteVersion: updatedSummary ? updatedSummary.version : summary.version,
    remoteEtag: null,
  }
}

export async function deleteSyncedCollectionRemote(
  client: DatacatClient,
  playlist: Playlist,
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  if (!playlist.remoteId) {
    throw new DatacatApiError('Collection is not synced')
  }
  const remoteId = playlist.remoteId
  try {
    await withFreshCollectionEtag(client, remoteId, options.signal, (ifMatch) =>
      client.requestJson(`/account/collections/${remoteId}`, {
        method: 'DELETE',
        headers: { 'If-Match': ifMatch },
        ...withSignal(options.signal),
      }),
    )
  } catch (error) {
    if (error instanceof DatacatApiError && error.status === 404) {
      return
    }
    throw error
  }
}

export async function addCollectionItemRemote(
  client: DatacatClient,
  playlist: Playlist,
  characterId: string,
  options: { signal?: AbortSignal } = {},
): Promise<Playlist> {
  if (!playlist.remoteId) return playlist
  await client.requestJson(
    `/account/collections/${playlist.remoteId}/items/${characterId}`,
    { method: 'PUT', ...withSignal(options.signal) },
  )
  return {
    ...playlist,
    updatedAt: new Date().toISOString(),
    remoteVersion: null,
    remoteEtag: null,
  }
}

export async function removeCollectionItemRemote(
  client: DatacatClient,
  playlist: Playlist,
  characterId: string,
  options: { signal?: AbortSignal } = {},
): Promise<Playlist> {
  if (!playlist.remoteId) return playlist
  await client.requestJson(
    `/account/collections/${playlist.remoteId}/items/${characterId}`,
    { method: 'DELETE', ...withSignal(options.signal) },
  )
  return {
    ...playlist,
    updatedAt: new Date().toISOString(),
    remoteVersion: null,
    remoteEtag: null,
  }
}

export async function resolveCollisionMerge(
  client: DatacatClient,
  collision: CollectionNameCollision,
  options: {
    signal?: AbortSignal | undefined
    accountId?: string | null | undefined
    lookupCharacter?: ((id: string) => CatalogCharacter | undefined) | undefined
    onBound?: ((bound: Playlist) => Promise<void> | void) | undefined
  } = {},
): Promise<Playlist> {
  const detail = await fetchCollectionDetail(client, collision.remote.id, {
    signal: options.signal,
  })
  const accountId =
    typeof options.accountId === 'string' && options.accountId.trim()
      ? options.accountId.trim().toLowerCase()
      : undefined
  let merged = linkAndMergeLocal(
    collision.local,
    detail.summary,
    detail.characterIds,
  )
  if (options.lookupCharacter) {
    const existingById = new Map(merged.cards.map((c) => [c.id, c]))
    merged = {
      ...merged,
      cards: merged.characterIds.map((id) =>
        cardForId(id, existingById, options.lookupCharacter),
      ),
    }
  }
  merged = {
    ...merged,
    updatedAt: new Date().toISOString(),
    remoteEtag: detail.etag,
    ...(accountId !== undefined ? { remoteAccountId: accountId } : {}),
    remoteOrigin: 'local',
  }

  await options.onBound?.(merged)

  const pending = localOnlyCharacterIds(merged, detail.characterIds)
  let pushedCount = 0
  for (const characterId of pending) {
    try {
      await client.requestJson(
        `/account/collections/${collision.remote.id}/items/${characterId}`,
        { method: 'PUT', ...withSignal(options.signal) },
      )
      pushedCount += 1
    } catch (error) {
      if (isSkippableItemError(error)) continue
      throw error
    }
  }

  if (pushedCount > 0) {
    return {
      ...merged,
      remoteVersion: null,
      remoteEtag: null,
    }
  }
  return merged
}

export async function resolveCollisionKeepBoth(
  client: DatacatClient,
  collision: CollectionNameCollision,
  playlists: Playlist[],
  options: {
    signal?: AbortSignal | undefined
    accountId?: string | null | undefined
    lookupCharacter?: ((id: string) => CatalogCharacter | undefined) | undefined
  } = {},
): Promise<{ mirror: Playlist; renamedLocal: Playlist }> {
  const detail = await fetchCollectionDetail(client, collision.remote.id, {
    signal: options.signal,
  })
  const accountId =
    typeof options.accountId === 'string' && options.accountId.trim()
      ? options.accountId.trim().toLowerCase()
      : undefined
  const emptyMap = new Map<string, PlaylistCard>()
  const base = createPlaylist(detail.summary.title)
  const mirror: Playlist = {
    ...base,
    updatedAt: new Date().toISOString(),
    description: detail.summary.description,
    visibility: detail.summary.visibility,
    syncMode: 'synced',
    remoteId: detail.summary.id,
    remoteVersion: detail.summary.version,
    remoteEtag: detail.etag,
    ...(accountId !== undefined ? { remoteAccountId: accountId } : {}),
    remoteOrigin: 'mirror',
    characterIds: detail.characterIds,
    cards: detail.characterIds.map((id) =>
      cardForId(id, emptyMap, options.lookupCharacter),
    ),
  }
  const renamedLocal: Playlist = {
    ...renameLocalForKeepSeparate(collision.local, playlists),
    updatedAt: new Date().toISOString(),
  }
  return { mirror, renamedLocal }
}
