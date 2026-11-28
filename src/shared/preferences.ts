import { isRecord } from './protocol'
import { isUuid } from './uuid'

export type ShiruPreferences = {
  syncFollows: boolean
  updatedAt: string
  linkedAccountUuid?: string
  followsEtag?: string
  collectionsEtag?: string
  followsBootstrapped?: boolean
  ignoredRemoteCollectionIds?: string[]
}

const STORAGE_KEY = 'shirustore:preferences'

export function defaultPreferences(): ShiruPreferences {
  return { syncFollows: false, updatedAt: '' }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function normalizeIgnoredRemoteIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    const id = typeof item === 'string' ? item.trim().toLowerCase() : ''
    if (!isUuid(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function addIgnoredRemoteId(
  current: readonly string[] | undefined,
  remoteId: string | null | undefined,
): string[] {
  const clean = normalizeIgnoredRemoteIds(current)
  const id = typeof remoteId === 'string' ? remoteId.trim().toLowerCase() : ''
  if (!isUuid(id) || clean.includes(id)) return clean
  return [...clean, id]
}

export function removeIgnoredRemoteIds(
  current: readonly string[] | undefined,
  remoteIds: Iterable<string>,
): string[] {
  const drop = new Set<string>()
  for (const raw of remoteIds) {
    const id = raw.trim().toLowerCase()
    if (isUuid(id)) drop.add(id)
  }
  if (!drop.size) return normalizeIgnoredRemoteIds(current)
  return normalizeIgnoredRemoteIds(current).filter((id) => !drop.has(id))
}

export function normalizePreferences(value: unknown): ShiruPreferences {
  const base = defaultPreferences()
  if (!isRecord(value)) return base
  const linkedAccountUuid = nonEmptyString(value.linkedAccountUuid)?.toLowerCase()
  const followsEtag = nonEmptyString(value.followsEtag)
  const collectionsEtag = nonEmptyString(value.collectionsEtag)
  const followsBootstrapped =
    value.followsBootstrapped === true ? true : undefined
  const ignoredRemoteCollectionIds = normalizeIgnoredRemoteIds(
    value.ignoredRemoteCollectionIds,
  )
  return {
    syncFollows:
      typeof value.syncFollows === 'boolean'
        ? value.syncFollows
        : base.syncFollows,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    ...(linkedAccountUuid !== undefined ? { linkedAccountUuid } : {}),
    ...(followsEtag !== undefined ? { followsEtag } : {}),
    ...(collectionsEtag !== undefined ? { collectionsEtag } : {}),
    ...(followsBootstrapped !== undefined ? { followsBootstrapped } : {}),
    ...(ignoredRemoteCollectionIds.length
      ? { ignoredRemoteCollectionIds }
      : {}),
  }
}

export function mergePreferences(
  remote: ShiruPreferences,
  local: ShiruPreferences,
): ShiruPreferences {
  return local.updatedAt > remote.updatedAt ? local : remote
}

export function loadPreferences(
  storage: Pick<Storage, 'getItem'> = localStorage,
): ShiruPreferences {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return defaultPreferences()
    return normalizePreferences(JSON.parse(raw))
  } catch {
    return defaultPreferences()
  }
}

export function savePreferences(
  preferences: ShiruPreferences,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(normalizePreferences(preferences)))
}
