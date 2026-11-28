import {
  DATACAT_API_ORIGIN,
  DATACAT_API_PREFIX,
  DATACAT_CLIENT_ID,
  EXTENSION_VERSION,
} from '../shared/constants'
import { isRecord } from '../shared/protocol'
import type {
  DatacatRequestHeaders,
  DatacatResponseType,
  HttpMethod,
} from '../shared/types'
import { UUID_PATTERN } from '../shared/uuid'
import { isAllowedDatacatPath } from './allowlist'
import {
  ACCESS_TOKEN_KEY,
  INSTALLATION_KEY,
  VERIFICATION_LEASE_KEY,
  accountLinkTransientKey,
  verificationTransientKey,
} from './enclave-keys'
import { uuidv7 } from './uuidv7'

export type DatacatCorsApi = {
  cors: (
    url: string,
    options?: {
      method?: string
      headers?: Record<string, string>
      body?: string
      responseType?: 'arraybuffer' | 'text'
      mediaType?: string
    },
  ) => Promise<unknown>
  enclave: {
    put: (key: string, value: string, userId?: string) => Promise<void>
    get: (key: string, userId?: string) => Promise<string | null>
    delete: (key: string, userId?: string) => Promise<boolean>
    has: (key: string, userId?: string) => Promise<boolean>
  }
}

type DatacatRequestInput = {
  path: string
  method?: HttpMethod
  body?: unknown
  responseType?: DatacatResponseType
  headers?: DatacatRequestHeaders
}

type DatacatProxyResult = {
  status: number
  data: unknown
  encoding: string | null
  headers: Record<string, string>
}

const ACCOUNT_LINK_TOKEN_RE = new RegExp(
  `^\\/account-links\\/(${UUID_PATTERN})\\/token$`,
  'i',
)

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (value === null || value === undefined || value === '') return {}
  try {
    const parsed: unknown = JSON.parse(String(value))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function parseBodyMaybeEmpty(value: unknown): unknown {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'object') return value
  const text = String(value).trim()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return parseJson(value)
  }
}

function pickResponseHeaders(raw: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {}
  const source = isRecord(raw.headers)
    ? raw.headers
    : isRecord(raw.header)
      ? raw.header
      : null
  let etag = typeof raw.etag === 'string' ? raw.etag.trim() : ''
  let retryAfter = ''
  if (source) {
    for (const [key, value] of Object.entries(source)) {
      let str = ''
      if (typeof value === 'string' && value.trim()) {
        str = value.trim()
      } else if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) {
        str = value[0].trim()
      }
      if (!str) continue
      headers[key] = str
      const lower = key.toLowerCase()
      if (lower === 'etag') etag = str
      else if (lower === 'retry-after') retryAfter = str
    }
  }
  if (etag) headers.ETag = etag
  if (retryAfter) headers['Retry-After'] = retryAfter
  return headers
}

async function getInstallationId(
  api: DatacatCorsApi,
  userId: string | undefined,
): Promise<string> {
  let value = String((await api.enclave.get(INSTALLATION_KEY, userId)) || '')
  if (!/^[A-Za-z0-9._:-]{16,160}$/.test(value)) {
    value = `lumiverse-${uuidv7()}`
    await api.enclave.put(INSTALLATION_KEY, value, userId)
  }
  return value
}

async function readVerificationLease(
  api: DatacatCorsApi,
  userId: string | undefined,
): Promise<{ token: string; expiresAt: string } | null> {
  const record = parseJson(await api.enclave.get(VERIFICATION_LEASE_KEY, userId))
  const token = String(record.token || '')
  const expiresAt = Date.parse(String(record.expiresAt || ''))
  if (
    !token.startsWith('dcv1v_') ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now() + 5000
  ) {
    await api.enclave.delete(VERIFICATION_LEASE_KEY, userId)
    return null
  }
  return { token, expiresAt: new Date(expiresAt).toISOString() }
}

const CARD_OR_AVATAR_RE = new RegExp(
  `^\\/characters\\/${UUID_PATTERN}\\/(?:card|avatar)(?:\\?.*)?$`,
  'i',
)
const VERIFICATION_TOKEN_RE = new RegExp(
  `^\\/verifications\\/(${UUID_PATTERN})\\/token$`,
  'i',
)

