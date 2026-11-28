export const UUID_PATTERN =
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

const UUID_RE = new RegExp(`^${UUID_PATTERN}$`, 'i')

const DATACAT_CREATOR_REF_RE = new RegExp(
  `^(?:${UUID_PATTERN}|saucepan:${UUID_PATTERN})$`,
  'i',
)

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

export function isDatacatCreatorRef(value: string): boolean {
  return DATACAT_CREATOR_REF_RE.test(String(value || '').trim())
}
