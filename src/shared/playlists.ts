import type { CatalogCharacter } from './character'
import { isRecord } from './protocol'
import { parseScore } from './score'
import { isUuid } from './uuid'

export type PlaylistCard = {
  id: string
  name: string
  creatorName: string
  creatorRef: string
  imageUrl: string
  tags: string[]
  score: number | null
}

type PlaylistSyncMode = 'local' | 'synced'
type PlaylistRemoteOrigin = 'mirror' | 'local'

export type Playlist = {
  id: string
  name: string
  characterIds: string[]
  cards: PlaylistCard[]
  createdAt: string
  updatedAt?: string
  syncMode: PlaylistSyncMode
  remoteId: string | null
  remoteVersion: string | null
  remoteEtag: string | null
  description: string | null
  visibility: 'private' | 'published' | null
  remoteAccountId?: string
  remoteOrigin?: PlaylistRemoteOrigin
  unlinkedRemoteId?: string
}

const STORAGE_KEY = 'shirustore:playlists'

function newId(): string {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function localDefaults(): Pick<
  Playlist,
  | 'syncMode'
  | 'remoteId'
  | 'remoteVersion'
  | 'remoteEtag'
  | 'description'
  | 'visibility'
> {
  return {
    syncMode: 'local',
    remoteId: null,
    remoteVersion: null,
    remoteEtag: null,
    description: null,
    visibility: null,
  }
}

export function playlistCardFromCharacter(
  character: CatalogCharacter,
): PlaylistCard {
  return {
    id: character.id,
    name: character.name,
    creatorName: character.creatorName,
    creatorRef: character.creatorRef,
    imageUrl: character.imageUrl,
    tags: [...character.tags],
    score: character.score,
  }
}

export function characterFromPlaylistCard(
  card: PlaylistCard,
): CatalogCharacter {
  return {
    id: card.id,
    name: card.name,
    description: '',
    firstMessage: '',
    creatorName: card.creatorName,
    creatorRef: card.creatorRef || '',
    imageUrl: card.imageUrl,
    tags: [...card.tags],
    score: card.score,
  }
}

function normalizePlaylistCard(value: unknown): PlaylistCard | null {
  if (!isRecord(value)) return null
  const id = String(value.id || '').trim().toLowerCase()
  if (!isUuid(id)) return null
  const tags = Array.isArray(value.tags)
    ? value.tags.map((tag) => String(tag || '').trim()).filter(Boolean)
    : []
  return {
    id,
    name: String(value.name || 'Character').trim() || 'Character',
    creatorName: String(value.creatorName || '').trim() || 'Unknown creator',
    creatorRef: String(value.creatorRef || '').trim().toLowerCase(),
    imageUrl: String(value.imageUrl || '').trim(),
    tags,
    score: parseScore(value.score),
  }
}

function normalizeSyncMode(value: unknown): PlaylistSyncMode {
  return value === 'synced' ? 'synced' : 'local'
}

function normalizeVisibility(
  value: unknown,
): 'private' | 'published' | null {
  if (value === 'private' || value === 'published') return value
  return null
}

export function normalizePlaylist(value: unknown): Playlist | null {
  if (!isRecord(value)) return null
  const id = String(value.id || '').trim()
  const name = String(value.name || '').trim()
  if (!id || !name) return null
  const cardsRaw = Array.isArray(value.cards) ? value.cards : []
  const cards = cardsRaw
    .map(normalizePlaylistCard)
    .filter((row): row is PlaylistCard => row !== null)
  const byId = new Map(cards.map((card) => [card.id, card]))
  const fromIds = Array.isArray(value.characterIds)
    ? value.characterIds
        .map((row) => String(row || '').trim().toLowerCase())
        .filter(isUuid)
    : []
  for (const characterId of fromIds) {
    if (byId.has(characterId)) continue
    byId.set(characterId, {
      id: characterId,
      name: 'Saved character',
      creatorName: '',
      creatorRef: '',
      imageUrl: '',
      tags: [],
      score: null,
    })
  }
  const characterIds = [...byId.keys()]
  const remoteIdRaw = String(value.remoteId || '').trim().toLowerCase()
  const remoteId = isUuid(remoteIdRaw) ? remoteIdRaw : null
  const requestedMode =
    id === 'starter_saved' ? 'local' : normalizeSyncMode(value.syncMode)
  const syncMode: PlaylistSyncMode =
    remoteId && requestedMode === 'synced' ? 'synced' : 'local'
  const updatedAt =
    typeof value.updatedAt === 'string' && value.updatedAt.trim()
      ? value.updatedAt.trim()
      : undefined
  const remoteAccountRaw =
    typeof value.remoteAccountId === 'string'
      ? value.remoteAccountId.trim().toLowerCase()
      : ''
  const remoteAccountId =
    syncMode === 'synced' && isUuid(remoteAccountRaw)
      ? remoteAccountRaw
      : undefined
  const remoteOrigin: PlaylistRemoteOrigin | undefined =
    syncMode === 'synced' &&
    (value.remoteOrigin === 'mirror' || value.remoteOrigin === 'local')
      ? value.remoteOrigin
      : undefined
  const unlinkedRaw =
    typeof value.unlinkedRemoteId === 'string'
      ? value.unlinkedRemoteId.trim().toLowerCase()
      : ''
  const unlinkedRemoteId =
    syncMode === 'local' && id !== 'starter_saved' && isUuid(unlinkedRaw)
      ? unlinkedRaw
      : undefined
  return {
    id,
    name,
    characterIds,
    cards: characterIds
      .map((characterId) => byId.get(characterId))
      .filter((row): row is PlaylistCard => row !== undefined),
    createdAt: String(value.createdAt || new Date().toISOString()),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    syncMode,
    remoteId: syncMode === 'synced' ? remoteId : null,
    remoteVersion:
      syncMode === 'synced' &&
      typeof value.remoteVersion === 'string' &&
      value.remoteVersion.trim()
        ? value.remoteVersion.trim()
        : null,
    remoteEtag:
      syncMode === 'synced' &&
      typeof value.remoteEtag === 'string' &&
      value.remoteEtag.trim()
        ? value.remoteEtag.trim()
        : null,
    description: typeof value.description === 'string' ? value.description : null,
    visibility:
      syncMode === 'synced' ? normalizeVisibility(value.visibility) : null,
    ...(remoteAccountId !== undefined ? { remoteAccountId } : {}),
    ...(remoteOrigin !== undefined ? { remoteOrigin } : {}),
    ...(unlinkedRemoteId !== undefined ? { unlinkedRemoteId } : {}),
  }
}

export function loadPlaylists(
  storage: Pick<Storage, 'getItem'> = localStorage,
): Playlist[] {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return defaultPlaylists()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return defaultPlaylists()
    const list = parsed
      .map(normalizePlaylist)
      .filter((row): row is Playlist => row !== null)
    return list.length ? list : defaultPlaylists()
  } catch {
    return defaultPlaylists()
  }
}

