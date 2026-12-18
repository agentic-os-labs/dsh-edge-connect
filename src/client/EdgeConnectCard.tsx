/**
 * Edge Connect's configuration page in the harness **Settings** panel.
 *
 * What belongs here and what does not: pairing, revocation, and the
 * certificate pin live on Edge Connect's own pages, because they must work before
 * a person is signed in and from a device that is not this one. This page is
 * the configuration surface — the switches that change how Edge Connect behaves —
 * plus the way in to those pages.
 *
 * **The platform draws the frame.** The Settings panel heads the page and asks
 * this component for the form body — `SettingsForm` plus the fields.
 *
 * The page is only ever rendered on loopback. The harness decides whether a
 * settings namespace is served from `connection.isLoopback`, computed in the
 * browser from the page address, so a remote browser is served no namespaces
 * and the Settings panel offers no Edge Connect page there. The snapshot's
 * `writable` flag is what a read-only deployment looks like from in here.
 *
 * Edits are staged and written on save, as the neighbouring pages do. That is
 * not only for consistency: saving an Edge Connect field rebinds the listeners and
 * drops the connections in flight, so a control that committed as it settled
 * turned one change of mind into several disconnections.
 * @module dsh-edge-connect/client/EdgeConnectCard
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  Button,
  SegmentedTabs,
  SettingsForm,
  SettingsValueField,
  type SegmentedTab,
} from '@deepseek-ai/dsh-client-ui-primitives'
import css from './EdgeConnectCard.module.css'
import { ComputersView, DevicesView, PairView, PasswordView } from './EdgeConnectSubpages.tsx'

/** One setting the card exposes as a free-text or whole-number field. */
interface Field {
  readonly field: string
  readonly label: string
  readonly hint: string
  readonly numeric: boolean
}

/**
 * The free-text and number fields, in the order a person reasons about them.
 *
 * These and the switches below must stay in step with the specs the client
 * half registers on the form model: staging a field the model has no spec for
 * throws on the next projection, which takes the whole page down.
 */
const FIELDS: readonly Field[] = [
  {
    field: 'bind',
    label: 'Listen address',
    hint: 'The interface Edge Connect binds. 0.0.0.0 reaches every network this machine is on; 127.0.0.1 makes it unreachable from any device.',
    numeric: false,
  },
  {
    field: 'port',
    label: 'Listen port',
    hint: 'The port Edge Connect serves on. Changing it rebinds the listener.',
    numeric: true,
  },
  {
    field: 'proxyTimeoutMs',
    label: 'Upstream timeout (ms)',
    hint: 'How long a proxied request may wait on the harness before Edge Connect gives up on it.',
    numeric: true,
  },
  {
    field: 'rateLimitPerMinute',
    label: 'Requests per minute',
    hint: 'Requests allowed per minute from one source address, across every path.',
    numeric: true,
  },
  {
    field: 'peerTimeoutMs',
    label: 'Linked computer timeout (ms)',
    hint: 'How long one call to a linked computer may take before the page shows it as not answering.',
    numeric: true,
  },
  {
    field: 'publicHostnames',
    label: 'Public hostnames',
    hint: 'Extra names Edge Connect is reached by, such as a Cloudflare tunnel hostname. Comma-separated.',
    numeric: false,
  },
  {
    field: 'trustedHosts',
    label: 'Trusted hosts',
    hint: 'Extra Host authorities accepted, in addition to the public hostnames. Comma-separated.',
    numeric: false,
  },
  {
    field: 'cloudflareTunnelExecutable',
    label: 'cloudflared executable',
    hint: 'Path to cloudflared.exe. Leave empty to search PATH and common install folders.',
    numeric: false,
  },
  {
    field: 'cloudflareTunnelConfigPath',
    label: 'Cloudflare config path',
    hint: 'Path to the tunnel config.yml. Leave empty to search common locations.',
    numeric: false,
  },
  {
    field: 'cloudflareTunnelTunnel',
    label: 'Cloudflare tunnel name',
    hint: 'Tunnel name or UUID. Leave empty to read it from config.yml.',
    numeric: false,
  },
  {
    field: 'cloudflareTunnelHostname',
    label: 'Public hostname',
    hint: 'The hostname the tunnel exposes. Leave empty to read the first ingress hostname.',
    numeric: false,
  },
]

