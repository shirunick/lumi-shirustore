import {
  canReadCollections,
  canReadFollows,
  canWriteCollections,
  canWriteFollows,
} from '../../shared/library-scopes'
import { isRecord } from '../../shared/protocol'

type DatacatAccount = {
  uuid: string | null
  username: string | null
  displayName: string | null
  userType: string | null
}

export type AccountSession = {
  accountState: 'unlinked' | 'linked_anonymous' | 'logged_in'
  account: DatacatAccount | null
  scopes: string[]
  expiresAt: string | null
  followsEtag: string | null
  collectionsEtag: string | null
}

export function emptyAccountSession(): AccountSession {
  return {
    accountState: 'unlinked',
    account: null,
    scopes: [],
    expiresAt: null,
    followsEtag: null,
    collectionsEtag: null,
  }
}

export function parseAccount(value: unknown): DatacatAccount | null {
  if (!isRecord(value)) return null
  return {
    uuid: typeof value.uuid === 'string' ? value.uuid : null,
    username: typeof value.username === 'string' ? value.username : null,
    displayName: typeof value.displayName === 'string' ? value.displayName : null,
    userType: typeof value.userType === 'string' ? value.userType : null,
  }
}

export function parseScopes(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((row) => String(row || '').trim())
    .filter(Boolean)
}

export function sessionFromTokenPayload(
  data: Record<string, unknown>,
): AccountSession {
  const accountState =
    data.accountState === 'logged_in' || data.accountState === 'linked_anonymous'
      ? data.accountState
      : 'unlinked'
  return {
    accountState,
    account: parseAccount(data.account),
    scopes: parseScopes(data.scopes),
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    followsEtag: null,
    collectionsEtag: null,
  }
}

export function isLoggedIn(session: AccountSession): boolean {
  return session.accountState === 'logged_in'
}

export function sessionLabel(session: AccountSession): string {
  if (!isLoggedIn(session)) return 'Link Datacat'
  return (
    session.account?.displayName ||
    session.account?.username ||
    'Datacat account'
  )
}

export function sessionCapabilities(session: AccountSession) {
  return {
    followsRead: canReadFollows(session.scopes),
    followsWrite: canWriteFollows(session.scopes),
    collectionsRead: canReadCollections(session.scopes),
    collectionsWrite: canWriteCollections(session.scopes),
  }
}
