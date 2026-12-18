/**
 * Edge Connect's browser half: its page in the harness Settings panel.
 *
 * Deliberately small. The page is the only thing this bundle contributes, and
 * everything operational — pairing, the device list, the certificate pin, the
 * password — stays on Edge Connect's own pages, which work before a person is
 * signed in and from a device other than this one. A settings page can do
 * neither.
 *
 * **Where it sits, from dsh 0.1.7.** Three names have to line up, and each
 * mismatch fails silently:
 *
 * - The client service is `configForms`. The 0.1.5 service, `settingsScope`,
 *   exists in no current client, and a bundle that injects it never applies —
 *   which also holds the whole web boot on a pending entry.
 * - The page registers into `settings.section`, the list the harness Settings
 *   panel renders. The session-manager plugin uses the same seat.
 * - The form is keyed by the **Host entry id** (`edge-connect`) — the row id
 *   this bundle's patch declares, which the settings plane also serves as the
 *   namespace.
 *
 * The client context is declared structurally rather than imported from the
 * harness's client packages: this plugin is installed beside a harness it does
 * not control the version of, the same trade the node half makes by reaching
 * everything through `ctx`.
 *
 * The exception is `@deepseek-ai/dsh-client-ui-primitives`, a row of the
 * shell's frozen module table. `SettingsFormModel` is a **value** from it, and
 * re-implementing its staging, revision fencing, and read-back would be
 * several hundred lines of exactly the logic the harness already ships for
 * every settings page. It stays external in the bundle (see the module table
 * in `tsdown.config.ts`), so the harness's copy is the only one, and its types
 * come from the release the build is checked against.
 * @module dsh-edge-connect/client
 */

import { SettingsFormModel, type SettingsFormPathOp, type SettingsFormScope } from '@deepseek-ai/dsh-client-ui-primitives'
import { createEdgeConnectSettingsPage, type EdgeConnectCardState, type EdgeConnectValue } from './EdgeConnectCard.tsx'

/** Namespace the node half's row declares; the join key between the two halves. */
const EDGE_NAMESPACE = 'edge-connect'

/** Settings panel slot; the session-manager plugin uses this same seat. */
const SETTINGS_SECTION_SLOT = 'settings.section'

/** The write one field's staged text performs, mirroring the primitives' `SettingsFieldWrite`. */
type FieldWrite = { kind: 'set', value: unknown } | { kind: 'clear' }

/** One section field's conversion, mirroring the primitives' `SettingsFieldSpec`. */
interface EdgeConnectFieldSpec {
  field: string
  format: (value: unknown) => string
  parse: (text: string) => FieldWrite | undefined
}

/** A free-text field. An empty draft clears the field. */
function textField(field: string): EdgeConnectFieldSpec {
  return {
    field,
    format: value => (typeof value === 'string' ? value : ''),
    parse: (text) => {
      const trimmed = text.trim()
      return trimmed === '' ? { kind: 'clear' } : { kind: 'set', value: trimmed }
    },
  }
}

/** A whole-number field. An empty draft clears it; a non-number blocks the save. */
function numberField(field: string): EdgeConnectFieldSpec {
  return {
    field,
    format: value => (typeof value === 'number' ? String(value) : ''),
    parse: (text) => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'clear' }
      const parsed = Number(trimmed)
      return Number.isFinite(parsed) ? { kind: 'set', value: parsed } : undefined
    },
  }
}

/**
 * A field picked from a fixed set of strings, staged by a segmented control.
 * @param field - field name inside the namespace section.
 * @param options - the values the schema accepts.
 */
function choiceField(field: string, options: readonly string[]): EdgeConnectFieldSpec {
  return {
    field,
    format: value => (typeof value === 'string' ? value : ''),
    parse: (text) => {
      if (text === '') return { kind: 'clear' }
      return options.includes(text) ? { kind: 'set', value: text } : undefined
    },
  }
}

/** An on/off field, staged by a segmented control as the text `true` or `false`. */
function booleanField(field: string): EdgeConnectFieldSpec {
  return {
    field,
    format: value => (typeof value === 'boolean' ? String(value) : ''),
    parse: (text) => {
      if (text === '') return { kind: 'clear' }
      if (text === 'true') return { kind: 'set', value: true }
      if (text === 'false') return { kind: 'set', value: false }
      return undefined
    },
  }
}

/** A comma- or newline-separated string-list field. */
function listField(field: string): EdgeConnectFieldSpec {
  return {
    field,
    format: value => (Array.isArray(value) ? value.join(', ') : ''),
    parse: (text) => {
      const values = [...new Set(text.split(/[\n,]+/).map(part => part.trim()).filter(Boolean))]
      return values.length === 0 ? { kind: 'clear' } : { kind: 'set', value: values }
    },
  }
}

