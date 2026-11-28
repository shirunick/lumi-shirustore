import type { CatalogCharacter } from '../../shared/character'
import type { CollectionNameCollision } from '../../shared/collection-sync'
import { renameLocalForKeepSeparate } from '../../shared/collection-sync'
import type { Playlist } from '../../shared/playlists'
import { h } from '../dom'
import { icon } from '../icons'
import type { DatacatClient } from '../api/datacat-client'
import {
  resolveCollisionKeepBoth,
  resolveCollisionMerge,
} from '../api/collections-remote'
import { glyph, type GlyphName } from './glyphs'

function sideCard(opts: {
  label: string
  glyphName: GlyphName
  title: string
  facts: string[]
}): HTMLElement {
  return h('div', { class: 'ss-collision-side' }, [
    h('div', { class: 'ss-collision-side-label' }, [
      glyph(opts.glyphName, 14),
      h('span', { text: opts.label }),
    ]),
    h('div', { class: 'ss-collision-side-title', text: opts.title }),
    h('div', { class: 'ss-collision-side-facts' }, opts.facts.map((fact) =>
      h('span', { class: 'ss-collision-fact', text: fact }),
    )),
  ])
}

export async function openCollectionCollisionSheet(opts: {
  host: HTMLElement
  client: DatacatClient
  collisions: CollectionNameCollision[]
  playlists: Playlist[]
  accountId?: string | null | undefined
  lookupCharacter?: ((id: string) => CatalogCharacter | undefined) | undefined
  onPersist?: ((playlists: Playlist[]) => Promise<void> | void) | undefined
  signal?: AbortSignal | undefined
}): Promise<Playlist[]> {
  if (!opts.collisions.length) return opts.playlists

  return new Promise((resolve) => {
    let playlists = [...opts.playlists]
    const pending = [...opts.collisions]
    const total = pending.length
    const backdrop = h('div', {
      class: 'ss-pick-backdrop ss-collision-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'ss-collision-title',
    })
    const closeBtn = h('button', {
      class: 'ss-icon-btn',
      type: 'button',
      title: 'Resolve later',
      'aria-label': 'Resolve later',
    }, [icon('close', 16)])
    const progress = h('div', { class: 'ss-collision-progress' })
    const header = h('header', { class: 'ss-collision-header' }, [
      h('div', { class: 'ss-collision-header-text' }, [
        h('div', { class: 'ss-account-eyebrow', text: 'Datacat sync' }),
        h('h2', {
          class: 'ss-collision-title',
          id: 'ss-collision-title',
          text: 'Same name, two collections',
        }),
        h('p', {
          class: 'ss-collision-lede',
          text: 'These local collections match a collection already on your Datacat account.',
        }),
      ]),
      closeBtn,
    ])
    const list = h('div', { class: 'ss-collision-list' })
    const error = h('div', { class: 'ss-account-error', role: 'alert', hidden: true })
    const footer = h('footer', { class: 'ss-collision-footer' })
    const dialog = h('div', { class: 'ss-collision-dialog' }, [
      header,
      progress,
      error,
      list,
      footer,
    ])
    backdrop.append(dialog)

    const finish = () => {
      window.removeEventListener('keydown', onKey, true)
      backdrop.remove()
      resolve(playlists)
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      finish()
    }

    const setError = (message: string | null) => {
      error.hidden = !message
      error.textContent = message || ''
    }

    const settle = (collision: CollectionNameCollision) => {
      const idx = pending.findIndex(
        (item) =>
          item.local.id === collision.local.id &&
          item.remote.id === collision.remote.id,
      )
      if (idx >= 0) pending.splice(idx, 1)
      render()
    }

    const renderDone = () => {
      const done = h('button', {
        class: 'ss-btn ss-btn-primary',
        type: 'button',
        text: 'Done',
      })
      done.addEventListener('click', () => finish())
      list.replaceChildren(
        h('div', { class: 'ss-collision-done' }, [
          h('span', { class: 'ss-collision-done-mark' }, [glyph('check', 22)]),
          h('div', { class: 'ss-collision-side-title', text: 'All conflicts resolved' }),
          h('p', {
            class: 'ss-collision-lede',
            text: 'Your Shelf and Datacat agree on every collection name now.',
          }),
        ]),
      )
      footer.replaceChildren(done)
      progress.hidden = true
      closeBtn.hidden = true
      done.focus()
    }

    const render = () => {
      if (!pending.length) {
        renderDone()
        return
      }
      const resolvedCount = total - pending.length
      progress.hidden = total < 2
      progress.replaceChildren(
        h('span', {
          class: 'ss-collision-progress-text',
          text: `${resolvedCount} of ${total} resolved`,
        }),
        h('span', { class: 'ss-collision-progress-bar' }, [
          h('span', {
            class: 'ss-collision-progress-fill',
            style: `width: ${Math.round((resolvedCount / total) * 100)}%`,
          }),
        ]),
      )

      list.replaceChildren()
      for (const collision of pending) {
        const localCount = collision.local.characterIds.length
        const remoteFacts = [
          'Stored on Datacat',
          collision.remote.visibility === 'published' ? 'Published' : 'Private',
        ]
        const compare = h('div', { class: 'ss-collision-compare' }, [
          sideCard({
            label: 'This device',
            glyphName: 'device',
            title: collision.local.name,
            facts: [`${localCount} ${localCount === 1 ? 'card' : 'cards'}`, 'Local'],
          }),
          h('span', { class: 'ss-collision-vs', 'aria-hidden': 'true', text: '&' }),
          sideCard({
            label: 'Datacat',
            glyphName: 'cloud',
            title: collision.remote.title,
            facts: remoteFacts,
          }),
        ])

        const mergeBtn = h('button', {
          class: 'ss-collision-choice',
          type: 'button',
          'data-primary': 'true',
        }, [
          h('span', { class: 'ss-collision-choice-title', text: 'Link & merge' }),
          h('span', {
            class: 'ss-collision-choice-sub',
            text: 'Combine into one synced collection',
          }),
        ])
        const keepName = renameLocalForKeepSeparate(collision.local, playlists).name
        const keepBtn = h('button', {
          class: 'ss-collision-choice',
          type: 'button',
        }, [
          h('span', { class: 'ss-collision-choice-title', text: 'Keep both' }),
          h('span', {
            class: 'ss-collision-choice-sub',
            text: `Rename local to “${keepName}”`,
          }),
        ])

        mergeBtn.addEventListener('click', () => {
          void (async () => {
            setError(null)
            mergeBtn.disabled = true
            keepBtn.disabled = true
            mergeBtn.dataset.busy = 'true'
            try {
              const merged = await resolveCollisionMerge(opts.client, collision, {
                signal: opts.signal,
                accountId: opts.accountId,
                lookupCharacter: opts.lookupCharacter,
                onBound: async (bound) => {
                  playlists = playlists.map((row) =>
                    row.id === collision.local.id ? bound : row,
                  )
                  await opts.onPersist?.(playlists)
                },
              })
              playlists = playlists.map((row) =>
                row.id === collision.local.id ? merged : row,
              )
              await opts.onPersist?.(playlists)
              settle(collision)
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Merge failed')
              mergeBtn.disabled = false
              keepBtn.disabled = false
              delete mergeBtn.dataset.busy
            }
          })()
        })
        keepBtn.addEventListener('click', () => {
          void (async () => {
            setError(null)
            mergeBtn.disabled = true
            keepBtn.disabled = true
            keepBtn.dataset.busy = 'true'
            try {
              const { mirror, renamedLocal } = await resolveCollisionKeepBoth(
                opts.client,
                collision,
                playlists,
                {
                  signal: opts.signal,
                  accountId: opts.accountId,
                  lookupCharacter: opts.lookupCharacter,
                },
              )
              playlists = [
                mirror,
                ...playlists.map((row) =>
                  row.id === collision.local.id ? renamedLocal : row,
                ),
              ]
              await opts.onPersist?.(playlists)
              settle(collision)
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Could not keep both')
              mergeBtn.disabled = false
              keepBtn.disabled = false
              delete keepBtn.dataset.busy
            }
          })()
        })

        list.append(
          h('article', { class: 'ss-collision-card' }, [
            compare,
            h('div', { class: 'ss-collision-choices' }, [mergeBtn, keepBtn]),
          ]),
        )
      }

      const later = h('button', {
        class: 'ss-btn ss-btn-quiet',
        type: 'button',
        text: 'Resolve later',
      })
      later.addEventListener('click', () => finish())
      footer.replaceChildren(later)
    }

    closeBtn.addEventListener('click', () => finish())
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish()
    })
    window.addEventListener('keydown', onKey, true)
    opts.host.append(backdrop)
    render()
  })
}
