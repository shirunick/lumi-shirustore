import type { CatalogCharacter } from '../../shared/character'
import {
  removeImportRecord,
  upsertImportRecord,
} from '../../shared/import-index'
import { fetchCommunitySummary } from '../api/catalog'
import {
  importDatacatCharacter,
  lumiverseCharacterExists,
  openImportVerifyPopup,
} from '../api/import-character'
import { chatPickerOptions, resolveAndOpenChat } from '../api/open-chat'
import { openDetailSheet, type DetailSheet } from '../components/detail-sheet'
import { h } from '../dom'
import type { ShellContext } from '../state/shell-context'
import { openOptionSheet } from './pickers'

export async function pickCharacterChat(
  root: HTMLElement,
  characterName: string,
  chats: Parameters<typeof chatPickerOptions>[0],
): Promise<'new' | string | null> {
  const host = root.querySelector<HTMLElement>('.ss-sheet-backdrop') ?? root
  const choice = await openOptionSheet({
    host,
    title: `Chats with ${characterName || 'character'}`,
    options: chatPickerOptions(chats),
  })
  if (!choice) return null
  return choice === 'new' ? 'new' : choice
}

export function createCharacterDetailController(opts: {
  ctx: ShellContext
  hooks: {
    saveCharacterToCollection: (
      character: CatalogCharacter,
      sheet: DetailSheet,
    ) => Promise<void>
    openCreator: (ref: string, nameHint?: string) => Promise<void>
    refreshViewsAfterImportsChange: () => void
  }
}) {
  const { ctx, hooks } = opts

  let detail: DetailSheet | null = null
  let openDetailCharacterId: string | null = null
  let detailLoading: HTMLElement | null = null
  let detailOpenSerial = 0

  function clearDetailLoading(): void {
    detailLoading?.remove()
    detailLoading = null
  }

  function showDetailLoading(): void {
    clearDetailLoading()
    detailLoading = h(
      'div',
      {
        class: 'ss-detail-loading',
        role: 'status',
        'aria-live': 'polite',
      },
      [
        h('div', { class: 'ss-detail-loading-pulse', 'aria-hidden': 'true' }),
        h('div', { text: 'Loading character…' }),
      ],
    )
    ctx.root.append(detailLoading)
  }

  function closeDetail(): void {
    clearDetailLoading()
    openDetailCharacterId = null
    const current = detail
    detail = null
    current?.destroy()
  }

  function syncImportedFromHost(): void {
    if (!openDetailCharacterId || !detail) return
    const still = ctx
      .getImports()
      .find((row) => row.datacatId === openDetailCharacterId)
    detail.setImported(still ? still.lumiverseId : null)
  }

  async function reconcileImportedState(
    datacatId: string,
    sheet: DetailSheet,
  ): Promise<void> {
    const imported = ctx
      .getImports()
      .find((row) => row.datacatId === datacatId)
    if (!imported) {
      sheet.setImported(null)
      return
    }
    let exists = false
    try {
      exists = await lumiverseCharacterExists(imported.lumiverseId, ctx.signal)
    } catch {
      sheet.setImported(imported.lumiverseId)
      return
    }
    if (ctx.signal.aborted || openDetailCharacterId !== datacatId) return
    if (exists) {
      sheet.setImported(imported.lumiverseId)
      return
    }
    await ctx.persistImports(removeImportRecord(ctx.getImports(), datacatId))
    if (ctx.signal.aborted || openDetailCharacterId !== datacatId) return
    sheet.setImported(null)
    hooks.refreshViewsAfterImportsChange()
  }

  async function openLumiverseChat(
    lumiverseId: string,
    sheet: DetailSheet,
    characterName: string,
  ): Promise<void> {
    try {
      const opened = await resolveAndOpenChat({
        lumiverseId,
        characterName,
        signal: ctx.signal,
        pickChat: (name, chats) => pickCharacterChat(ctx.root, name, chats),
        setBusy: (busy, message) => sheet.setBusy(busy, message),
      })
      sheet.setBusy(false)
      if (opened) closeDetail()
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Could not open chat'
      sheet.setError(message)
      ctx.setStatus(message, true)
    }
  }

  async function runImport(
    id: string,
    sheet: DetailSheet,
    popup: Window | null,
    preview?: CatalogCharacter,
  ): Promise<void> {
    sheet.setBusy(true, 'Importing…')
    try {
      const result = await importDatacatCharacter(
        ctx.client,
        id,
        ctx.signal,
        popup,
        (message) => sheet.setBusy(true, message),
      )
      await ctx.persistImports(
        upsertImportRecord(ctx.getImports(), {
          datacatId: id,
          lumiverseId: result.lumiverseCharacterId,
          name: result.name,
          importedAt: new Date().toISOString(),
          imageUrl: preview?.imageUrl || '',
          score: preview?.score ?? null,
        }),
      )
      sheet.setImported(result.lumiverseCharacterId)
      sheet.setBusy(false)
      ctx.setStatus(
        result.lorebookEntries > 0
          ? `Imported ${result.name} + lorebook (${result.lorebookEntries} entries)`
          : `Imported ${result.name} · card had no lorebook`,
      )
      hooks.refreshViewsAfterImportsChange()
    } catch (error) {
      if (popup && !popup.closed) {
        try {
          popup.close()
        } catch {
          void error
        }
      }
      const message = error instanceof Error ? error.message : 'Import failed'
      sheet.setError(message)
      ctx.setStatus(message, true)
    }
  }

  function bindDetail(character: CatalogCharacter): DetailSheet {
    const holder: { sheet?: DetailSheet } = {}
    holder.sheet = openDetailSheet(ctx.root, character, {
      onClose: closeDetail,
      onImport: (row) => {
        const current = holder.sheet
        if (!current) return
        const popup = openImportVerifyPopup()
        void runImport(row.id, current, popup, row)
      },
      onChat: (lumiverseId) => {
        const current = holder.sheet
        if (!current) return
        void openLumiverseChat(lumiverseId, current, character.name)
      },
      onSaveToCollection: (row) => {
        const current = holder.sheet
        if (!current) return
        ctx.runTask(hooks.saveCharacterToCollection(row, current))
      },
      onOpenCreator: (row) => {
        const ref = row.creatorRef || row.creatorName
        void hooks.openCreator(ref, row.creatorName)
      },
    })
    const playlists = ctx.getPlaylists()
    const already = playlists.some((playlist) =>
      playlist.characterIds.includes(character.id),
    )
    if (already) {
      const names = playlists
        .filter((playlist) => playlist.characterIds.includes(character.id))
        .map((playlist) => playlist.name)
      holder.sheet.setSaved(true, `In · ${names[0] || 'collection'}`)
    }
    return holder.sheet
  }

  async function openCharacterReady(character: CatalogCharacter): Promise<void> {
    const serial = ++detailOpenSerial
    closeDetail()
    ctx.characterCache.remember(character)
    showDetailLoading()
    let full = ctx.characterCache.get(character.id) || character
    let community: Awaited<ReturnType<typeof fetchCommunitySummary>> = null
    try {
      const [detailRow, communityRow] = await Promise.all([
        ctx.characterCache.getOrFetch(character.id, ctx.signal),
        fetchCommunitySummary(ctx.client, character.id, ctx.signal),
      ])
      full = detailRow
      community = communityRow
    } catch (error) {
      void error
    }
    if (ctx.signal.aborted || serial !== detailOpenSerial) {
      clearDetailLoading()
      return
    }
    clearDetailLoading()
    openDetailCharacterId = full.id
    detail = bindDetail(full)
    if (community) detail.setCommunity(community)
    await reconcileImportedState(full.id, detail)
  }

  function openCharacter(character: CatalogCharacter): void {
    void openCharacterReady(character)
  }

  return {
    openCharacter,
    closeDetail,
    syncImportedFromHost,
    destroy: () => {
      detailOpenSerial += 1
      closeDetail()
    },
  }
}

export type CharacterDetailController = ReturnType<
  typeof createCharacterDetailController
>