/** One switch the page offers, as a segmented control over a staged field. */
interface Choice {
  readonly field:
    | 'privilegedMethods'
    | 'uiSyncSettings'
    | 'mdns'
    | 'peersEnabled'
    | 'cloudflareTunnelEnabled'
    | 'withholdFingerprint'
  /** What the field resolves to when the section carries no value of its own. */
  readonly fallback: string
  readonly label: string
  readonly hint: string
  readonly options: readonly { readonly value: string, readonly label: string }[]
}

/** The switches, after the fields. */
const CHOICES: readonly Choice[] = [
  {
    field: 'privilegedMethods',
    fallback: 'allow-authenticated',
    label: 'Configuration access for remote clients',
    hint: 'The harness serves settings, credentials, model discovery, and its directory pickers only to the machine it runs on. This decides whether an authenticated remote client reaches them too. Clients admitted by network address never do.',
    options: [
      { value: 'allow-authenticated', label: 'Allow once authenticated' },
      { value: 'loopback-only', label: 'This machine only' },
    ],
  },
  {
    field: 'uiSyncSettings',
    fallback: 'true',
    label: 'Phone add-on placement',
    hint: 'With configuration kept to this machine, signed-in devices can still choose where each add-on shows (phone, desktop, both, or off). Nothing else in settings. Turn this off to keep that on this machine too.',
    options: [{ value: 'true', label: 'Allowed' }, { value: 'false', label: 'This machine only' }],
  },
  {
    field: 'mdns',
    fallback: 'true',
    label: 'Announce on the local network',
    hint: 'Publishes _dsh._tcp so a client can find Edge Connect without scanning the subnet.',
    options: [{ value: 'true', label: 'Announced' }, { value: 'false', label: 'Quiet' }],
  },
  {
    field: 'peersEnabled',
    fallback: 'true',
    label: 'Link with other computers',
    hint: 'Lets Edge Connect share this PC and connect to another PC from its Computers page. Both sides need this on.',
    options: [{ value: 'true', label: 'Allowed' }, { value: 'false', label: 'Off' }],
  },
  {
    field: 'cloudflareTunnelEnabled',
    fallback: 'false',
    label: 'Cloudflare tunnel',
    hint: 'Start and supervise cloudflared from Edge Connect. Changes apply when you press Save.',
    options: [{ value: 'true', label: 'Enabled' }, { value: 'false', label: 'Off' }],
  },
  {
    field: 'withholdFingerprint',
    fallback: 'false',
    label: 'Hide certificate pin',
    hint: 'Omit the self-signed pin from pairing JSON when a TLS-terminating proxy such as Cloudflare is in front.',
    options: [{ value: 'true', label: 'Hidden' }, { value: 'false', label: 'Included' }],
  },
]

/** Edge Connect configuration this card reads. */
export interface EdgeConnectValue {
  readonly bind?: string
  readonly port?: number
  readonly tls?: string
  readonly privilegedMethods?: string
  readonly uiSyncSettings?: boolean
  readonly mdns?: boolean
  readonly peersEnabled?: boolean
  readonly peerTimeoutMs?: number
  readonly publicHostnames?: readonly string[]
  readonly trustedHosts?: readonly string[]
  readonly withholdFingerprint?: boolean
  readonly cloudflareTunnelEnabled?: boolean
  readonly cloudflareTunnelExecutable?: string
  readonly cloudflareTunnelConfigPath?: string
  readonly cloudflareTunnelTunnel?: string
  readonly cloudflareTunnelHostname?: string
  readonly compat?: { readonly addressGrants?: boolean, readonly plainPort?: number }
}

/** One staged field, as the shared form model reports it. */
export interface FieldState {
  readonly text: string
  readonly overridden: boolean
  readonly invalid: boolean
}

/** The card-level state the shared form model reports. */
export interface Shell {
  readonly available: boolean
  readonly writable: boolean
  readonly dirty: boolean
  readonly invalid: boolean
  readonly saving: boolean
  readonly failed: boolean
}

/** The projection the renderer's bound hook returns. */
export interface EdgeConnectCardState extends Shell {
  readonly value: EdgeConnectValue | undefined
  readonly bind: FieldState
  readonly port: FieldState
  readonly proxyTimeoutMs: FieldState
  readonly rateLimitPerMinute: FieldState
  readonly peerTimeoutMs: FieldState
  readonly privilegedMethods: FieldState
  readonly uiSyncSettings: FieldState
  readonly mdns: FieldState
  readonly peersEnabled: FieldState
  readonly publicHostnames: FieldState
  readonly trustedHosts: FieldState
  readonly withholdFingerprint: FieldState
  readonly cloudflareTunnelEnabled: FieldState
  readonly cloudflareTunnelExecutable: FieldState
  readonly cloudflareTunnelConfigPath: FieldState
  readonly cloudflareTunnelTunnel: FieldState
  readonly cloudflareTunnelHostname: FieldState
}