/**
 * Every field the page stages, in the order a person reasons about them.
 *
 * A control the page renders must have its spec here. The form model plans
 * its writes from these specs, and staging a field it has no spec for throws
 * on the next projection — which takes the whole page down, not one control.
 */
const FIELD_SPECS: readonly EdgeConnectFieldSpec[] = [
  textField('bind'),
  numberField('port'),
  numberField('proxyTimeoutMs'),
  numberField('rateLimitPerMinute'),
  numberField('peerTimeoutMs'),
  choiceField('privilegedMethods', ['allow-authenticated', 'loopback-only']),
  booleanField('uiSyncSettings'),
  booleanField('mdns'),
  booleanField('peersEnabled'),
  listField('publicHostnames'),
  listField('trustedHosts'),
  booleanField('withholdFingerprint'),
  booleanField('cloudflareTunnelEnabled'),
  textField('cloudflareTunnelExecutable'),
  textField('cloudflareTunnelConfigPath'),
  textField('cloudflareTunnelTunnel'),
  textField('cloudflareTunnelHostname'),
]

/** The writes one page's slot entry injects. */
interface EdgeConnectCardActions {
  edit: (field: string, text: string) => void
  resetField: (field: string) => void
  save: () => void
  discard: () => void
}

/** The snapshot store the page's bound hook reads through. */
interface EdgeConnectCardStore {
  getSnapshot: () => object
  subscribe: (listener: () => void) => () => void
}

/** The shared configuration form for one Host entry, as `ctx.configForms.get` returns it. */
type ConfigFormLike = SettingsFormScope<EdgeConnectValue>

/** Flat form fields backed by leaves of the nested `cloudflareTunnel` config. */
const FLAT_NESTED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  cloudflareTunnelEnabled: ['cloudflareTunnel', 'enabled'],
  cloudflareTunnelExecutable: ['cloudflareTunnel', 'executable'],
  cloudflareTunnelConfigPath: ['cloudflareTunnel', 'configPath'],
  cloudflareTunnelTunnel: ['cloudflareTunnel', 'tunnel'],
  cloudflareTunnelHostname: ['cloudflareTunnel', 'hostname'],
}

/** Read one nested value, reporting whether the property exists at all. */
function readNested(source: unknown, path: readonly string[]): { found: boolean, value?: unknown } {
  let current: unknown = source
  for (const key of path) {
    if (current === null || typeof current !== 'object') return { found: false }
    if (!Object.prototype.hasOwnProperty.call(current, key)) return { found: false }
    current = (current as Record<string, unknown>)[key]
  }
  return { found: true, value: current }
}

/** Add flat aliases for nested leaves without changing the nested object itself. */
function flattenLayer(layer: unknown): unknown {
  if (layer === null || typeof layer !== 'object' || Array.isArray(layer)) return layer
  const output = { ...(layer as Record<string, unknown>) }
  for (const [field, path] of Object.entries(FLAT_NESTED_FIELDS)) {
    const nested = readNested(layer, path)
    if (nested.found) output[field] = nested.value
  }
  return output
}

/**
 * Present the Host's nested tunnel settings as flat form fields.
 *
 * The shared form model always writes `path: [field]`; describing the tunnel
 * controls as flat fields and translating the one write path keeps the nested
 * config shape on disk while giving the Settings page ordinary controls.
 */
function flatFormScope(scope: ConfigFormLike): ConfigFormLike {
  const toNestedOp = (op: SettingsFormPathOp): SettingsFormPathOp => {
    if (op.path.length !== 1) return op
    const field = op.path[0]
    const path = field === undefined ? undefined : FLAT_NESTED_FIELDS[field]
    return path === undefined ? op : { ...op, path } as SettingsFormPathOp
  }
  return {
    getSnapshot: () => {
      const snapshot = scope.getSnapshot()
      return {
        ...snapshot,
        value: flattenLayer(snapshot.value) as EdgeConnectValue | undefined,
        base: flattenLayer(snapshot.base),
        user: flattenLayer(snapshot.user),
      }
    },
    subscribe: listener => scope.subscribe(listener),
    mutate: (ops, expectedRevision) => scope.mutate(ops.map(toNestedOp), expectedRevision),
  }
}

/** The slice of the client context this plugin uses. */
interface EdgeConnectClientContext {
  configForms: {
    get: (entryId: string) => ConfigFormLike
    whileServed: (
      namespaces: readonly string[],
      register: (served: ReadonlySet<string>) => () => void,
    ) => () => void
  }
  slots: {
    inject: (name: string, register: () => () => void) => () => void
    register: (spec: {
      name: string
      /** Row cell key, for list slots whose rows own a configuration page. */
      key?: string
      /** Entry id, for list seats such as `settings.section`. */
      id?: string
      /** Visible navigation label for a settings section. */
      label?: string | (() => string)
      /** Position among the seat's other entries. */
      order?: number
      inject?: () => object
    }, component: unknown) => () => void
  }
  effect: (callback: () => unknown, label?: string) => void
}