export function savePlaylists(
  playlists: Playlist[],
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  const clean = playlists
    .map(normalizePlaylist)
    .filter((row): row is Playlist => row !== null)
  storage.setItem(STORAGE_KEY, JSON.stringify(clean))
}

export function createPlaylist(name: string): Playlist {
  return {
    id: newId(),
    name: name.trim() || 'Collection',
    characterIds: [],
    cards: [],
    createdAt: new Date().toISOString(),
    ...localDefaults(),
  }
}

export function addToPlaylist(
  playlists: Playlist[],
  playlistId: string,
  character: CatalogCharacter | string,
): Playlist[] {
  const card =
    typeof character === 'string'
      ? normalizePlaylistCard({ id: character, name: 'Saved character' })
      : playlistCardFromCharacter(character)
  if (!card) return playlists
  const now = new Date().toISOString()
  return playlists.map((playlist) => {
    if (playlist.id !== playlistId) return playlist
    if (playlist.characterIds.includes(card.id)) {
      return {
        ...playlist,
        updatedAt: now,
        cards: playlist.cards.map((existing) =>
          existing.id === card.id ? card : existing,
        ),
      }
    }
    return {
      ...playlist,
      updatedAt: now,
      characterIds: [...playlist.characterIds, card.id],
      cards: [...playlist.cards, card],
    }
  })
}

export function removeFromPlaylist(
  playlists: Playlist[],
  playlistId: string,
  characterId: string,
): Playlist[] {
  const id = characterId.trim().toLowerCase()
  if (!isUuid(id)) return playlists
  const now = new Date().toISOString()
  return playlists.map((playlist) => {
    if (playlist.id !== playlistId) return playlist
    if (!playlist.characterIds.includes(id)) return playlist
    return {
      ...playlist,
      updatedAt: now,
      characterIds: playlist.characterIds.filter((row) => row !== id),
      cards: playlist.cards.filter((card) => card.id !== id),
    }
  })
}