/** Props the renderer composes for this card. */
export interface EdgeConnectCardProps {
  /** Which part of the card the platform is asking for. */
  view?: 'summary' | 'page'
  /** Bound from the injected `hooks` compartment. */
  useEdgeConnectCard: <T>(select: (state: EdgeConnectCardState) => T) => T
  /** Stage draft text for one section field. */
  edit: (field: string, text: string) => void
  /** Stage a clear, so saving lets the field re-inherit the composition layer. */
  resetField: (field: string) => void
  /** Write every staged edit. */
  save: () => void
  /** Drop every staged edit. */
  discard: () => void
}

/** The controller face the Settings page binds to directly. */
export interface EdgeConnectCardFace {
  readonly hooks: {
    readonly edgeConnectCard: {
      getSnapshot: () => object
      subscribe: (listener: () => void) => () => void
    }
  }
  edit: (field: string, text: string) => void
  resetField: (field: string) => void
  save: () => void
  discard: () => void
}

/** Tunnel discovery result returned by the host's `/edge-connect/tunnel/status`. */
interface CloudflareTunnelStatus {
  readonly enabled: boolean
  readonly executableFound: boolean
  readonly executable: string | null
  readonly configFound: boolean
  readonly configPath: string | null
  readonly tunnelName: string | null
  readonly hostname: string | null
  readonly ready: boolean
  readonly platform?: string
  readonly arch?: string
}

/**
 * The option a switch shows as selected: the staged draft when there is one,
 * the stored value otherwise, and the schema default when neither exists.
 * @param choice - the switch being read.
 * @param state - the page's projection.
 * @returns the option string the control should show as selected.
 */
function currentChoice(choice: Choice, state: EdgeConnectCardState): string {
  const text = state[choice.field].text
  return text === '' ? choice.fallback : text
}

/**
 * Render Edge Connect's configuration page.
 * @param props - the bound snapshot hook and the form actions.
 * @returns the one-liner or the form; the platform supplies the frame.
 */
