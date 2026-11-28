import type { RpcClient } from '../rpc-client'
import { isRecord } from '../../shared/protocol'
import type {
  DatacatRequestHeaders,
  DatacatResponseType,
  HttpMethod,
} from '../../shared/types'

export class DatacatApiError extends Error {
  readonly code: string
  readonly status: number
  readonly verificationRequired: boolean
  readonly retryAfter: number | null

  constructor(
    message: string,
    opts: {
      code?: string
      status?: number
      verificationRequired?: boolean
      retryAfter?: number | null
    } = {},
  ) {
    super(message)
    this.name = 'DatacatApiError'
    this.code = opts.code || 'DATACAT_REQUEST_FAILED'
    this.status = opts.status ?? 0
    this.verificationRequired = opts.verificationRequired === true
    this.retryAfter =
      typeof opts.retryAfter === 'number' &&
      Number.isFinite(opts.retryAfter) &&
      opts.retryAfter > 0
        ? opts.retryAfter
        : null
  }
}

type DatacatJsonResult = {
  status: number
  data: unknown
  headers: Record<string, string>
}

function notFoundMessage(path: string): string {
  if (path.startsWith('/characters/')) return 'Datacat character not found.'
  if (path.startsWith('/account/collections')) {
    return 'Datacat collection not found.'
  }
  if (path.startsWith('/account-links')) {
    return 'Datacat link request expired or was not found.'
  }
  if (path.startsWith('/creators/')) return 'Datacat creator not found.'
  return 'Not found on Datacat.'
}

function errorMessageFromData(
  status: number,
  data: Record<string, unknown>,
  path = '',
): string {
  const code = String(data.error || '').trim()
  const message = String(data.message || data.error || '').trim()
  if (code === 'RESERVED_COLLECTION_TITLE') {
    return message || 'That collection title is reserved on Datacat.'
  }
  if (
    code === 'COLLECTION_TITLE_CONFLICT' ||
    code === 'DUPLICATE_COLLECTION_TITLE'
  ) {
    return message || 'A Datacat collection with that name already exists.'
  }
  if (
    status === 429 ||
    code === 'CLIENT_API_RATE_LIMITED' ||
    code === 'RATE_LIMITED'
  ) {
    const retry = Number(data.retryAfter)
    if (Number.isFinite(retry) && retry > 0) {
      return `Datacat rate limited. Retry in ${Math.ceil(retry)}s.`
    }
    return 'Datacat rate limited. Slow down a bit.'
  }
  if (status === 401 || status === 403) {
    return message || 'Datacat auth required. Link your account again.'
  }
  if (status === 404) return message && message !== 'Not found' ? message : notFoundMessage(path)
  if (
    message &&
    message !== 'DATACAT_REQUEST_FAILED' &&
    message !== 'CLIENT_API_SCHEMA_REQUIRED'
  ) {
    return message
  }
  if (status > 0) return `Datacat request failed (${status})`
  return 'Datacat request failed'
}

export class DatacatClient {
  constructor(private readonly rpc: RpcClient) {}

  async requestJsonRaw(
    path: string,
    options: {
      method?: HttpMethod | undefined
      body?: unknown
      headers?: DatacatRequestHeaders | undefined
      signal?: AbortSignal | undefined
      allowStatuses?: number[] | undefined
    } = {},
  ): Promise<DatacatJsonResult> {
    const allow = new Set(options.allowStatuses || [])
    const message = {
      type: 'datacat_request' as const,
      path,
      ...(options.method !== undefined ? { method: options.method } : {}),
      ...('body' in options ? { body: options.body } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
    }
    const result = await this.rpc.request(message, options.signal)
    if (result.type !== 'datacat_request_result') {
      throw new DatacatApiError('Unexpected ShiruStore RPC response')
    }
    const headers = isRecord(result.headers)
      ? Object.fromEntries(
          Object.entries(result.headers).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : {}
    if (
      result.status === 204 ||
      result.status === 304 ||
      allow.has(result.status)
    ) {
      return { status: result.status, data: result.data, headers }
    }
    if (result.status < 200 || result.status >= 300) {
      const data = isRecord(result.data) ? result.data : {}
      const retryRaw = Number(data.retryAfter ?? headers['Retry-After'])
      throw new DatacatApiError(errorMessageFromData(result.status, data, path), {
        code: String(data.error || 'DATACAT_REQUEST_FAILED'),
        status: result.status,
        verificationRequired:
          data.verificationRequired === true ||
          data.securityCheckRequired === true,
        retryAfter: Number.isFinite(retryRaw) && retryRaw > 0 ? retryRaw : null,
      })
    }
    return { status: result.status, data: result.data, headers }
  }

  async requestJson(
    path: string,
    options: {
      method?: HttpMethod | undefined
      body?: unknown
      headers?: DatacatRequestHeaders | undefined
      signal?: AbortSignal | undefined
    } = {},
  ): Promise<unknown> {
    const result = await this.requestJsonRaw(path, options)
    return result.data
  }

  async requestBinary(
    path: string,
    options: { signal?: AbortSignal | undefined } = {},
  ): Promise<{ data: unknown; encoding: string | null }> {
    const result = await this.rpc.request(
      {
        type: 'datacat_request',
        path,
        method: 'GET',
        responseType: 'arraybuffer' satisfies DatacatResponseType,
      },
      options.signal,
    )
    if (result.type !== 'datacat_request_result') {
      throw new DatacatApiError('Unexpected ShiruStore RPC response')
    }
    if (result.status < 200 || result.status >= 300) {
      const data = isRecord(result.data) ? result.data : {}
      const retryRaw = Number(data.retryAfter)
      throw new DatacatApiError(
        errorMessageFromData(result.status, data, path) ||
          'Datacat binary request failed',
        {
          code: String(data.error || 'DATACAT_REQUEST_FAILED'),
          status: result.status,
          verificationRequired:
            data.verificationRequired === true ||
            data.securityCheckRequired === true,
          retryAfter: Number.isFinite(retryRaw) && retryRaw > 0 ? retryRaw : null,
        },
      )
    }
    return { data: result.data, encoding: result.encoding }
  }
}