/** Services the renderer must have before this bundle registers anything. */
export const inject = ['slots', 'configForms']

/**
 * Stage the page's edits over Edge Connect namespace and register the page.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: EdgeConnectClientContext): void {
  // Built here rather than inside the component so the staging survives a
  // render: rebuilding the form on every render would discard drafts the
  // person is still typing.
  const section = ctx.configForms.get(EDGE_NAMESPACE)
  const controller = new EdgeConnectCardController(section)
  const settingsPage = createEdgeConnectSettingsPage(controller.inject())
  ctx.effect(() => () => { controller.dispose() }, 'dsh-edge-connect: settings form subscription')
  // `whileServed` ties the page to the Host: it registers once the describe
  // mirror carries the namespace and disposes when it stops, so a deployment
  // whose Edge Connect row is disabled shows no settings page at all, and a
  // remote browser — served no namespaces — none either. `slots.inject` waits
  // for the Settings panel to declare its slot, since apply order between
  // plugins is unconstrained.
  ctx.effect(
    () => ctx.configForms.whileServed([EDGE_NAMESPACE], () => ctx.slots.inject(SETTINGS_SECTION_SLOT, () => ctx.slots.register({
      name: SETTINGS_SECTION_SLOT,
      id: EDGE_NAMESPACE,
      order: 35,
      label: 'Edge Connect',
      inject: () => controller.inject(),
    }, settingsPage))),
    'dsh-edge-connect: settings page',
  )
}

/**
 * Edge Connect page's staged form, bound to the namespace the Host serves.
 *
 * `SettingsFormModel` owns the staging, the revision fencing, and the write,
 * but publishes through `bind(project)` and offers no `inject()` of its own —
 * the slot's inject face is the page's business. The harness's own pages each
 * carry a small controller like this one composing the two.
 */
class EdgeConnectCardController {
  readonly #scope: ConfigFormLike
  readonly #form: SettingsFormModel<EdgeConnectValue>
  readonly #store: EdgeConnectCardStore

  /**
   * @param scope - the shared configuration form for Edge Connect entry.
   */
  constructor(scope: ConfigFormLike) {
    this.#scope = flatFormScope(scope)
    this.#form = new SettingsFormModel<EdgeConnectValue>(this.#scope, [...FIELD_SPECS])
    // `bind` builds the store the component subscribes to and keeps it fed
    // from both the scope and the drafts, so it has to exist before the first
    // `inject()` hands it out.
    this.#store = this.#form.bind(() => this.#projection())
  }

  /** One projection of the form, rebuilt whenever the scope or a draft moves. */
  #projection(): EdgeConnectCardState {
    // The section as the Host last accepted it, for the read-only lines; the
    // controls read their staged text from the form instead.
    const raw = this.#scope.getSnapshot().value
    const value = (raw !== null && typeof raw === 'object') ? raw as EdgeConnectValue : undefined
    return {
      ...this.#form.shell(),
      value,
      bind: this.#form.field('bind'),
      port: this.#form.field('port'),
      proxyTimeoutMs: this.#form.field('proxyTimeoutMs'),
      rateLimitPerMinute: this.#form.field('rateLimitPerMinute'),
      peerTimeoutMs: this.#form.field('peerTimeoutMs'),
      privilegedMethods: this.#form.field('privilegedMethods'),
      uiSyncSettings: this.#form.field('uiSyncSettings'),
      mdns: this.#form.field('mdns'),
      peersEnabled: this.#form.field('peersEnabled'),
      publicHostnames: this.#form.field('publicHostnames'),
      trustedHosts: this.#form.field('trustedHosts'),
      withholdFingerprint: this.#form.field('withholdFingerprint'),
      cloudflareTunnelEnabled: this.#form.field('cloudflareTunnelEnabled'),
      cloudflareTunnelExecutable: this.#form.field('cloudflareTunnelExecutable'),
      cloudflareTunnelConfigPath: this.#form.field('cloudflareTunnelConfigPath'),
      cloudflareTunnelTunnel: this.#form.field('cloudflareTunnelTunnel'),
      cloudflareTunnelHostname: this.#form.field('cloudflareTunnelHostname'),
    }
  }

  /**
   * Build the face the page's slot entry injects.
   * @returns the bound snapshot hook plus the form's edit, reset, save, and discard actions.
   */
  inject(): { hooks: { edgeConnectCard: EdgeConnectCardStore } } & EdgeConnectCardActions {
    return {
      hooks: { edgeConnectCard: this.#store },
      ...this.#form.actions(),
    }
  }

  /** Release the form's accepted-value subscription. */
  dispose(): void {
    this.#form.dispose()
  }
}