export function EdgeConnectCard(props: EdgeConnectCardProps) {
  const state = props.useEdgeConnectCard(current => current)
  const [tunnel, setTunnel] = useState<CloudflareTunnelStatus | null>(null)
  const [tunnelError, setTunnelError] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)
  const [installNotice, setInstallNotice] = useState<string | null>(null)
  const [tunnelRefresh, setTunnelRefresh] = useState(0)
  const tunnelConfigKey = JSON.stringify([
    state.value?.cloudflareTunnelEnabled,
    state.value?.cloudflareTunnelExecutable,
    state.value?.cloudflareTunnelConfigPath,
    state.value?.cloudflareTunnelTunnel,
    state.value?.cloudflareTunnelHostname,
  ])

  useEffect(() => {
    if (props.view !== 'page') return
    let alive = true
    fetch('/edge-connect/tunnel/status', { headers: { accept: 'application/json' }, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
        return await response.json() as { cloudflare?: CloudflareTunnelStatus }
      })
      .then((body) => {
        if (alive && body.cloudflare !== undefined) {
          setTunnel(body.cloudflare)
          setTunnelError(false)
        }
      })
      .catch(() => {
        if (alive) setTunnelError(true)
      })
    return () => { alive = false }
  }, [props.view, tunnelRefresh, tunnelConfigKey])

  // The summary is the row's one-liner. Without it the list falls back to the
  // package's npm description, which reads as a styling bug rather than a
  // missing implementation.
  if (props.view === 'summary') {
    return 'Authenticated remote access: TLS, device pairing, and per-device revocation.'
  }

  const installCloudflared = async (): Promise<void> => {
    setInstalling(true)
    setInstallError(null)
    setInstallNotice(null)
    try {
      const response = await fetch('/edge-connect/tunnel/install', {
        method: 'POST',
        headers: { accept: 'application/json' },
      })
      const body = await response.json().catch(() => ({})) as {
        path?: unknown
        message?: unknown
        alreadyInstalled?: unknown
      }
      if (!response.ok) {
        throw new Error(typeof body.message === 'string' ? body.message : `HTTP ${String(response.status)}`)
      }
      if (typeof body.path === 'string') {
        props.edit('cloudflareTunnelExecutable', body.path)
        setInstallNotice(body.alreadyInstalled === true
          ? `cloudflared was already installed at ${body.path}.`
          : `cloudflared installed at ${body.path}.`)
      } else {
        setInstallNotice('cloudflared is ready.')
      }
      setTunnelRefresh(value => value + 1)
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : String(error))
    } finally {
      setInstalling(false)
    }
  }

  const value = state.value
  const disabled = !state.writable
  const scheme = value?.tls === 'off' ? 'http' : 'https'
  const tunnelOrigin = `${scheme}://127.0.0.1:${String(value?.port ?? 3443)}`
  const plainPort = value?.compat?.plainPort ?? 0

  return (
    <SettingsForm
      labels={{
        unavailable: 'This plugin is not loaded, so it cannot be configured.',
        readOnly: 'This deployment stores settings read-only.',
        saveFailed: 'This deployment did not accept those values. They are still staged.',
        save: 'Save',
        saving: 'Saving…',
      }}
      state={state}
      onSave={props.save}
      onDiscard={props.discard}
    >
      {FIELDS.map(field => (
        <SettingsValueField
          key={field.field}
          id={`plugin-config-edge-connect-${field.field}`}
          label={field.label}
          hint={field.hint}
          overriddenLabel="Overridden"
          resetLabel="Reset"
          invalidLabel="Enter a number, or leave blank to use the default."
          numeric={field.numeric}
          disabled={disabled}
          {...state[field.field as keyof EdgeConnectCardState] as FieldState}
          onEdit={(text) => { props.edit(field.field, text) }}
          onReset={() => { props.resetField(field.field) }}
        />
      ))}

      <div className={css.field}>
        <span className={css.label}>Listening</span>
        <span className={css.value}>
          {`${scheme}://<this machine>:${String(value?.port ?? 3443)}`}
          {value?.bind === '127.0.0.1' ? ' — loopback only, no device can reach it' : ''}
        </span>
      </div>

      <div className={css.field}>
        <span className={css.label}>Transport</span>
        <span className={css.value}>
          {value?.tls === 'off'
            ? 'Plaintext — anything on the network path can read the traffic and the credentials on it'
            : value?.tls === 'files'
              ? 'A certificate you supplied'
              : 'Self-signed, with a pin published on the pairing page'}
        </span>
      </div>

      <div className={css.field}>
        <span className={css.label}>Cloudflare tunnel</span>
        <span className={css.value}>
          {tunnel === null
            ? (tunnelError ? 'Tunnel status is not available.' : 'Checking for cloudflared and its config…')
            : tunnel.enabled
              ? (tunnel.ready
                  ? `Enabled — ${tunnel.executable ?? 'cloudflared'} · ${tunnel.configPath ?? 'config not found'} · tunnel ${tunnel.tunnelName ?? '?'}${tunnel.hostname === null ? '' : ` · ${tunnel.hostname}`}`
                  : 'Enabled, but cloudflared, its config file, or the tunnel name was not found. Edge Connect still runs.')
              : tunnel.executableFound
                ? `Found ${tunnel.executable ?? 'cloudflared'}${tunnel.tunnelName === null ? '' : ` (tunnel ${tunnel.tunnelName})`}${tunnel.hostname === null ? '' : ` for ${tunnel.hostname}`}. Not enabled. Turn on Cloudflare tunnel in this page to use it.`
                : 'cloudflared not found.'}
        </span>
        {tunnel !== null && !tunnel.executableFound && (
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || installing}
            onClick={() => { void installCloudflared() }}
          >
            {installing ? 'Installing cloudflared…' : 'Install cloudflared'}
          </Button>
        )}
        {installError !== null && (
          <p className={css.hint}>Install failed: {installError}</p>
        )}
        {installNotice !== null && (
          <p className={css.hint}>{installNotice}</p>
        )}
      </div>

      <div className={css.info}>
        <p className={css.infoTitle}>Cloudflare tunnel setup</p>
        <p className={css.infoText}>
          Cloudflare tunnel is optional. Pairing on your local network does not need it. For access from the
          internet, you still need a Cloudflare account and a domain on Cloudflare.
        </p>
        <ol className={css.infoList}>
          <li>
            Install cloudflared. Edge Connect installs the official binary for Windows, macOS, or Linux; it
            does not create the tunnel.
          </li>
          <li>
            In a terminal, sign in and create a tunnel:{' '}
            <code className={css.infoCode}>cloudflared tunnel login</code>,{' '}
            <code className={css.infoCode}>cloudflared tunnel create &lt;name&gt;</code>, then{' '}
            <code className={css.infoCode}>cloudflared tunnel route dns &lt;name&gt; &lt;hostname&gt;</code>.
          </li>
          <li>
            Create <code className={css.infoCode}>config.yml</code> for the tunnel with an ingress rule for
            your hostname pointing at <code className={css.infoCode}>{tunnelOrigin}</code>. For Edge
            Connect&apos;s self-signed certificate, set <code className={css.infoCode}>originRequest.noTLSVerify</code>
            {' '}to <code className={css.infoCode}>true</code>.
          </li>
          <li>
            Set the config path above, turn on Cloudflare tunnel, and press Save.
          </li>
        </ol>
        <p className={css.infoText}>
          Installing cloudflared only adds the binary. It does not create the tunnel, DNS record, or
          config file.
        </p>
      </div>

      {plainPort > 0 && (
        <div className={css.warn}>
          {`A plain listener is running on port ${String(plainPort)} for DSH Mobile 0.5.0. It carries no configuration access, and the clients it admits are recognised by network address rather than a credential.`}
        </div>
      )}

      {CHOICES.map(choice => (
        <div className={css.field} key={choice.field}>
          <span className={css.label}>{choice.label}</span>
          <div className={css.segmented} role="group" aria-label={choice.label}>
            {choice.options.map((option) => {
              const on = option.value === currentChoice(choice, state)
              return (
                <button
                  type="button"
                  key={option.value}
                  className={on ? `${css.segment} ${css.segmentOn}` : css.segment}
                  aria-pressed={on}
                  disabled={disabled || state.saving}
                  onClick={() => { props.edit(choice.field, option.value) }}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
          <p className={css.hint}>{choice.hint}</p>
        </div>
      ))}

      <p className={css.hint}>
        Saving rebinds the listeners, which drops connections in flight — a phone mid-session
        reconnects on its own.
      </p>
    </SettingsForm>
  )
}

/**
 * Build the Settings-panel component around one live form controller.
 *
 * The Settings section renders components registered directly; it does not
 * provide the per-slot injected props the old Plugins row page received. The
 * returned component therefore binds the snapshot store itself, and renders
 * the same form in its full-page mode.
 * @param face - hooks and actions from the form controller.
 * @returns the settings page component.
 */
type SettingsView = 'configuration' | 'pair' | 'devices' | 'computers' | 'password'

const SETTINGS_TABS: readonly [SegmentedTab<SettingsView>, ...SegmentedTab<SettingsView>[]] = [
  {
    value: 'configuration',
    label: 'Configuration',
    id: 'edge-connect-tab-configuration',
    panelId: 'edge-connect-panel-configuration',
  },
  { value: 'pair', label: 'Pair', id: 'edge-connect-tab-pair', panelId: 'edge-connect-panel-pair' },
  { value: 'devices', label: 'Devices', id: 'edge-connect-tab-devices', panelId: 'edge-connect-panel-devices' },
  {
    value: 'computers',
    label: 'Computers',
    id: 'edge-connect-tab-computers',
    panelId: 'edge-connect-panel-computers',
  },
  { value: 'password', label: 'Password', id: 'edge-connect-tab-password', panelId: 'edge-connect-panel-password' },
]

export function createEdgeConnectSettingsPage(face: EdgeConnectCardFace): () => JSX.Element {
  const useEdgeConnectCard = <T,>(select: (state: EdgeConnectCardState) => T): T => {
    const state = useSyncExternalStore(
      face.hooks.edgeConnectCard.subscribe,
      face.hooks.edgeConnectCard.getSnapshot,
    ) as EdgeConnectCardState
    return select(state)
  }
  return function EdgeConnectSettingsPage() {
    const [view, setView] = useState<SettingsView>('configuration')
    return (
      <div>
        <SegmentedTabs
          items={SETTINGS_TABS}
          value={view}
          onChange={setView}
          label="Edge Connect sections"
        />
        <div
          role="tabpanel"
          id={`edge-connect-panel-${view}`}
          aria-labelledby={`edge-connect-tab-${view}`}
        >
          {view === 'configuration' && (
            <EdgeConnectCard
              view="page"
              useEdgeConnectCard={useEdgeConnectCard}
              edit={face.edit}
              resetField={face.resetField}
              save={face.save}
              discard={face.discard}
            />
          )}
          {view === 'pair' && <PairView />}
          {view === 'devices' && <DevicesView />}
          {view === 'computers' && <ComputersView />}
          {view === 'password' && <PasswordView />}
        </div>
      </div>
    )
  }
}
