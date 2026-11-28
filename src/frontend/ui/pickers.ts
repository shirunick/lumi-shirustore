import { h } from '../dom'

type OptionSheetChoice = {
  id: string
  label: string
  meta?: string
  accent?: boolean
}

export function openOptionSheet(opts: {
  host: HTMLElement
  title: string
  options: OptionSheetChoice[]
  cancelLabel?: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    const backdrop = h('div', {
      class: 'ss-pick-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': opts.title,
    })
    const sheet = h('div', { class: 'ss-pick-sheet' }, [
      h('div', { class: 'ss-pick-title', text: opts.title }),
    ])
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      finish(null)
    }
    const finish = (value: string | null) => {
      window.removeEventListener('keydown', onKey, true)
      backdrop.remove()
      resolve(value)
    }
    for (const option of opts.options) {
      const button = h('button', {
        class: option.accent ? 'ss-pick-option ss-pick-option-new' : 'ss-pick-option',
        type: 'button',
        text: option.label,
      })
      if (option.meta) {
        button.append(h('div', { class: 'ss-row-sub', text: option.meta }))
      }
      button.addEventListener('click', () => finish(option.id))
      sheet.append(button)
    }
    const cancel = h('button', {
      class: 'ss-pick-option',
      type: 'button',
      text: opts.cancelLabel || 'Cancel',
    })
    cancel.addEventListener('click', () => finish(null))
    sheet.append(cancel)
    backdrop.append(sheet)
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(null)
    })
    window.addEventListener('keydown', onKey, true)
    opts.host.append(backdrop)
  })
}

export function openPromptSheet(opts: {
  host: HTMLElement
  title: string
  placeholder?: string
  initialValue?: string
  confirmLabel?: string
  cancelLabel?: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    const backdrop = h('div', {
      class: 'ss-pick-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': opts.title,
    })
    const input = h('input', {
      class: 'ss-search',
      type: 'text',
      placeholder: opts.placeholder || '',
      value: opts.initialValue || '',
    }) as HTMLInputElement
    const cancel = h('button', {
      class: 'ss-btn ss-btn-secondary',
      type: 'button',
      text: opts.cancelLabel || 'Cancel',
    })
    const confirm = h('button', {
      class: 'ss-btn ss-btn-primary',
      type: 'button',
      text: opts.confirmLabel || 'Save',
    })
    const sheet = h('div', { class: 'ss-pick-sheet' }, [
      h('div', { class: 'ss-pick-title', text: opts.title }),
      input,
      h('div', { class: 'ss-pick-actions' }, [cancel, confirm]),
    ])
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        finish(null)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        finish(input.value.trim() || null)
      }
    }
    const finish = (value: string | null) => {
      window.removeEventListener('keydown', onKey, true)
      backdrop.remove()
      resolve(value)
    }
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', () => finish(input.value.trim() || null))
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(null)
    })
    window.addEventListener('keydown', onKey, true)
    backdrop.append(sheet)
    opts.host.append(backdrop)
    input.focus()
    input.select()
  })
}

type CreateCollectionResult = {
  name: string
  sync: boolean
}

export function openCreateCollectionSheet(opts: {
  host: HTMLElement
  sync: { available: boolean; defaultOn: boolean; hint: string }
}): Promise<CreateCollectionResult | null> {
  return new Promise((resolve) => {
    const backdrop = h('div', {
      class: 'ss-pick-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'New collection',
    })
    const input = h('input', {
      class: 'ss-search',
      type: 'text',
      placeholder: 'e.g. Cozy fantasy',
      'aria-label': 'Collection name',
    }) as HTMLInputElement
    let syncOn = opts.sync.available && opts.sync.defaultOn
    const toggle = h('button', {
      class: 'ss-switch',
      type: 'button',
      role: 'switch',
      'aria-label': 'Sync with Datacat',
      disabled: !opts.sync.available,
    })
    const syncSub = h('div', { class: 'ss-sync-card-sub' })
    const paintToggle = () => {
      toggle.dataset.on = syncOn ? 'true' : 'false'
      toggle.setAttribute('aria-checked', syncOn ? 'true' : 'false')
      syncSub.textContent = !opts.sync.available
        ? opts.sync.hint
        : syncOn
          ? 'Private on Datacat, kept in sync.'
          : 'Only on this Shelf for now.'
    }
    paintToggle()
    toggle.addEventListener('click', () => {
      syncOn = !syncOn
      paintToggle()
    })
    const cancel = h('button', {
      class: 'ss-btn ss-btn-secondary',
      type: 'button',
      text: 'Cancel',
    })
    const confirm = h('button', {
      class: 'ss-btn ss-btn-primary',
      type: 'button',
      text: 'Create',
    })
    const sheet = h('div', { class: 'ss-pick-sheet' }, [
      h('div', { class: 'ss-pick-title', text: 'New collection' }),
      input,
      h('div', { class: 'ss-create-sync' }, [
        h('div', { class: 'ss-switch-copy' }, [
          h('div', { class: 'ss-row-title', text: 'Sync with Datacat' }),
          syncSub,
        ]),
        toggle,
      ]),
      h('div', { class: 'ss-pick-actions' }, [cancel, confirm]),
    ])
    const submit = () => {
      const name = input.value.trim()
      if (!name) {
        input.focus()
        return
      }
      finish({ name, sync: syncOn })
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        finish(null)
      } else if (event.key === 'Enter' && event.target === input) {
        event.preventDefault()
        submit()
      }
    }
    const finish = (value: CreateCollectionResult | null) => {
      window.removeEventListener('keydown', onKey, true)
      backdrop.remove()
      resolve(value)
    }
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', () => submit())
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(null)
    })
    window.addEventListener('keydown', onKey, true)
    backdrop.append(sheet)
    opts.host.append(backdrop)
    input.focus()
  })
}

export function openConfirmSheet(opts: {
  host: HTMLElement
  title: string
  body?: string
  confirmLabel?: string
  cancelLabel?: string
}): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = h('div', {
      class: 'ss-pick-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': opts.title,
    })
    const cancel = h('button', {
      class: 'ss-btn ss-btn-secondary',
      type: 'button',
      text: opts.cancelLabel || 'Cancel',
    })
    const confirm = h('button', {
      class: 'ss-btn ss-btn-primary',
      type: 'button',
      text: opts.confirmLabel || 'Confirm',
    })
    const sheet = h('div', { class: 'ss-pick-sheet' }, [
      h('div', { class: 'ss-pick-title', text: opts.title }),
      ...(opts.body ? [h('p', { class: 'ss-pick-body', text: opts.body })] : []),
      h('div', { class: 'ss-pick-actions' }, [cancel, confirm]),
    ])
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      finish(false)
    }
    const finish = (value: boolean) => {
      window.removeEventListener('keydown', onKey, true)
      backdrop.remove()
      resolve(value)
    }
    cancel.addEventListener('click', () => finish(false))
    confirm.addEventListener('click', () => finish(true))
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) finish(false)
    })
    window.addEventListener('keydown', onKey, true)
    backdrop.append(sheet)
    opts.host.append(backdrop)
  })
}
