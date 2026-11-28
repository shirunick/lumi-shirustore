import { h, isCoarsePointer } from '../dom'
import { icon } from '../icons'
import {
  isLoggedIn,
  sessionCapabilities,
  sessionLabel,
  type AccountSession,
} from '../state/account-session'
import { glyph, type GlyphName } from './glyphs'

export type AccountPageModel = {
  session: AccountSession
  phase: 'home' | 'linking' | 'syncing'
  userCode: string | null
  authorizationUri: string | null
  error: string | null
  pendingCollisions: number
  followCount: number
  syncedCollectionCount: number
  syncFollows: boolean
}

type AccountHealth = 'off' | 'ok' | 'attention' | 'syncing'

type AccountPageHandlers = {
  onBack: () => void
  onStartLink: () => void
  onCancelLink: () => void
  onOpenDatacat: () => void
  onDisconnect: () => void
  onResolveCollisions: () => void
  onSyncNow: () => void
  onToggleFollowSync: () => void
}

type HealthTone = 'ok' | 'off'

export function accountHealth(
  session: AccountSession,
  pendingCollisions: number,
  phase: AccountPageModel['phase'],
): AccountHealth {
  if (!isLoggedIn(session)) return 'off'
  if (phase === 'syncing') return 'syncing'
  const caps = sessionCapabilities(session)
  if (pendingCollisions > 0 || !caps.followsWrite || !caps.collectionsWrite) {
    return 'attention'
  }
  return 'ok'
}

export function accountInitial(session: AccountSession): string {
  const source =
    session.account?.displayName || session.account?.username || 'D'
  return source.trim().slice(0, 1).toUpperCase() || 'D'
}

