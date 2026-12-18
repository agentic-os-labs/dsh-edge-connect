/**
 * Native Settings views for Edge Connect's device, pairing, computer, and
 * password operations.
 *
 * These replace the old iframe around the standalone relay pages. The server
 * still serves those pages for direct visits and non-browser clients; the
 * Settings client uses the same endpoints with `Accept: application/json` and
 * renders the same operations as ordinary React controls.
 */
import { useEffect, useState, type FormEvent } from 'react'
import css from './EdgeConnectSubpages.module.css'

interface OriginOption {
  readonly origin: string
  readonly label: string
}

interface PairData {
  readonly qrSvg: string
  readonly code: string
  readonly expiresAt: number
  readonly url: string
  readonly origins: readonly OriginOption[]
  readonly loopbackOnly: boolean
  readonly plainUrl?: string
  readonly fingerprint?: string
}

interface DeviceData {
  readonly id: string
  readonly name: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly lastSeenAt?: number
  readonly lastAddress?: string
  readonly revokedAt?: number
}

interface DevicesData {
  readonly devices: readonly DeviceData[]
  readonly now: number
  readonly tlsMode: string
  readonly hasPassword: boolean
  readonly fingerprint?: string
  readonly url: string
  readonly plainUrl?: string
}

interface PeerData {
  readonly id: string
  readonly linkId: string
  readonly name: string
  readonly url: string
  readonly createdAt: number
  readonly lastSeenAt?: number
  readonly lastAddress?: string
  readonly online: boolean
}

interface ComputersData {
  readonly name: string
  readonly now: number
  readonly origins: readonly OriginOption[]
  readonly fingerprint?: string
  readonly tlsMode: string
  readonly hasPassword: boolean
  readonly deviceCount: number
  readonly peers: readonly PeerData[]
  readonly enabled: boolean
  readonly navigable: boolean
}

interface PasswordData {
  readonly hasPassword: boolean
}

type Method = 'GET' | 'POST'

/** Call one of Edge Connect's JSON endpoints. */
async function request<T>(path: string, options: {
  readonly method?: Method
  readonly body?: Record<string, unknown>
} = {}): Promise<T> {
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    cache: 'no-store',
    headers: {
      accept: 'application/json',
      ...options.body === undefined ? {} : { 'content-type': 'application/json' },
    },
    ...options.body === undefined ? {} : { body: JSON.stringify(options.body) },
  })
  const body = await response.json().catch(() => ({})) as T & { message?: unknown, error?: unknown }
  if (!response.ok) {
    const message = typeof body.message === 'string'
      ? body.message
      : typeof body.error === 'string' ? body.error : `HTTP ${String(response.status)}`
    throw new Error(message)
  }
  return body
}

/** A short human-readable error. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A readable local timestamp. */
function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

