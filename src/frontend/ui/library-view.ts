import type { CatalogCharacter } from '../../shared/character'
import {
  removeImportRecord,
  type ImportRecord,
} from '../../shared/import-index'
import { deleteLumiverseCharacter } from '../api/import-character'
import { resolveAndOpenChat } from '../api/open-chat'
import { h } from '../dom'
import type { ShellContext } from '../state/shell-context'
import { pickCharacterChat } from './character-detail-sheet'
import { renderEmptyState } from './empty-state'
import { listRow, rowAction, rowThumb } from './list-row'

function libraryDayKey(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'Unknown'
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function libraryDayLabel(key: string): string {
  if (key === 'Unknown') return key
  const date = new Date(`${key}T12:00:00`)
  if (Number.isNaN(date.getTime())) return key
  const today = new Date()
  const startToday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  )
  const startThat = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  )
  const diffDays = Math.round(
    (startToday.getTime() - startThat.getTime()) / 86_400_000,
  )
  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year:
      date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  })
}

export function createLibraryView(opts: {
  ctx: ShellContext
  panel: HTMLElement
  versionEl: HTMLElement
  hooks: {
    openCharacter: (character: CatalogCharacter) => void
    refreshViewsAfterImportsChange: () => void
  }
}) {
  const { ctx, panel, versionEl, hooks } = opts

  async function openImported(record: ImportRecord): Promise<void> {
    try {
      const full = await ctx.characterCache.getOrFetch(
        record.datacatId,
        ctx.signal,
      )
      hooks.openCharacter(full)
    } catch (error) {
      ctx.setStatus(
        error instanceof Error ? error.message : 'Could not open import',
        true,
      )
    }
  }

  async function openLibraryChat(record: ImportRecord): Promise<void> {
    try {
      await resolveAndOpenChat({
        lumiverseId: record.lumiverseId,
        characterName: record.name,
        signal: ctx.signal,
        pickChat: (name, chats) => pickCharacterChat(ctx.root, name, chats),
      })
    } catch (error) {
      ctx.setStatus(
        error instanceof Error ? error.message : 'Could not open chat',
        true,
      )
    }
  }

  async function removeLibraryRecord(record: ImportRecord): Promise<void> {
    let deleted = true
    try {
      await deleteLumiverseCharacter(record.lumiverseId, ctx.signal)
    } catch (error) {
      deleted = false
      ctx.setStatus(
        error instanceof Error
          ? error.message
          : 'Could not delete Lumiverse character',
        true,
      )
    }
    await ctx.persistImports(
      removeImportRecord(ctx.getImports(), record.datacatId),
    )
    hooks.refreshViewsAfterImportsChange()
    ctx.setStatus(
      deleted
        ? `Removed ${record.name}`
        : `Removed ${record.name} from Library (Lumiverse delete failed)`,
      !deleted,
    )
  }

  function render(): void {
    const imports = ctx.getImports()
    if (!imports.length) {
      panel.replaceChildren(
        renderEmptyState(
          'library',
          'Nothing imported yet',
          'Characters you import from Discover or Browse show up here so you can open or remove them.',
        ),
        versionEl,
      )
      return
    }
    const groups = new Map<string, ImportRecord[]>()
    for (const record of imports) {
      const key = libraryDayKey(record.importedAt)
      const bucket = groups.get(key) ?? []
      bucket.push(record)
      groups.set(key, bucket)
    }
    const nodes: HTMLElement[] = []
    for (const [key, rows] of groups) {
      const list = h('div', { class: 'ss-list' })
      for (const record of rows) {
        list.append(
          listRow({
            thumb: rowThumb(record.imageUrl, record.name),
            title: record.name,
            sub: new Date(record.importedAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            }),
            onOpen: () => {
              void openImported(record)
            },
            actions: [
              rowAction('chat', `Chat with ${record.name}`, () => {
                void openLibraryChat(record)
              }),
              rowAction(
                'trash',
                `Remove ${record.name}`,
                () => {
                  void removeLibraryRecord(record)
                },
                true,
              ),
            ],
          }),
        )
      }
      const body = h('div', { class: 'ss-collapse-body', hidden: true }, [list])
      const chevron = h('span', {
        class: 'ss-collapse-chevron',
        'aria-hidden': 'true',
        text: '›',
      })
      const toggle = h(
        'button',
        {
          class: 'ss-collapse-toggle',
          type: 'button',
          'aria-expanded': 'false',
        },
        [
          h('span', { class: 'ss-section-title', text: libraryDayLabel(key) }),
          h('span', {
            class: 'ss-section-count',
            text: String(rows.length),
          }),
          chevron,
        ],
      )
      const group = h(
        'div',
        {
          class: 'ss-collapse ss-section',
          'data-open': 'false',
        },
        [toggle, body],
      )
      toggle.addEventListener('click', () => {
        const open = group.dataset.open !== 'true'
        group.dataset.open = open ? 'true' : 'false'
        body.hidden = !open
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false')
      })
      nodes.push(group)
    }
    panel.replaceChildren(...nodes, versionEl)
  }

  return { render }
}

export type LibraryView = ReturnType<typeof createLibraryView>