async function buildDatacatHeaders(
  api: DatacatCorsApi,
  path: string,
  responseType: DatacatResponseType | undefined,
  userId: string | undefined,
  extra?: DatacatRequestHeaders,
): Promise<{ headers: Record<string, string>; accessToken: string }> {
  const installationId = await getInstallationId(api, userId)
  const accessToken = String(
    (await api.enclave.get(ACCESS_TOKEN_KEY, userId)) || '',
  ).trim()
  const headers: Record<string, string> = {
    Accept:
      responseType === 'arraybuffer'
        ? 'image/avif,image/webp,image/png,image/jpeg,image/gif'
        : 'application/json',
    'X-Datacat-Client': `ShiruStore/${EXTENSION_VERSION}`,
    'X-Datacat-Client-Id': DATACAT_CLIENT_ID,
    'X-Datacat-Installation-Id': installationId,
  }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  if (CARD_OR_AVATAR_RE.test(path)) {
    const lease = await readVerificationLease(api, userId)
    if (lease) headers['X-Datacat-Verification-Lease'] = lease.token
  }
  if (extra?.['If-None-Match']) headers['If-None-Match'] = extra['If-None-Match']
  if (extra?.['If-Match']) headers['If-Match'] = extra['If-Match']
  if (extra?.['Idempotency-Key']) {
    headers['Idempotency-Key'] = extra['Idempotency-Key']
  }
  return { headers, accessToken }
}

async function injectClientBody(
  api: DatacatCorsApi,
  path: string,
  method: HttpMethod,
  payloadBody: unknown,
  userId: string | undefined,
): Promise<Record<string, unknown> | null> {
  if (method === 'GET' || method === 'DELETE') {
    if (method === 'DELETE') return null
    return null
  }
  const installationId = await getInstallationId(api, userId)
  let body = parseJson(payloadBody)
  const verificationExchange = path.match(VERIFICATION_TOKEN_RE)
  if (path === '/verifications') {
    body = {
      ...body,
      installationId,
      clientId: DATACAT_CLIENT_ID,
      clientName: 'ShiruStore',
      clientVersion: EXTENSION_VERSION,
    }
  }
  if (path === '/account-links') {
    body = {
      ...body,
      installationId,
      clientName: 'ShiruStore',
      clientVersion: EXTENSION_VERSION,
    }
  }
  if (verificationExchange) {
    const key = verificationTransientKey(verificationExchange[1]!)
    const deviceCode = key ? await api.enclave.get(key, userId) : null
    if (!deviceCode) throw new Error('The Datacat security-check request expired.')
    body = { ...body, deviceCode, installationId, clientId: DATACAT_CLIENT_ID }
  }
  const accountToken = path.match(ACCOUNT_LINK_TOKEN_RE)
  if (accountToken) {
    const key = accountLinkTransientKey(accountToken[1]!)
    const deviceCode = key ? await api.enclave.get(key, userId) : null
    if (!deviceCode) throw new Error('The Datacat account-link request expired.')
    body = {
      ...body,
      deviceCode,
      installationId,
    }
  }
  return body
}

async function persistSecretsFromResponse(
  api: DatacatCorsApi,
  path: string,
  responseBody: Record<string, unknown>,
  userId: string | undefined,
): Promise<Record<string, unknown>> {
  const next = { ...responseBody }
  if (path === '/verifications' && next.verificationId && next.deviceCode) {
    const key = verificationTransientKey(String(next.verificationId))
    if (key) await api.enclave.put(key, String(next.deviceCode), userId)
    delete next.deviceCode
  }
  if (path === '/account-links' && next.linkId && next.deviceCode) {
    const key = accountLinkTransientKey(String(next.linkId))
    if (key) await api.enclave.put(key, String(next.deviceCode), userId)
    delete next.deviceCode
  }
  const verificationExchange = path.match(VERIFICATION_TOKEN_RE)
  if (verificationExchange && next.leaseToken && next.expiresAt) {
    await api.enclave.put(
      VERIFICATION_LEASE_KEY,
      JSON.stringify({
        token: String(next.leaseToken),
        expiresAt: String(next.expiresAt),
      }),
      userId,
    )
    const key = verificationTransientKey(verificationExchange[1]!)
    if (key) await api.enclave.delete(key, userId)
    delete next.leaseToken
    next.leaseAvailable = true
  }
  const accountToken = path.match(ACCOUNT_LINK_TOKEN_RE)
  if (accountToken && typeof next.accessToken === 'string') {
    const token = next.accessToken.trim()
    if (token) await api.enclave.put(ACCESS_TOKEN_KEY, token, userId)
    delete next.accessToken
    next.tokenStored = true
    const key = accountLinkTransientKey(accountToken[1]!)
    if (key) await api.enclave.delete(key, userId)
  }
  return next
}