export function deletePlaylist(
  playlists: Playlist[],
  playlistId: string,
): Playlist[] {
  if (playlistId === 'starter_saved') {
    return playlists.map((playlist) =>
      playlist.id === 'starter_saved'
        ? {
            ...playlist,
            characterIds: [],
            cards: [],
          }
        : playlist,
    )
  }
  const next = playlists.filter((playlist) => playlist.id !== playlistId)
  return next.length ? next : defaultPlaylists()
}

export function isStubPlaylistCard(card: PlaylistCard): boolean {
  return (
    !card.imageUrl &&
    (card.name === 'Saved character' || !card.creatorName || card.creatorName === 'Unknown creator')
  )
}

export function hydratePlaylistCharacters(
  playlists: Playlist[],
  characters: readonly CatalogCharacter[],
): { playlists: Playlist[]; changed: boolean } {
  if (!characters.length) return { playlists, changed: false }
  const byId = new Map(
    characters.map((ch) => [ch.id.toLowerCase(), playlistCardFromCharacter(ch)]),
  )
  let changed = false
  const next = playlists.map((playlist) => {
    let rowChanged = false
    const cards = playlist.cards.map((card) => {
      const rich = byId.get(card.id)
      if (!rich) return card
      if (
        card.name === rich.name &&
        card.imageUrl === rich.imageUrl &&
        card.creatorName === rich.creatorName &&
        card.creatorRef === rich.creatorRef &&
        card.score === rich.score
      ) {
        return card
      }
      rowChanged = true
      return rich
    })
    if (!rowChanged) return playlist
    changed = true
    return { ...playlist, cards }
  })
  return { playlists: changed ? next : playlists, changed }
}

export function mergePlaylistLists(
  primary: Playlist[],
  secondary: Playlist[],
): Playlist[] {
  const byId = new Map<string, Playlist>()
  for (const list of [...primary, ...secondary]) {
    const normalized = normalizePlaylist(list)
    if (!normalized) continue
    const existing = byId.get(normalized.id)
    if (!existing) {
      byId.set(normalized.id, normalized)
      continue
    }
    const existingStamp = existing.updatedAt || ''
    const incomingStamp = normalized.updatedAt || ''
    const winner = incomingStamp > existingStamp ? normalized : existing
    const loser = winner === existing ? normalized : existing
    const updatedAt = winner.updatedAt || loser.updatedAt
    const unlinkedRemoteId =
      winner.syncMode === 'local'
        ? winner.unlinkedRemoteId ??
          (loser.syncMode === 'local' ? loser.unlinkedRemoteId : undefined)
        : undefined
    const { unlinkedRemoteId: _dropUnlinked, ...winnerRest } = winner
    let merged: Playlist = {
      ...winnerRest,
      name: winner.name || loser.name,
      createdAt:
        existing.createdAt <= normalized.createdAt
          ? existing.createdAt
          : normalized.createdAt,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      syncMode: winner.syncMode,
      remoteId: winner.syncMode === 'synced' ? winner.remoteId : null,
      remoteVersion:
        winner.syncMode === 'synced'
          ? winner.remoteVersion || loser.remoteVersion
          : null,
      remoteEtag:
        winner.syncMode === 'synced'
          ? winner.remoteEtag || loser.remoteEtag
          : null,
      description: winner.description ?? loser.description,
      visibility:
        winner.syncMode === 'synced'
          ? winner.visibility ?? loser.visibility
          : null,
      ...(unlinkedRemoteId !== undefined ? { unlinkedRemoteId } : {}),
    }
    for (const card of loser.cards) {
      const currentCard = merged.cards.find((c) => c.id === card.id)
      if (currentCard && !isStubPlaylistCard(currentCard)) continue
      merged = addToPlaylist([merged], merged.id, characterFromPlaylistCard(card))[0]!
    }
    if (updatedAt !== undefined) {
      merged = { ...merged, updatedAt }
    } else {
      delete merged.updatedAt
    }
    byId.set(normalized.id, merged)
  }
  if (!byId.has('starter_saved')) {
    byId.set('starter_saved', defaultPlaylists()[0]!)
  }
  return [...byId.values()].sort((a, b) => {
    if (a.id === 'starter_saved') return -1
    if (b.id === 'starter_saved') return 1
    return b.createdAt.localeCompare(a.createdAt)
  })
}

export function defaultPlaylists(): Playlist[] {
  return [
    {
      id: 'starter_saved',
      name: 'Saved from Hunt',
      characterIds: [],
      cards: [],
      createdAt: new Date(0).toISOString(),
      ...localDefaults(),
    },
  ]
}
