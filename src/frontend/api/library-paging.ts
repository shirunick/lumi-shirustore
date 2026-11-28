import { isRecord } from '../../shared/protocol'
import { DatacatApiError, type DatacatClient } from './datacat-client'

const CANONICAL_LIBRARY_LIMIT = 100
const MAX_PAGES = 100
const MAX_SYNC_RESTARTS = 3

const hostBroken304Clients = new WeakSet<DatacatClient>()

type CursorCollectResult = {
  pages: Record<string, unknown>[]
  etag: string | null
  notModified: boolean
}

function isHostBroken304Error(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '')
  return /Redirect with no Location header \(status 304\)/i.test(message)
}

export async function collectCursorPages(
  client: DatacatClient,
  basePath: string,
  options: {
    etag?: string | null | undefined
    signal?: AbortSignal | undefined
    limit?: number | undefined
  } = {},
): Promise<CursorCollectResult> {
  const limit = options.limit ?? CANONICAL_LIBRARY_LIMIT
  let restarts = 0
  let skipIfNoneMatch = hostBroken304Clients.has(client)

  while (true) {
    const pages: Record<string, unknown>[] = []
    let cursor: string | null = null
    let firstPageEtag: string | null = null
    const useIfNoneMatch =
      !skipIfNoneMatch && restarts === 0 && Boolean(options.etag)

    try {
      for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex += 1) {
        const params = new URLSearchParams({ limit: String(limit) })
        if (cursor) params.set('cursor', cursor)
        const path = `${basePath}?${params.toString()}`
        const result = await client.requestJsonRaw(path, {
          ...(pageIndex === 0 && useIfNoneMatch && options.etag
            ? { headers: { 'If-None-Match': options.etag } }
            : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        })
        if (pageIndex === 0 && result.status === 304) {
          return {
            pages: [],
            etag: result.headers.ETag || options.etag || null,
            notModified: true,
          }
        }
        if (pageIndex === 0) {
          firstPageEtag = result.headers.ETag || null
        }
        const body = isRecord(result.data) ? result.data : {}
        pages.push(body)
        const nextCursor =
          typeof body.nextCursor === 'string' && body.nextCursor.trim()
            ? body.nextCursor.trim()
            : null
        if (!nextCursor) {
          return {
            pages,
            etag: firstPageEtag,
            notModified: false,
          }
        }
        cursor = nextCursor
      }
      throw new DatacatApiError('Library paging exceeded maximum page count')
    } catch (error) {
      if (
        useIfNoneMatch &&
        !skipIfNoneMatch &&
        isHostBroken304Error(error)
      ) {
        hostBroken304Clients.add(client)
        skipIfNoneMatch = true
        continue
      }
      if (
        error instanceof DatacatApiError &&
        error.code === 'SYNC_RESTART' &&
        restarts < MAX_SYNC_RESTARTS
      ) {
        restarts += 1
        continue
      }
      throw error
    }
  }
}
