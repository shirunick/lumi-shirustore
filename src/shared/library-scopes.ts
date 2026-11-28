const LIBRARY_SCOPES = [
  'follows:read',
  'follows:write',
  'collections:read',
  'collections:write',
] as const

export const ACCOUNT_LINK_SCOPES = [
  'characters:read',
  'cards:read',
  'account:link',
  'community:read',
  'community:write',
  ...LIBRARY_SCOPES,
] as const

function hasScope(scopes: readonly string[], scope: string): boolean {
  return scopes.includes(scope)
}

export function canReadFollows(scopes: readonly string[]): boolean {
  return hasScope(scopes, 'follows:read')
}

export function canWriteFollows(scopes: readonly string[]): boolean {
  return hasScope(scopes, 'follows:write')
}

export function canReadCollections(scopes: readonly string[]): boolean {
  return hasScope(scopes, 'collections:read')
}

export function canWriteCollections(scopes: readonly string[]): boolean {
  return hasScope(scopes, 'collections:write')
}
