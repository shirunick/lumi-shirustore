import type { CatalogCharacter, Paging } from '../../shared/character'
import type { FollowedCreator } from '../../shared/followed-creators'
import type { ImportRecord } from '../../shared/import-index'
import type { Playlist } from '../../shared/playlists'
import type { ShiruPreferences } from '../../shared/preferences'
import type { CatalogTag } from '../../shared/tags'
import type { DatacatClient } from '../api/datacat-client'
import type { UserStoreClient } from '../api/user-store'
import type { AccountSession } from './account-session'
import type { CharacterCache } from './character-cache'
import type { FollowedRailLoader } from './followed-rail'

export type ShellTabId = 'discover' | 'browse' | 'library' | 'collections'

export const SHELL_TABS: Array<{ id: ShellTabId; label: string }> = [
  { id: 'discover', label: 'Discover' },
  { id: 'browse', label: 'Browse' },
  { id: 'library', label: 'Library' },
  { id: 'collections', label: 'Shelf' },
]

export const EMPTY_PAGING: Paging = { hasMore: false, nextOffset: 0 }
export const PAGE_TARGET = 24
export const MAX_FILTER_PAGES = 4

export type PreferencesPatch = {
  [K in keyof ShiruPreferences]?: ShiruPreferences[K] | null | undefined
}

export function createChildAbort(
  parent: AbortSignal,
  current: AbortController | null,
): AbortController {
  current?.abort()
  const next = new AbortController()
  if (parent.aborted) {
    next.abort()
  } else {
    parent.addEventListener('abort', () => next.abort(), { once: true })
  }
  return next
}

export type ShellContext = {
  readonly root: HTMLElement
  readonly content: HTMLElement
  readonly client: DatacatClient
  readonly userStore: UserStoreClient
  readonly characterCache: CharacterCache
  readonly followedRail: FollowedRailLoader
  readonly signal: AbortSignal

  getActiveTab(): ShellTabId
  activateTab(id: ShellTabId, options?: { skipLoad?: boolean }): void
  syncRefreshVisibility(): void

  isStoreReady(): boolean

  getPlaylists(): Playlist[]
  setPlaylistsInMemory(next: Playlist[]): void
  persistPlaylists(next: Playlist[]): Promise<void>

  getImports(): ImportRecord[]
  persistImports(next: ImportRecord[]): Promise<void>
  withoutImported(rows: CatalogCharacter[]): CatalogCharacter[]

  getFollows(): FollowedCreator[]
  setFollowsInMemory(next: FollowedCreator[]): void
  persistFollows(next: FollowedCreator[]): Promise<void>

  getPreferences(): ShiruPreferences
  setPreferencesInMemory(next: ShiruPreferences): void
  persistPreferences(patch: PreferencesPatch): Promise<void>

  getAccountSession(): AccountSession
  setAccountSession(next: AccountSession): void

  getKnownTags(): CatalogTag[]
  setKnownTags(next: CatalogTag[]): void

  setStatus(message: string, error?: boolean): void
  runTask(promise: Promise<unknown>): void
  childSignal(current: AbortController | null): AbortController
}