const KNOWN_DATACAT_ERRORS = new Set([
  'CLIENT_VERIFICATION_REQUIRED',
  'VERIFICATION_PENDING',
  'LINK_PENDING',
  'AUTHORIZATION_PENDING',
  'CLIENT_API_SCHEMA_REQUIRED',
  'CLIENT_API_LIBRARY_UNAVAILABLE',
  'LIBRARY_SCHEMA_UNAVAILABLE',
  'RATE_LIMITED',
  'CLIENT_API_RATE_LIMITED',
  'NOT_FOUND',
  'COLLECTION_NOT_FOUND',
  'CHARACTER_NOT_FOUND',
  'CREATOR_NOT_FOUND',
  'SOURCE_DISABLED',
  'DELETED_CONTENT_BLACKOUT',
  'CONTENT_UNDER_MODERATION',
  'UNAUTHORIZED',
  'CLIENT_ACCOUNT_REQUIRED',
  'CLIENT_ACCOUNT_LOGIN_REQUIRED',
  'INVALID_CLIENT_TOKEN',
  'CLIENT_API_CLIENT_MISMATCH',
  'CLIENT_API_SCOPE_REQUIRED',
  'CLIENT_API_TOKEN_SCOPE_REQUIRED',
  'IF_MATCH_REQUIRED',
  'PRECOMMIT_CONDITION_FAILED',
  'IDEMPOTENCY_KEY_CONFLICT',
  'COLLECTION_TITLE_CONFLICT',
  'DUPLICATE_COLLECTION_TITLE',
  'RESERVED_COLLECTION_TITLE',
  'SYNC_RESTART',
])

function normalizeDatacatError(
  status: number,
  responseBody: Record<string, unknown>,
  responseHeaders?: Record<string, string>,
): Record<string, unknown> {
  const errorCode = String(responseBody.error || '')
  const known = KNOWN_DATACAT_ERRORS.has(errorCode)
  const message = String(
    responseBody.message || responseBody.error_description || '',
  ).trim()
  const headerRetry = responseHeaders?.['Retry-After']
  const retryAfter = Number(
    responseBody.retryAfter ?? responseBody.retry_after ?? headerRetry,
  )
  return {
    success: false,
    error: known ? errorCode : errorCode || 'DATACAT_REQUEST_FAILED',
    message:
      message ||
      (status === 429
        ? 'Rate limited'
        : status === 404
          ? 'Not found'
          : status === 204
            ? ''
            : 'Datacat request failed'),
    verificationRequired:
      responseBody.verificationRequired === true ||
      responseBody.securityCheckRequired === true,
    securityCheckRequired: responseBody.securityCheckRequired === true,
    ...(Number.isFinite(retryAfter) && retryAfter > 0
      ? { retryAfter }
      : {}),
  }
}

export async function runDatacatRequest(
  api: DatacatCorsApi,
  payload: DatacatRequestInput,
  userId: string | undefined,
): Promise<DatacatProxyResult> {
  const path = String(payload.path || '').trim()
  const method = (payload.method || 'GET').toUpperCase() as HttpMethod
  if (!isAllowedDatacatPath(path, method)) {
    throw new Error('This Datacat request is not available to the extension.')
  }

  const { headers, accessToken } = await buildDatacatHeaders(
    api,
    path,
    payload.responseType,
    userId,
    payload.headers,
  )
  const body = await injectClientBody(
    api,
    path,
    method,
    payload.body,
    userId,
  )
  if (body) headers['Content-Type'] = 'application/json'

  const response = await api.cors(
    `${DATACAT_API_ORIGIN}${DATACAT_API_PREFIX}${path}`,
    {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(payload.responseType === 'arraybuffer'
        ? { responseType: 'arraybuffer', mediaType: 'image' }
        : {}),
    },
  )

  const raw = parseJson(response)
  const status = Number(raw.status || 500)
  const encoding = typeof raw.encoding === 'string' ? raw.encoding : null
  const responseHeaders = pickResponseHeaders(raw)

  if (status === 204 || status === 304) {
    if (method === 'DELETE' && path === '/account') {
      await api.enclave.delete(ACCESS_TOKEN_KEY, userId)
    }
    return {
      status,
      data: null,
      encoding: null,
      headers: responseHeaders,
    }
  }

  if (status < 200 || status >= 300) {
    if (
      (status === 401 && accessToken) ||
      (method === 'DELETE' && path === '/account')
    ) {
      await api.enclave.delete(ACCESS_TOKEN_KEY, userId)
      if (status === 401) {
        await api.enclave.delete(VERIFICATION_LEASE_KEY, userId)
      }
    }
    const errorBody =
      payload.responseType === 'arraybuffer'
        ? normalizeDatacatError(status, {}, responseHeaders)
        : normalizeDatacatError(
            status,
            parseJson(parseBodyMaybeEmpty(raw.body)),
            responseHeaders,
          )
    return {
      status,
      data: errorBody,
      encoding: payload.responseType === 'arraybuffer' ? encoding : null,
      headers: responseHeaders,
    }
  }

  if (method === 'DELETE' && path === '/account') {
    await api.enclave.delete(ACCESS_TOKEN_KEY, userId)
  }

  if (payload.responseType === 'arraybuffer') {
    return {
      status,
      data: raw.body ?? null,
      encoding,
      headers: responseHeaders,
    }
  }

  const parsedBody = parseBodyMaybeEmpty(raw.body)
  let responseBody = isRecord(parsedBody) ? parsedBody : {}
  responseBody = await persistSecretsFromResponse(
    api,
    path,
    responseBody,
    userId,
  )

  return {
    status,
    data: responseBody,
    encoding: null,
    headers: responseHeaders,
  }
}