/** The operator's pairing code and QR view. */
export function PairView() {
  const [data, setData] = useState<PairData | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (origin?: string): Promise<void> => {
    try {
      const query = origin === undefined || origin === '' ? '' : `?origin=${encodeURIComponent(origin)}`
      const next = await request<PairData>(`/edge-connect/pair${query}`)
      setData(next)
      setSelected(next.url)
      setError(null)
    } catch (cause) {
      setError(messageOf(cause))
    }
  }

  useEffect(() => { void load() }, [])

  const regenerate = async (): Promise<void> => {
    setBusy(true)
    try {
      await request<{ ok: boolean }>('/edge-connect/pair/new', { method: 'POST' })
      await load(selected)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  if (data === null) {
    return <div className={css.panel}><p className={css.muted}>{error ?? 'Loading pairing code…'}</p></div>
  }

  return (
    <div className={css.panel}>
      <h2 className={css.heading}>Pair a device</h2>
      <p className={css.muted}>
        Scan this with DSH Mobile, or open <span className={css.mono}>{data.url}/edge-connect/pair</span>
        {' '}and enter the code by hand.
      </p>
      {error !== null && <p className={css.error}>{error}</p>}
      <div className={css.qr} dangerouslySetInnerHTML={{ __html: data.qrSvg }} />
      <p className={css.code}>{data.code}</p>
      <p className={css.muted}>Expires {formatTime(data.expiresAt)}.</p>
      {data.loopbackOnly && (
        <p className={css.notice}>
          This code uses a loopback address, so another device cannot reach it. Connect this PC to the
          network the device is on, then make a new code.
        </p>
      )}
      {data.origins.length > 1 && (
        <label className={css.field}>
          <span className={css.label}>Address the QR encodes</span>
          <select
            className={css.select}
            value={selected}
            onChange={(event) => {
              const value = event.target.value
              setSelected(value)
              void load(value)
            }}
          >
            {data.origins.map(option => (
              <option key={option.origin} value={option.origin}>{option.label}</option>
            ))}
          </select>
        </label>
      )}
      <div className={css.actions}>
        <button type="button" className={css.button} disabled={busy} onClick={() => { void regenerate() }}>
          {busy ? 'Refreshing…' : 'New code'}
        </button>
      </div>
    </div>
  )
}

/** The paired-device list and its revoke/sign-out actions. */
export function DevicesView() {
  const [data, setData] = useState<DevicesData | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    try {
      setData(await request<DevicesData>('/edge-connect/devices'))
      setError(null)
    } catch (cause) {
      setError(messageOf(cause))
    }
  }

  useEffect(() => { void load() }, [])

  const revoke = async (deviceId: string): Promise<void> => {
    setBusy(deviceId)
    setNotice(null)
    try {
      await request<{ ok: boolean }>('/edge-connect/devices/revoke', { method: 'POST', body: { deviceId } })
      setNotice('Device revoked.')
      await load()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const signOutEverywhere = async (): Promise<void> => {
    setBusy('all')
    setNotice(null)
    try {
      await request<{ ok: boolean }>('/edge-connect/signout-everywhere', { method: 'POST' })
      setNotice('Every device and browser session was signed out. Use the Password tab to set a new password if this machine needs one.')
      await load()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  if (data === null) {
    return <div className={css.panel}><p className={css.muted}>{error ?? 'Loading paired devices…'}</p></div>
  }

  return (
    <div className={css.panel}>
      <h2 className={css.heading}>Paired devices</h2>
      <p className={css.muted}>
        {data.url} · TLS {data.tlsMode} · password {data.hasPassword ? 'set' : 'not set'}
      </p>
      {error !== null && <p className={css.error}>{error}</p>}
      {notice !== null && <p className={css.notice}>{notice}</p>}
      {data.devices.length === 0
        ? <p className={css.muted}>No paired devices yet.</p>
        : (
          <div className={css.list}>
            {data.devices.map(device => (
              <div className={css.row} key={device.id}>
                <div className={css.rowMeta}>
                  <span className={css.name}>
                    {device.name} <span className={css.mono}>{device.id.slice(-4)}</span>
                  </span>
                  <span className={css.sub}>
                    {device.revokedAt === undefined
                      ? `Added ${formatTime(device.createdAt)} · last seen ${device.lastSeenAt === undefined ? 'never' : formatTime(device.lastSeenAt)}`
                      : `Revoked ${formatTime(device.revokedAt)}`}
                  </span>
                </div>
                <button
                  type="button"
                  className={css.button}
                  disabled={device.revokedAt !== undefined || busy === device.id}
                  onClick={() => { void revoke(device.id) }}
                >
                  {busy === device.id ? 'Revoking…' : 'Revoke'}
                </button>
              </div>
            ))}
          </div>
        )}
      <div className={css.actions}>
        <button
          type="button"
          className={css.button}
          disabled={busy === 'all'}
          onClick={() => { void signOutEverywhere() }}
        >
          {busy === 'all' ? 'Signing out…' : 'Sign out everywhere'}
        </button>
      </div>
      {data.fingerprint !== undefined && (
        <p className={css.muted}>Certificate pin <span className={css.mono}>{data.fingerprint}</span></p>
      )}
    </div>
  )
}

/** Linked computers, the link form, and the open/unlink actions. */
export function ComputersView() {
  const [data, setData] = useState<ComputersData | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [selfUrl, setSelfUrl] = useState('')
  const [url, setUrl] = useState('')
  const [code, setCode] = useState('')
  const [pin, setPin] = useState('')

  const load = async (): Promise<void> => {
    try {
      const next = await request<ComputersData>('/edge-connect/computers')
      setData(next)
      setSelfUrl(current => current === '' ? (next.origins[0]?.origin ?? '') : current)
      setError(null)
    } catch (cause) {
      setError(messageOf(cause))
    }
  }

  useEffect(() => { void load() }, [])

  const connect = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy('connect')
    setNotice(null)
    try {
      await request<{ ok: boolean }>('/edge-connect/computers/connect', {
        method: 'POST',
        body: { url, code, pin, selfUrl },
      })
      setNotice('Linked. The other computer records this one too.')
      setUrl('')
      setCode('')
      setPin('')
      await load()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const openComputer = async (peerId: string): Promise<void> => {
    setBusy(peerId)
    try {
      const result = await request<{ ok: boolean, url: string }>('/edge-connect/computers/open', {
        method: 'POST',
        body: { peerId },
      })
      window.location.assign(result.url)
    } catch (cause) {
      setError(messageOf(cause))
      setBusy(null)
    }
  }

  const unlink = async (peerId: string): Promise<void> => {
    setBusy(peerId)
    setNotice(null)
    try {
      await request<{ ok: boolean }>('/edge-connect/computers/unlink', { method: 'POST', body: { peerId } })
      setNotice('Unlinked.')
      await load()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  if (data === null) {
    return <div className={css.panel}><p className={css.muted}>{error ?? 'Loading linked computers…'}</p></div>
  }

  const canConnect = data.enabled && data.origins.length > 0 && data.fingerprint !== undefined

  return (
    <div className={css.panel}>
      <h2 className={css.heading}>Computers</h2>
      <p className={css.muted}>
        {data.name} · TLS {data.tlsMode} · {String(data.deviceCount)} paired {data.deviceCount === 1 ? 'device' : 'devices'}
      </p>
      {error !== null && <p className={css.error}>{error}</p>}
      {notice !== null && <p className={css.notice}>{notice}</p>}
      {!data.enabled && (
        <p className={css.notice}>Linking computers is turned off. Turn on Link with other computers in Configuration.</p>
      )}
      {!data.navigable && (
        <p className={css.notice}>
          Open a linked computer from a browser at this PC&apos;s Edge Connect address. The harness window cannot
          load another computer&apos;s self-signed certificate. Linking itself works here.
        </p>
      )}
      {data.enabled && data.origins.length === 0 && (
        <p className={css.notice}>No network address was found. Connect this PC to the network, then reload this view.</p>
      )}
      {data.fingerprint !== undefined && (
        <p className={css.muted}>Certificate pin <span className={css.mono}>{data.fingerprint}</span></p>
      )}
      {canConnect && (
        <form className={css.form} onSubmit={(event) => { void connect(event) }}>
          <h3 className={css.heading}>Connect to another PC</h3>
          <p className={css.muted}>
            On the other PC, open its Pair a device page. It shows the code and pin this form asks for.
          </p>
          <label className={css.field}>
            <span className={css.label}>This PC&apos;s address the other PC will use</span>
            <select className={css.select} value={selfUrl} onChange={(event) => { setSelfUrl(event.target.value) }}>
              {data.origins.map(option => (
                <option key={option.origin} value={option.origin}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className={css.field}>
            <span className={css.label}>The other PC&apos;s Edge Connect address</span>
            <input
              className={css.input}
              type="url"
              value={url}
              onChange={(event) => { setUrl(event.target.value) }}
              placeholder="https://192.168.1.10:3443"
              required
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>Pairing code</span>
            <input
              className={css.input}
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => { setCode(event.target.value) }}
              required
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>Certificate pin (optional)</span>
            <input
              className={css.input}
              value={pin}
              onChange={(event) => { setPin(event.target.value) }}
              placeholder="The other PC's pairing page shows it"
            />
          </label>
          <div className={css.actions}>
            <button type="submit" className={css.button} disabled={busy === 'connect'}>
              {busy === 'connect' ? 'Connecting…' : 'Connect'}
            </button>
          </div>
        </form>
      )}
      <h3 className={css.heading}>Linked computers</h3>
      {data.peers.length === 0
        ? <p className={css.muted}>No computers linked yet.</p>
        : (
          <div className={css.list}>
            {data.peers.map(peer => (
              <div className={css.row} key={peer.id}>
                <div className={css.rowMeta}>
                  <span className={css.name}>
                    {peer.name} <span className={css.mono}>{peer.linkId.slice(-4)}</span>
                  </span>
                  <span className={css.sub}>
                    <span className={css.mono}>{peer.url}</span>
                  </span>
                  <span className={css.sub}>
                    {peer.online ? 'reachable' : 'not answering'} · last seen {peer.lastSeenAt === undefined ? 'never' : formatTime(peer.lastSeenAt)}
                  </span>
                </div>
                <div className={css.actions}>
                  <button
                    type="button"
                    className={css.button}
                    disabled={!peer.online || !data.navigable || busy === peer.id}
                    onClick={() => { void openComputer(peer.id) }}
                  >
                    {busy === peer.id ? 'Opening…' : 'Open'}
                  </button>
                  <button
                    type="button"
                    className={css.button}
                    disabled={busy === peer.id}
                    onClick={() => { void unlink(peer.id) }}
                  >
                    Unlink
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
    </div>
  )
}

/** Set or replace the relay password. */
export function PasswordView() {
  const [hasPassword, setHasPassword] = useState<boolean | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    request<PasswordData>('/edge-connect/password')
      .then(result => { setHasPassword(result.hasPassword) })
      .catch((cause: unknown) => { setError(messageOf(cause)) })
  }, [])

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setError(null)
    setNotice(null)
    if (password.length < 10) {
      setError('Use at least 10 characters.')
      return
    }
    if (password !== confirm) {
      setError('The two passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await request<{ ok: boolean }>('/edge-connect/password', {
        method: 'POST',
        body: { password, confirm },
      })
      setHasPassword(true)
      setPassword('')
      setConfirm('')
      setNotice('Password saved.')
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={css.panel}>
      <h2 className={css.heading}>{hasPassword === true ? 'Change the password' : 'Set a password'}</h2>
      <p className={css.muted}>
        {hasPassword === true
          ? 'Replacing the password does not sign anyone out. Use Sign out everywhere on the Devices tab for that.'
          : 'Nobody can sign in from the network until you set one. Anyone who does can run commands on this machine.'}
      </p>
      {error !== null && <p className={css.error}>{error}</p>}
      {notice !== null && <p className={css.notice}>{notice}</p>}
      <form className={css.form} onSubmit={(event) => { void submit(event) }}>
        <label className={css.field}>
          <span className={css.label}>{hasPassword === true ? 'New password' : 'Password'}</span>
          <input
            className={css.input}
            type="password"
            autoComplete="new-password"
            minLength={10}
            value={password}
            onChange={(event) => { setPassword(event.target.value) }}
            required
          />
        </label>
        <label className={css.field}>
          <span className={css.label}>Confirm</span>
          <input
            className={css.input}
            type="password"
            autoComplete="new-password"
            minLength={10}
            value={confirm}
            onChange={(event) => { setConfirm(event.target.value) }}
            required
          />
        </label>
        <div className={css.actions}>
          <button type="submit" className={css.button} disabled={busy}>
            {busy ? 'Saving…' : hasPassword === true ? 'Replace password' : 'Set password'}
          </button>
        </div>
      </form>
      <p className={css.muted}>At least 10 characters. Only reachable from the machine running the harness.</p>
    </div>
  )
}
