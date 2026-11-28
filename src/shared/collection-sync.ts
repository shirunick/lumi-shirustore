import type { Playlist } from './playlists'
import { isUuid } from './uuid'

export type RemoteCollectionSummary = {
  id: string
  title: string
  description: string | null
  visibility: 'private' | 'published'
  version: string
}

export type CollectionNameCollision = {
  local: Playlist
  remote: RemoteCollectionSummary
}

function normalizeTitle(value: string): string {
  return value.trim().toLowerCase()
}

export function findCollectionCollisions(
  locals: Playlist[],
  remotes: RemoteCollectionSummary[],
  ignoredRemoteIds?: Iterable<string>,
): CollectionNameCollision[] {
  const handledRemoteIds = new Set<string>()
  for (const row of locals) {
    if (typeof row.remoteId === 'string' && isUuid(row.remoteId)) {
      handledRemoteIds.add(row.remoteId.toLowerCase())
    }
    if (typeof row.unlinkedRemoteId === 'string' && isUuid(row.unlinkedRemoteId)) {
      handledRemoteIds.add(row.unlinkedRemoteId.toLowerCase())
    }
  }
  if (ignoredRemoteIds) {
    for (const raw of ignoredRemoteIds) {
      const id = raw.trim().toLowerCase()
      if (isUuid(id)) handledRemoteIds.add(id)
    }
  }
  const localOnly = locals.filter(
    (row) =>
      row.id !== 'starter_saved' &&
      row.syncMode === 'local' &&
      !row.remoteId,
  )
  const byTitle = new Map<string, Playlist[]>()
  for (const local of localOnly) {
    const key = normalizeTitle(local.name)
    const list = byTitle.get(key) || []
    list.push(local)
    byTitle.set(key, list)
  }
  const collisions: CollectionNameCollision[] = []
  for (const remote of remotes) {
    if (handledRemoteIds.has(remote.id.toLowerCase())) continue
    const matches = byTitle.get(normalizeTitle(remote.title)) || []
    for (const local of matches) {
      collisions.push({ local, remote })
    }
  }
  return collisions
}

export function uniqueLocalTitle(
  desired: string,
  existing: Playlist[],
  excludeId?: string,
): string {
  const base = desired.trim() || 'Collection'
  const taken = new Set(
    existing
      .filter((row) => row.id !== excludeId)
      .map((row) => normalizeTitle(row.name)),
  )
  if (!taken.has(normalizeTitle(base))) return base
  let n = 2
  while (taken.has(normalizeTitle(`${base} (${n})`))) n += 1
  return `${base} (${n})`
}

export function renameLocalForKeepSeparate(
  local: Playlist,
  existing: Playlist[],
): Playlist {
  const renamed = uniqueLocalTitle(`${local.name} (local)`, existing, local.id)
  const next: Playlist = {
    ...local,
    name: renamed,
    syncMode: 'local',
    remoteId: null,
    remoteVersion: null,
    remoteEtag: null,
  }
  delete next.unlinkedRemoteId
  return next
}

export function linkAndMergeLocal(
  local: Playlist,
  remote: RemoteCollectionSummary,
  remoteCharacterIds: string[],
): Playlist {
  const ids = new Set(local.characterIds)
  for (const id of remoteCharacterIds) {
    if (isUuid(id)) ids.add(id.toLowerCase())
  }
  const characterIds = [...ids]
  const byId = new Map(local.cards.map((card) => [card.id, card]))
  for (const id of characterIds) {
    if (byId.has(id)) continue
    byId.set(id, {
      id,
      name: 'Saved character',
      creatorName: '',
      creatorRef: '',
      imageUrl: '',
      tags: [],
      score: null,
    })
  }
  const next: Playlist = {
    ...local,
    name: remote.title.trim() || local.name,
    description: remote.description,
    visibility: remote.visibility,
    syncMode: 'synced',
    remoteId: remote.id,
    remoteVersion: remote.version,
    remoteEtag: local.remoteEtag,
    characterIds,
    cards: characterIds
      .map((id) => byId.get(id))
      .filter((row): row is NonNullable<typeof row> => row !== undefined),
  }
  delete next.unlinkedRemoteId
  return next
}

export function downgradeMissingRemote(playlist: Playlist): Playlist {
  if (
    !playlist.remoteId &&
    playlist.syncMode === 'local' &&
    !playlist.unlinkedRemoteId
  ) {
    return playlist
  }
  const next: Playlist = {
    ...playlist,
    updatedAt: new Date().toISOString(),
    syncMode: 'local',
    remoteId: null,
    remoteVersion: null,
    remoteEtag: null,
    visibility: null,
  }
  delete next.remoteAccountId
  delete next.remoteOrigin
  delete next.unlinkedRemoteId
  return next
}

export function unlinkSyncedPlaylist(playlist: Playlist): Playlist {
  const priorRemoteId =
    typeof playlist.remoteId === 'string' && isUuid(playlist.remoteId)
      ? playlist.remoteId.toLowerCase()
      : playlist.unlinkedRemoteId
  const next: Playlist = {
    ...playlist,
    updatedAt: new Date().toISOString(),
    syncMode: 'local',
    remoteId: null,
    remoteVersion: null,
    remoteEtag: null,
    visibility: null,
    ...(priorRemoteId !== undefined ? { unlinkedRemoteId: priorRemoteId } : {}),
  }
  delete next.remoteAccountId
  delete next.remoteOrigin
  return next
}

export function detachForeignAccountPlaylists(
  playlists: Playlist[],
  previousAccountId: string,
): Playlist[] {
  const prev = previousAccountId.trim().toLowerCase()
  const out: Playlist[] = []
  for (const row of playlists) {
    if (row.syncMode !== 'synced' && !row.remoteId) {
      if (row.unlinkedRemoteId) {
        const cleaned = { ...row, updatedAt: new Date().toISOString() }
        delete cleaned.unlinkedRemoteId
        out.push(cleaned)
      } else {
        out.push(row)
      }
      continue
    }
    const belongsToPrev = !row.remoteAccountId || row.remoteAccountId === prev
    if (!belongsToPrev) {
      out.push(row)
      continue
    }
    if (row.remoteOrigin === 'mirror') {
      continue
    }
    out.push(downgradeMissingRemote(row))
  }
  return out.length ? out : playlists.filter((row) => row.id === 'starter_saved')
}

export function localOnlyCharacterIds(
  playlist: Playlist,
  remoteIds: readonly string[],
): string[] {
  const remote = new Set(
    remoteIds.map((id) => id.trim().toLowerCase()).filter(isUuid),
  )
  return playlist.characterIds.filter((id) => !remote.has(id))
}
