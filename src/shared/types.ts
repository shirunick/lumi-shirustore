export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

export type DatacatResponseType = 'json' | 'arraybuffer'

export type HealthInfo = {
  extension: string
  version: string
  ok: true
}

export type DatacatRequestHeaders = {
  'If-None-Match'?: string
  'If-Match'?: string
  'Idempotency-Key'?: string
}
