import type { FollowedCreator } from './followed-creators'
import { normalizeFollowedCreator } from './followed-creators'

export type RemoteFollowItem = {
  creatorRef: string
  followedAt: string | null
}

type MergeFollowOptions = {
  authoritativeRemote?: boolean
  accountId?: string | null
}

export function mergeFollowLists(
  local: FollowedCreator[],
  remote: RemoteFollowItem[],
  options: MergeFollowOptions = {},
): { merged: FollowedCreator[]; localOnly: FollowedCreator[] } {
  const accountId =
    typeof options.accountId === 'string' && options.accountId.trim()
      ? options.accountId.trim().toLowerCase()
      : undefined
  const remoteRefs = new Set(
    remote
      .map((row) => String(row.creatorRef || '').trim().toLowerCase())
      .filter(Boolean),
  )

  const byRef = new Map<string, FollowedCreator>()
  for (const row of local) {
    const normalized = normalizeFollowedCreator(row)
    if (!normalized) continue
    if (
      options.authoritativeRemote &&
      !remoteRefs.has(normalized.ref) &&
      (!accountId || normalized.syncedAccountId === accountId)
    ) {
      continue
    }
    byRef.set(normalized.ref, normalized)
  }

  for (const item of remote) {
    const ref = String(item.creatorRef || '')
      .trim()
      .toLowerCase()
    if (!ref) continue
    const existing = byRef.get(ref)
    const followedAt =
      (item.followedAt && String(item.followedAt).trim()) ||
      existing?.followedAt ||
      new Date().toISOString()
    byRef.set(ref, {
      ref,
      name: existing?.name || ref,
      followedAt,
      ...(accountId !== undefined ? { syncedAccountId: accountId } : {}),
    })
  }

  const localOnly = [...byRef.values()].filter((row) => !remoteRefs.has(row.ref))
  const merged = [...byRef.values()].sort((a, b) =>
    b.followedAt.localeCompare(a.followedAt),
  )
  return { merged, localOnly }
}

export function detachForeignAccountFollows(
  follows: FollowedCreator[],
  previousAccountId: string,
): FollowedCreator[] {
  const prev = previousAccountId.trim().toLowerCase()
  if (!prev) return follows
  return follows.filter((row) => row.syncedAccountId !== prev)
}
