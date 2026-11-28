import type { HttpMethod } from '../shared/types'
import { UUID_PATTERN } from '../shared/uuid'

const CREATOR_REF_PATTERN = `(?:${UUID_PATTERN}|saucepan:${UUID_PATTERN})`

const GET_PATTERNS: RegExp[] = [
  /^\/capabilities(?:\?.*)?$/,
  /^\/characters(?:\?.*)?$/,
  /^\/fresh(?:\?.*)?$/,
  /^\/tags(?:\?.*)?$/,
  /^\/creators\/[A-Za-z0-9:%_-]+\/(?:bootstrap|characters)(?:\?.*)?$/,
  new RegExp(`^\\/characters\\/${UUID_PATTERN}(?:\\?.*)?$`, 'i'),
  new RegExp(
    `^\\/characters\\/${UUID_PATTERN}\\/(?:card|avatar)(?:\\?.*)?$`,
    'i',
  ),
  new RegExp(`^\\/characters\\/${UUID_PATTERN}\\/community(?:\\?.*)?$`, 'i'),
  /^\/verifications\/[A-Za-z0-9_-]{8,128}$/,
  /^\/account(?:\?.*)?$/,
  /^\/account\/status(?:\?.*)?$/,
  /^\/account\/follows(?:\?.*)?$/,
  /^\/account\/collections(?:\?.*)?$/,
  new RegExp(
    `^\\/account\\/collections\\/${UUID_PATTERN}(?:\\?.*)?$`,
    'i',
  ),
]

const POST_PATTERNS: RegExp[] = [
  /^\/verifications$/,
  /^\/verifications\/[A-Za-z0-9_-]{8,128}\/token$/,
  /^\/account-links$/,
  new RegExp(`^\\/account-links\\/${UUID_PATTERN}\\/token$`, 'i'),
  /^\/account\/follows$/,
  /^\/account\/collections$/,
]

const PUT_PATTERNS: RegExp[] = [
  new RegExp(`^\\/account\\/collections\\/${UUID_PATTERN}$`, 'i'),
  new RegExp(
    `^\\/account\\/collections\\/${UUID_PATTERN}\\/items\\/${UUID_PATTERN}$`,
    'i',
  ),
]

const DELETE_PATTERNS: RegExp[] = [
  /^\/account$/,
  new RegExp(`^\\/account\\/follows\\/${CREATOR_REF_PATTERN}$`, 'i'),
  new RegExp(`^\\/account\\/collections\\/${UUID_PATTERN}$`, 'i'),
  new RegExp(
    `^\\/account\\/collections\\/${UUID_PATTERN}\\/items\\/${UUID_PATTERN}$`,
    'i',
  ),
]

export function isAllowedDatacatPath(
  path: string,
  method: HttpMethod | string,
): boolean {
  const safePath = String(path || '')
  const verb = String(method || 'GET').toUpperCase()
  if (!safePath.startsWith('/') || safePath.includes('\\')) return false
  if (verb === 'GET') return GET_PATTERNS.some((pattern) => pattern.test(safePath))
  if (verb === 'POST')
    return POST_PATTERNS.some((pattern) => pattern.test(safePath))
  if (verb === 'PUT') return PUT_PATTERNS.some((pattern) => pattern.test(safePath))
  if (verb === 'DELETE')
    return DELETE_PATTERNS.some((pattern) => pattern.test(safePath))
  return false
}
