import { isUuid } from '../shared/uuid'

export const INSTALLATION_KEY = 'shirustore.installation_id'
export const ACCESS_TOKEN_KEY = 'shirustore.access_token'
export const VERIFICATION_LEASE_KEY = 'shirustore.verification_lease'
const PLAYLISTS_KEY = 'shirustore.playlists'
const IMPORT_INDEX_KEY = 'shirustore.import_index'
const FOLLOWS_KEY = 'shirustore.followed_creators'
const FILTER_PRESETS_KEY = 'shirustore.filter_presets'
const PREFERENCES_KEY = 'shirustore.preferences'

export type UserStoreKey =
  | 'playlists'
  | 'imports'
  | 'follows'
  | 'filter_presets'
  | 'preferences'

export function userStoreEnclaveKey(key: UserStoreKey): string {
  if (key === 'playlists') return PLAYLISTS_KEY
  if (key === 'imports') return IMPORT_INDEX_KEY
  if (key === 'follows') return FOLLOWS_KEY
  if (key === 'preferences') return PREFERENCES_KEY
  return FILTER_PRESETS_KEY
}

export function verificationTransientKey(id: string): string | null {
  const safeId = String(id || '').trim().toLowerCase()
  if (!isUuid(safeId)) return null
  return `shirustore.verification.${safeId}`
}

export function accountLinkTransientKey(id: string): string | null {
  const safeId = String(id || '').trim().toLowerCase()
  if (!isUuid(safeId)) return null
  return `shirustore.account_link.${safeId}`
}
