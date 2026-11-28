import { mergeFollowLists, type RemoteFollowItem } from '../../shared/follows-merge'
import type { FollowedCreator } from '../../shared/followed-creators'
import { isRecord } from '../../shared/protocol'
import { isDatacatCreatorRef } from '../../shared/uuid'
import type { AccountSession } from '../state/account-session'
import { sessionCapabilities } from '../state/account-session'
import { DatacatApiError, DatacatClient } from './datacat-client'
import { collectCursorPages } from './library-paging'

function parseFollowItems(data: unknown): RemoteFollowItem[] {
  if (!isRecord(data) || !Array.isArray(data.items)) return []
  return data.items
    .map((row) => {
      if (!isRecord(row)) return null
      const creatorRef = String(row.creatorRef || '')
        .trim()
        .toLowerCase()
      if (!creatorRef) return null
      return {
        creatorRef,
        followedAt:
          typeof row.followedAt === 'string' ? row.followedAt : null,
      }
    })
    .filter((row): row is RemoteFollowItem => row !== null)
}

function isSkippableFollowError(error: unknown): boolean {
  if (!(error instanceof DatacatApiError)) return false
  return (
    error.status === 404 ||
    error.status === 410 ||
    error.status === 423 ||
    error.code === 'CREATOR_NOT_FOUND' ||
    error.code === 'SOURCE_DISABLED' ||
    error.code === 'DELETED_CONTENT_BLACKOUT' ||
    error.code === 'CONTENT_UNDER_MODERATION'
  )
}

export async function listAllFollows(
  client: DatacatClient,
  options: {
    etag?: string | null | undefined
    signal?: AbortSignal | undefined
  } = {},
): Promise<{
  items: RemoteFollowItem[]
  etag: string | null
  notModified: boolean
}> {
  const collected = await collectCursorPages(client, '/account/follows', {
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
  const byRef = new Map<string, RemoteFollowItem>()
  for (const page of collected.pages) {
    for (const item of parseFollowItems(page)) {
      if (!byRef.has(item.creatorRef)) {
        byRef.set(item.creatorRef, item)
      }
    }
  }
  return {
    items: [...byRef.values()],
    etag: collected.etag,
    notModified: false,
  }
}

export async function syncFollowsOnLogin(
  client: DatacatClient,
  session: AccountSession,
  local: FollowedCreator[],
  options: {
    signal?: AbortSignal | undefined
    pushLocalOnly?: boolean | undefined
    force?: boolean | undefined
  } = {},
): Promise<{
  follows: FollowedCreator[]
  session: AccountSession
  changed: boolean
}> {
  const caps = sessionCapabilities(session)
  if (!caps.followsRead) {
    return { follows: local, session, changed: false }
  }
  const accountId = session.account?.uuid?.toLowerCase() || null
  const initialOptIn = options.pushLocalOnly === true
  const etagToUse =
    initialOptIn || options.force ? null : session.followsEtag
  const usableLocal = local.filter((row) => isDatacatCreatorRef(row.ref))
  const droppedInvalid = usableLocal.length !== local.length

  const remote = await listAllFollows(client, {
    etag: etagToUse,
    signal: options.signal,
  })

  if (remote.notModified) {
    const unsynced = caps.followsWrite
      ? usableLocal.filter((row) => !row.syncedAccountId)
      : []
    if (!unsynced.length) {
      return {
        follows: usableLocal,
        session: { ...session, followsEtag: remote.etag },
        changed: droppedInvalid,
      }
    }
    let pushedAny = false
    const pushedRefs = new Set<string>()
    for (const row of unsynced) {
      try {
        await followRemote(client, row.ref, { signal: options.signal })
        pushedAny = true
        pushedRefs.add(row.ref)
      } catch (err) {
        if (isSkippableFollowError(err)) continue
      }
    }
    const updatedLocal = pushedRefs.size
      ? usableLocal.map((row) =>
          pushedRefs.has(row.ref) && accountId
            ? { ...row, syncedAccountId: accountId }
            : row,
        )
      : usableLocal
    return {
      follows: updatedLocal,
      session: {
        ...session,
        followsEtag: pushedAny ? null : remote.etag,
      },
      changed: pushedRefs.size > 0 || droppedInvalid,
    }
  }

  const { merged, localOnly } = mergeFollowLists(usableLocal, remote.items, {
    authoritativeRemote: !initialOptIn,
    accountId,
  })

  let nextFollows = merged
  let nextEtag = remote.etag
  if (caps.followsWrite && localOnly.length) {
    const pushedRefs = new Set<string>()
    for (const row of localOnly) {
      if (!isDatacatCreatorRef(row.ref)) continue
      try {
        await followRemote(client, row.ref, { signal: options.signal })
        pushedRefs.add(row.ref)
      } catch (err) {
        if (isSkippableFollowError(err)) continue
      }
    }
    if (pushedRefs.size > 0) {
      nextEtag = null
      if (accountId) {
        nextFollows = nextFollows.map((row) =>
          pushedRefs.has(row.ref)
            ? { ...row, syncedAccountId: accountId }
            : row,
        )
      }
    }
  }

  return {
    follows: nextFollows,
    session: { ...session, followsEtag: nextEtag },
    changed: true,
  }
}

export async function followRemote(
  client: DatacatClient,
  creatorRef: string,
  options: { signal?: AbortSignal | undefined } = {},
): Promise<void> {
  await client.requestJson('/account/follows', {
    method: 'POST',
    body: { creatorRef },
    ...(options.signal ? { signal: options.signal } : {}),
  })
}

export async function unfollowRemote(
  client: DatacatClient,
  creatorRef: string,
  options: { signal?: AbortSignal | undefined } = {},
): Promise<void> {
  await client.requestJson(
    `/account/follows/${encodeURIComponent(creatorRef)}`,
    {
      method: 'DELETE',
      ...(options.signal ? { signal: options.signal } : {}),
    },
  )
}

export async function refreshFollowsIfChanged(
  client: DatacatClient,
  session: AccountSession,
  local: FollowedCreator[],
  options: { signal?: AbortSignal | undefined } = {},
): Promise<{
  follows: FollowedCreator[]
  session: AccountSession
  changed: boolean
}> {
  return syncFollowsOnLogin(client, session, local, {
    signal: options.signal,
    pushLocalOnly: false,
  })
}