export function disconnectConfirmLabel(coarse = isCoarsePointer()): string {
  return coarse ? 'Tap again to disconnect' : 'Click again to disconnect'
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export function renderAccountPage(
  host: HTMLElement,
  model: AccountPageModel,
  handlers: AccountPageHandlers,
): void {
  const back = h('button', { class: 'ss-back-link', type: 'button' }, [
    icon('back', 16),
    'Back',
  ])
  back.addEventListener('click', () => handlers.onBack())

  const head = h('header', { class: 'ss-account-page-head' }, [
    back,
    h('div', { class: 'ss-account-eyebrow', text: 'Account' }),
    h('h2', { class: 'ss-account-page-title', text: 'Datacat' }),
  ])

  const error = h('div', {
    class: 'ss-account-error',
    role: 'alert',
    hidden: !model.error,
    text: model.error || '',
  })

  let body: HTMLElement
  if (model.phase === 'linking') {
    body = renderLinking(model, handlers)
  } else if (isLoggedIn(model.session)) {
    body = renderLoggedIn(model, handlers)
  } else if (model.phase === 'syncing') {
    body = renderSyncingFirst()
  } else {
    body = renderLoggedOut(handlers)
  }

  host.replaceChildren(
    h('div', { class: 'ss-account-shell' }, [head, error, body]),
  )
}

function benefit(name: GlyphName, title: string, sub: string): HTMLElement {
  return h('li', { class: 'ss-account-benefit' }, [
    h('span', { class: 'ss-account-benefit-icon' }, [glyph(name, 18)]),
    h('div', { class: 'ss-account-benefit-text' }, [
      h('div', { class: 'ss-account-benefit-title', text: title }),
      h('div', { class: 'ss-account-benefit-sub', text: sub }),
    ]),
  ])
}

function renderLoggedOut(handlers: AccountPageHandlers): HTMLElement {
  const start = h('button', {
    class: 'ss-btn ss-btn-primary ss-account-cta',
    type: 'button',
  }, [glyph('link', 16), h('span', { class: 'ss-btn-label', text: 'Continue to Datacat' })])
  start.addEventListener('click', () => handlers.onStartLink())

  const hero = h('section', { class: 'ss-account-panel ss-account-hero' }, [
    h('div', { class: 'ss-account-hero-mark' }, [glyph('cloud', 26)]),
    h('h3', { class: 'ss-account-hero-title', text: 'Keep your Shelf in sync' }),
    h('p', {
      class: 'ss-account-lede',
      text: 'Link your Datacat account to carry follows and chosen collections across devices.',
    }),
    start,
    h('p', {
      class: 'ss-account-fineprint',
      text: 'Shelf keeps working without an account.',
    }),
  ])

  const benefits = h('section', { class: 'ss-account-panel' }, [
    h('div', { class: 'ss-account-label', text: 'What linking does' }),
    h('ul', { class: 'ss-account-benefits' }, [
      benefit('heart', 'Follows opt in', 'Turn on Sync follows to merge creators you follow here and on Datacat.'),
      benefit('layers', 'Collections opt in', 'Each collection stays local until you switch sync on.'),
      benefit('lock', 'You approve access', 'Datacat asks you to confirm before ShiruStore can read or write.'),
    ]),
  ])

  return h('div', { class: 'ss-account-grid', 'data-state': 'signed-out' }, [
    hero,
    benefits,
  ])
}

function renderSyncingFirst(): HTMLElement {
  return h('div', { class: 'ss-account-grid', 'data-state': 'syncing' }, [
    h('section', { class: 'ss-account-panel ss-account-hero' }, [
      h('div', { class: 'ss-account-hero-mark', 'data-pulse': 'true' }, [glyph('cloud', 26)]),
      h('h3', { class: 'ss-account-hero-title', text: 'Syncing your Shelf' }),
      h('p', {
        class: 'ss-account-lede',
        text: 'Pulling follows and collections from Datacat.',
      }),
    ]),
  ])
}

function stepper(active: 1 | 2): HTMLElement {
  const step = (index: 1 | 2, label: string) =>
    h('li', {
      class: 'ss-account-stepper-item',
      'data-state': index < active ? 'done' : index === active ? 'active' : 'todo',
    }, [
      h('span', { class: 'ss-account-stepper-dot', text: index < active ? '' : String(index) }, index < active ? [glyph('check', 12)] : []),
      h('span', { class: 'ss-account-stepper-label', text: label }),
    ])
  return h('ol', { class: 'ss-account-stepper', 'aria-label': `Step ${active} of 2` }, [
    step(1, 'Link'),
    h('li', { class: 'ss-account-stepper-bar', 'aria-hidden': 'true' }),
    step(2, 'Approve'),
  ])
}

function renderLinking(
  model: AccountPageModel,
  handlers: AccountPageHandlers,
): HTMLElement {
  const code = model.userCode || '······'
  const copyBtn = h('button', {
    class: 'ss-icon-btn ss-account-code-copy',
    type: 'button',
    title: 'Copy code',
    'aria-label': 'Copy code',
    disabled: !model.userCode,
  }, [glyph('copy', 16)])
  copyBtn.addEventListener('click', () => {
    if (!model.userCode || !navigator.clipboard) return
    void navigator.clipboard.writeText(model.userCode).then(
      () => {
        copyBtn.replaceChildren(glyph('check', 16))
        copyBtn.dataset.copied = 'true'
      },
      () => undefined,
    )
  })

  const codeBox = h('div', { class: 'ss-account-code-box' }, [
    h('div', { class: 'ss-account-label', text: 'Your code' }),
    h('div', { class: 'ss-account-code-row' }, [
      h('div', { class: 'ss-account-code', text: code }),
      copyBtn,
    ]),
  ])

  const waiting = h('div', { class: 'ss-account-waiting', role: 'status' }, [
    h('span', { class: 'ss-status-dot', 'data-tone': 'pulse' }),
    h('span', { text: 'Waiting for approval…' }),
  ])

  const actions = h('div', { class: 'ss-account-actions' })
  if (model.authorizationUri) {
    const openAgain = h('button', {
      class: 'ss-btn ss-btn-primary',
      type: 'button',
      text: 'Open Datacat again',
    })
    openAgain.addEventListener('click', () => handlers.onOpenDatacat())
    actions.append(openAgain)
  }
  const cancel = h('button', {
    class: 'ss-btn ss-btn-quiet',
    type: 'button',
    text: 'Cancel',
  })
  cancel.addEventListener('click', () => handlers.onCancelLink())
  actions.append(cancel)

  const panel = h('section', { class: 'ss-account-panel ss-account-linking' }, [
    stepper(2),
    h('h3', { class: 'ss-account-hero-title', text: 'Approve on Datacat' }),
    h('p', {
      class: 'ss-account-lede',
      text: 'A Datacat tab opened. Check the code matches, approve ShiruStore, then come back here.',
    }),
    codeBox,
    waiting,
    actions,
  ])

  return h('div', { class: 'ss-account-grid', 'data-state': 'linking' }, [panel])
}

function healthRow(
  name: GlyphName,
  title: string,
  value: string,
  tone: HealthTone,
): HTMLElement {
  return h('li', { class: 'ss-account-health-row' }, [
    h('span', { class: 'ss-account-health-icon' }, [glyph(name, 16)]),
    h('span', { class: 'ss-account-health-title', text: title }),
    h('span', { class: 'ss-account-health-value' }, [
      h('span', { class: 'ss-status-dot', 'data-tone': tone }),
      h('span', { text: value }),
    ]),
  ])
}

function renderLoggedIn(
  model: AccountPageModel,
  handlers: AccountPageHandlers,
): HTMLElement {
  const caps = sessionCapabilities(model.session)
  const health = accountHealth(model.session, model.pendingCollisions, model.phase)
  const syncing = model.phase === 'syncing'

  const statusText =
    health === 'syncing'
      ? 'Syncing…'
      : health === 'attention'
        ? 'Needs attention'
        : 'In sync'

  const profile = h('section', { class: 'ss-account-panel ss-account-profile-card' }, [
    h('div', { class: 'ss-account-profile' }, [
      h('div', { class: 'ss-account-avatar', text: accountInitial(model.session) }),
      h('div', { class: 'ss-account-profile-text' }, [
        h('div', { class: 'ss-account-name', text: sessionLabel(model.session) }),
        h('div', {
          class: 'ss-account-handle',
          text: model.session.account?.username
            ? `@${model.session.account.username}`
            : 'Linked Datacat account',
        }),
      ]),
    ]),
    h('div', { class: 'ss-account-status-pill', 'data-health': health }, [
      h('span', {
        class: 'ss-status-dot',
        'data-tone': health === 'ok' ? 'ok' : health === 'syncing' ? 'pulse' : 'warn',
      }),
      h('span', { text: statusText }),
    ]),
  ])

  const healthList = h('ul', { class: 'ss-account-health' }, [
    healthRow(
      'heart',
      'Follows',
      !caps.followsRead
        ? 'No access'
        : model.syncFollows
          ? plural(model.followCount, 'creator', 'creators')
          : 'Sync off',
      caps.followsRead && model.syncFollows ? 'ok' : 'off',
    ),
    healthRow(
      'cloud',
      'Collections',
      caps.collectionsRead ? `${model.syncedCollectionCount} synced` : 'No access',
      caps.collectionsRead ? 'ok' : 'off',
    ),
  ])

  const syncBtn = h('button', {
    class: 'ss-btn ss-btn-secondary',
    type: 'button',
    disabled: syncing,
    text: syncing ? 'Syncing…' : 'Sync now',
  })
  syncBtn.addEventListener('click', () => handlers.onSyncNow())

  const followToggle = h('button', {
    class: 'ss-switch',
    type: 'button',
    role: 'switch',
    'aria-checked': model.syncFollows ? 'true' : 'false',
    'data-on': model.syncFollows ? 'true' : 'false',
    'aria-label': 'Sync follows with Datacat',
    disabled: syncing || !caps.followsRead,
  })
  followToggle.addEventListener('click', () => handlers.onToggleFollowSync())

  const followSetting = h('div', { class: 'ss-account-setting' }, [
    h('div', { class: 'ss-switch-copy' }, [
      h('div', { class: 'ss-account-health-title', text: 'Sync follows' }),
      h('div', {
        class: 'ss-sync-card-sub',
        text: model.syncFollows
          ? 'Follows here and on Datacat stay one list.'
          : 'New follows stay on this Shelf. Datacat follows are not pulled.',
      }),
    ]),
    followToggle,
  ])

  const healthPanel = h('section', { class: 'ss-account-panel' }, [
    h('div', { class: 'ss-account-label', text: 'Sync health' }),
    healthList,
    followSetting,
    syncBtn,
  ])

  const side: HTMLElement[] = []

  if (model.pendingCollisions > 0) {
    const resolve = h('button', {
      class: 'ss-btn ss-btn-primary',
      type: 'button',
      text: 'Review',
    })
    resolve.addEventListener('click', () => handlers.onResolveCollisions())
    side.push(
      h('section', { class: 'ss-account-callout', 'data-tone': 'warn' }, [
        h('span', { class: 'ss-account-callout-icon' }, [glyph('alert', 18)]),
        h('div', { class: 'ss-account-callout-text' }, [
          h('div', {
            class: 'ss-account-callout-title',
            text: plural(model.pendingCollisions, 'name conflict', 'name conflicts'),
          }),
          h('div', {
            class: 'ss-account-callout-sub',
            text: 'Local and Datacat collections share a name. Pick how to combine them.',
          }),
        ]),
        resolve,
      ]),
    )
  }

  if (!caps.followsWrite || !caps.collectionsWrite) {
    side.push(
      h('section', { class: 'ss-account-callout', 'data-tone': 'info' }, [
        h('span', { class: 'ss-account-callout-icon' }, [glyph('lock', 18)]),
        h('div', { class: 'ss-account-callout-text' }, [
          h('div', { class: 'ss-account-callout-title', text: 'Some changes stay local' }),
          h('div', {
            class: 'ss-account-callout-sub',
            text: 'This link cannot write everything to Datacat. Disconnect and link again once more access is granted.',
          }),
        ]),
      ]),
    )
  }

  const scopeChips = (
    [
      ['Follows read', caps.followsRead],
      ['Follows write', caps.followsWrite],
      ['Collections read', caps.collectionsRead],
      ['Collections write', caps.collectionsWrite],
    ] as const
  ).map(([label, ok]) =>
    h('span', { class: 'ss-account-scope', 'data-granted': ok ? 'true' : 'false' }, [
      glyph(ok ? 'check' : 'lock', 12),
      h('span', { text: label }),
    ]),
  )

  side.push(
    h('details', { class: 'ss-account-panel ss-account-permissions' }, [
      h('summary', { class: 'ss-account-label', text: 'Permissions' }),
      h('div', { class: 'ss-account-scopes' }, scopeChips),
    ]),
  )

  const disconnect = h('button', {
    class: 'ss-btn ss-btn-danger-quiet',
    type: 'button',
    text: 'Disconnect Datacat',
  })
  let armed = false
  const disconnectHint = h('p', {
    class: 'ss-account-fineprint',
    text: 'Local Shelf data stays on this device.',
  })
  disconnect.addEventListener('click', (event) => {
    if (!armed) {
      armed = true
      const touchEvent =
        (event as Partial<PointerEvent>).pointerType === 'touch'
      disconnect.textContent = disconnectConfirmLabel(
        touchEvent || isCoarsePointer(),
      )
      disconnect.dataset.armed = 'true'
      return
    }
    handlers.onDisconnect()
  })

  side.push(
    h('section', { class: 'ss-account-danger' }, [disconnect, disconnectHint]),
  )

  return h('div', { class: 'ss-account-grid', 'data-state': 'signed-in' }, [
    h('div', { class: 'ss-account-col' }, [profile, healthPanel]),
    h('div', { class: 'ss-account-col' }, side),
  ])
}
