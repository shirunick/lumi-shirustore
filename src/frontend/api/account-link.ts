import { ACCOUNT_LINK_SCOPES } from '../../shared/library-scopes'
import { isRecord } from '../../shared/protocol'
import {
  emptyAccountSession,
  parseAccount,
  parseScopes,
  sessionFromTokenPayload,
  type AccountSession,
} from '../state/account-session'
import { DatacatApiError, DatacatClient } from './datacat-client'

export type AccountLinkStart = {
  linkId: string
  userCode: string
  authorizationUri: string
  authorizationUriComplete: string
  expiresIn: number
  interval: number
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function startAccountLink(
  client: DatacatClient,
  options: { signal?: AbortSignal } = {},
): Promise<AccountLinkStart> {
  const data = await client.requestJson('/account-links', {
    method: 'POST',
    body: {
      scopes: [...ACCOUNT_LINK_SCOPES],
    },
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (!isRecord(data)) throw new DatacatApiError('Invalid account-link response')
  const linkId = String(data.linkId || '').trim()
  const userCode = String(data.userCode || '').trim()
  const authorizationUri = String(data.authorizationUri || '').trim()
  const authorizationUriComplete = String(
    data.authorizationUriComplete || data.verificationUriComplete || '',
  ).trim()
  if (!linkId || !userCode || !authorizationUriComplete) {
    throw new DatacatApiError('Incomplete account-link response')
  }
  return {
    linkId,
    userCode,
    authorizationUri: authorizationUri || authorizationUriComplete,
    authorizationUriComplete,
    expiresIn: Math.max(30, Number(data.expiresIn) || 300),
    interval: Math.max(1, Number(data.interval) || 2),
  }
}

const PENDING_LINK_CODES = new Set([
  'LINK_PENDING',
  'AUTHORIZATION_PENDING',
  'ACCOUNT_LINK_PENDING',
  'PENDING',
])

const BACKOFF_LINK_CODES = new Set([
  'RATE_LIMITED',
  'CLIENT_API_RATE_LIMITED',
  'SLOW_DOWN',
])

export async function pollAccountLinkToken(
  client: DatacatClient,
  link: AccountLinkStart,
  options: {
    signal?: AbortSignal
    onPending?: () => void
  } = {},
): Promise<AccountSession> {
  const deadline = Date.now() + link.expiresIn * 1000
  let intervalSec = link.interval
  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    const baseWaitMs = Math.max(1000, intervalSec * 1000)
    try {
      const data = await client.requestJson(
        `/account-links/${link.linkId}/token`,
        {
          method: 'POST',
          body: {},
          ...(options.signal ? { signal: options.signal } : {}),
        },
      )
      if (isRecord(data)) {
        const statusStr = String(data.status || '').toLowerCase()
        if (
          data.tokenStored !== true &&
          (statusStr === 'pending' || statusStr === 'waiting')
        ) {
          options.onPending?.()
          await sleep(baseWaitMs, options.signal)
          continue
        }
      }
      if (!isRecord(data) || data.tokenStored !== true) {
        throw new DatacatApiError('Account link token was not stored')
      }
      return sessionFromTokenPayload(data)
    } catch (error) {
      if (error instanceof DatacatApiError) {
        if (
          PENDING_LINK_CODES.has(error.code) ||
          error.status === 428
        ) {
          options.onPending?.()
          await sleep(baseWaitMs, options.signal)
          continue
        }
        if (error.status === 429 || BACKOFF_LINK_CODES.has(error.code)) {
          options.onPending?.()
          const retrySec = error.retryAfter ?? Math.max(intervalSec + 5, 5)
          if (error.code === 'SLOW_DOWN') {
            intervalSec = Math.min(30, intervalSec + 5)
          }
          await sleep(retrySec * 1000, options.signal)
          continue
        }
        if (error.status === 410) {
          throw new DatacatApiError(
            'The Datacat link code expired. Start a new link.',
            { code: error.code, status: 410 },
          )
        }
        if (error.status === 403) {
          throw new DatacatApiError(
            error.message || 'The Datacat link request was denied.',
            { code: error.code, status: 403 },
          )
        }
      }
      throw error
    }
  }
  throw new DatacatApiError('Account link timed out', { code: 'LINK_TIMEOUT' })
}

export async function fetchAccountStatus(
  client: DatacatClient,
  options: { signal?: AbortSignal } = {},
): Promise<AccountSession> {
  const req = {
    ...(options.signal ? { signal: options.signal } : {}),
  }
  const data = await client.requestJson('/account/status', req)
  if (!isRecord(data)) return emptyAccountSession()
  const accountState =
    data.accountState === 'logged_in' ||
    data.accountState === 'linked_anonymous' ||
    data.accountState === 'unlinked'
      ? data.accountState
      : 'unlinked'
  if (accountState === 'unlinked') return emptyAccountSession()
  let scopes: string[] = []
  let expiresAt: string | null = null
  try {
    const account = await client.requestJson('/account', req)
    if (isRecord(account) && isRecord(account.client)) {
      scopes = parseScopes(account.client.scopes)
      if (typeof account.client.expiresAt === 'string') {
        expiresAt = account.client.expiresAt
      }
    }
  } catch (error) {
    if (
      error instanceof DatacatApiError &&
      (error.status === 401 || error.status === 403)
    ) {
      return emptyAccountSession()
    }
    scopes = []
  }
  return {
    accountState,
    account: parseAccount(data.account),
    scopes,
    expiresAt,
    followsEtag: null,
    collectionsEtag: null,
  }
}

export async function disconnectAccount(
  client: DatacatClient,
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  await client.requestJsonRaw('/account', {
    method: 'DELETE',
    ...(options.signal ? { signal: options.signal } : {}),
    allowStatuses: [200, 204, 401],
  })
}
