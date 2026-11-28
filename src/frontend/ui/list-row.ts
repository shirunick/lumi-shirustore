import { h } from '../dom'
import { icon } from '../icons'

export function rowThumb(url: string, name: string): HTMLElement {
  return url
    ? h('img', { class: 'ss-row-thumb', src: url, alt: '', loading: 'lazy' })
    : h('div', {
        class: 'ss-row-thumb ss-card-art-empty',
        text: name.slice(0, 1).toUpperCase(),
      })
}

export function rowAction(
  iconName: Parameters<typeof icon>[0],
  label: string,
  onClick: () => void,
  danger = false,
): HTMLButtonElement {
  const button = h('button', {
    class: danger ? 'ss-icon-btn ss-icon-btn-danger' : 'ss-icon-btn',
    type: 'button',
    title: label,
    'aria-label': label,
  })
  button.append(icon(iconName, 16))
  button.addEventListener('click', onClick)
  return button
}

export function listRow(opts: {
  thumb: HTMLElement | null
  title: string
  sub: string
  onOpen: () => void
  actions: HTMLElement[]
}): HTMLElement {
  const openBtn = h('button', { class: 'ss-row-open', type: 'button' })
  if (opts.thumb) openBtn.append(opts.thumb)
  openBtn.append(
    h('div', { class: 'ss-row-meta' }, [
      h('div', { class: 'ss-row-title', text: opts.title }),
      h('div', { class: 'ss-row-sub', text: opts.sub }),
    ]),
  )
  openBtn.addEventListener('click', opts.onOpen)
  return h('div', { class: 'ss-row' }, [openBtn, ...opts.actions])
}

export function modeRow<T extends string>(
  modes: Array<{ id: T; label: string }>,
  initial: T,
  onPick: (id: T) => void,
): HTMLElement {
  const row = h('div', { class: 'ss-mode-row', role: 'group' })
  const buttons = modes.map((mode) => {
    const button = h('button', {
      class: 'ss-mode-btn',
      type: 'button',
      text: mode.label,
      'data-active': mode.id === initial ? 'true' : 'false',
    })
    button.addEventListener('click', () => {
      buttons.forEach((other, i) => {
        other.dataset.active = modes[i]?.id === mode.id ? 'true' : 'false'
      })
      onPick(mode.id)
    })
    return button
  })
  row.append(...buttons)
  return row
}
