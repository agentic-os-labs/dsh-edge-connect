/**
 * First-run setup, driven through a real listener.
 *
 * The bug this file exists for: loopback is classified as the operator and let
 * through without signing in, so `/edge-connect/login` redirected a local browser
 * straight into the harness — past the only form that could set a password.
 * Edge Connect printed "open /edge-connect/login to set one" and that page bounced you.
 * Nothing caught it, because every earlier live check either used curl against
 * `/edge-connect/health` or set the password by POSTing the form directly.
 */
import { createServer, type Server } from 'node:http'
import { createContext, runInContext } from 'node:vm'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Authenticator } from '../src/auth/index.ts'
import { Config, plainConfig } from '../src/config.ts'
import { startListener, type EdgeConnectListener, type EdgeRuntime } from '../src/server.ts'
import { injectSecureContextShim } from '../src/secure-context.ts'
import { EdgeConnectStore } from '../src/state.ts'
import { pairingOrigins } from '../src/origins.ts'

let upstream: Server
let edgeConnect: EdgeConnectListener
let store: EdgeConnectStore
let auth: Authenticator
let runtime: EdgeRuntime
let dir: string
let base: string

/** One request to Edge Connect, without following redirects. */
async function get(path: string): Promise<{ status: number, location: string | null, body: string }> {
  const response = await fetch(`${base}${path}`, { redirect: 'manual' })
  return { status: response.status, location: response.headers.get('location'), body: await response.text() }
}

/** One form POST to Edge Connect, without following redirects. */
async function post(path: string, fields: Record<string, string>): Promise<{ status: number, location: string | null, body: string }> {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  })
  return { status: response.status, location: response.headers.get('location'), body: await response.text() }
}

/** One JSON claim against `/edge-connect/pair`, as a native client sends it. */
async function claim(code: string): Promise<{ status: number, retryAfter: string | null, body: string }> {
  const response = await fetch(`${base}/edge-connect/pair`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: 'Test device' }),
  })
  return {
    status: response.status,
    retryAfter: response.headers.get('retry-after'),
    body: await response.text(),
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dsh-edge-connect-routes-'))
  store = await EdgeConnectStore.open(dir)
  upstream = createServer((_req, res) => { res.writeHead(200); res.end('harness') })
  await new Promise<void>((resolve) => { upstream.listen(0, '127.0.0.1', () => { resolve() }) })
  const upstreamAddress = upstream.address()
  const upstreamPort = typeof upstreamAddress === 'object' && upstreamAddress !== null ? upstreamAddress.port : 0

  const config = plainConfig(Config({ stateDir: dir, port: 0, tls: 'off', mdns: false }) as Parameters<typeof plainConfig>[0])
  auth = new Authenticator(store, config)
  const runtimeOne = {
    auth,
    config,
    target: { host: '127.0.0.1', port: upstreamPort, timeoutMs: 5000 },
    log: () => undefined,
  }
  runtime = runtimeOne
  edgeConnect = await startListener({ runtime, bind: '127.0.0.1', port: 0, authorities: ['127.0.0.1', 'localhost'] })
  base = `http://127.0.0.1:${String(edgeConnect.port)}`
})

afterEach(async () => {
  await edgeConnect.close()
  auth.dispose()
  await store.close()
  await new Promise<void>((resolve) => { upstream.closeAllConnections(); upstream.close(() => { resolve() }) })
  await rm(dir, { recursive: true, force: true })
})

describe('first-run setup from the machine running the harness', () => {
  it('sends the sign-in page to the setup page while no password exists', async () => {
    const answer = await get('/edge-connect/login')
    expect(answer.status).toBe(303)
    expect(answer.location).toBe('/edge-connect/password')
  })

  it('serves a setup form that actually sets a password', async () => {
    const form = await get('/edge-connect/password')
    expect(form.status).toBe(200)
    expect(form.body).toContain('Set a password')
    expect(form.body).toContain('href="/"')
    expect(auth.hasPassword).toBe(false)

    const submitted = await post('/edge-connect/password', { password: 'a-long-test-password', confirm: 'a-long-test-password' })
    expect(submitted.status).toBe(303)
    expect(auth.hasPassword).toBe(true)
  })

  it('refuses a short password and says why, without losing the form', async () => {
    const answer = await post('/edge-connect/password', { password: 'short', confirm: 'short' })
    expect(answer.status).toBe(400)
    expect(answer.body).toContain('at least 10 characters')
    expect(auth.hasPassword).toBe(false)
  })

  it('refuses a mismatched confirmation', async () => {
    const answer = await post('/edge-connect/password', { password: 'a-long-test-password', confirm: 'something-else' })
    expect(answer.status).toBe(400)
    expect(answer.body).toContain('do not match')
    expect(auth.hasPassword).toBe(false)
  })

  it('offers to replace the password once one is set', async () => {
    await auth.setPassword('a-long-test-password')
    const form = await get('/edge-connect/password')
    expect(form.status).toBe(200)
    expect(form.body).toContain('Change the password')
    expect(form.body).toContain('href="/"')
  }, 20_000)
})

describe('pairing JSON certificate pin', () => {
  it('omits Edge Connect pin when withholdFingerprint is on, and keeps it otherwise', async () => {
    runtime.fingerprint = 'test-fingerprint'
    runtime.config.withholdFingerprint = true
    const hidden = await claim(auth.pairing.issue(8, 300_000, Date.now()).code)
    expect(hidden.status).toBe(200)
    const hiddenBody = JSON.parse(hidden.body) as Record<string, unknown>
    expect(hiddenBody.token).toBeTypeOf('string')
    expect(hiddenBody.fingerprint).toBeUndefined()

    runtime.config.withholdFingerprint = false
    const shown = await claim(auth.pairing.issue(8, 300_000, Date.now()).code)
    expect(shown.status).toBe(200)
    expect(JSON.parse(shown.body)).toMatchObject({ fingerprint: 'test-fingerprint' })
  })
})

describe('the operator is not asked to sign in', () => {
  it('passes a local request through to the harness', async () => {
    await auth.setPassword('a-long-test-password')
    const answer = await get('/')
    expect(answer.status).toBe(200)
    expect(answer.body).toBe('harness')
  }, 20_000)

  it('redirects the sign-in page onward once a password exists', async () => {
    await auth.setPassword('a-long-test-password')
    const answer = await get('/edge-connect/login?next=/workspace')
    expect(answer.status).toBe(303)
    expect(answer.location).toBe('/workspace')
  }, 20_000)
})

describe('the devices page', () => {
  it('reports that no password is set, and links to the page that sets one', async () => {
    const answer = await get('/edge-connect/devices')
    expect(answer.status).toBe(200)
    expect(answer.body).toContain('not set')
    expect(answer.body).toContain('/edge-connect/password')
  })

  it('reports a password once it exists', async () => {
    await auth.setPassword('a-long-test-password')
    const answer = await get('/edge-connect/devices')
    expect(answer.body).toContain('Change the password')
  }, 20_000)
})

describe('two rows for one phone can be told apart', () => {
  /** Enrol one device whose name, address, and id are pinned by the caller. */
  async function enrol(id: string, createdAt: number, lastSeenAt?: number): Promise<void> {
    await store.update((draft) => {
      draft.devices[id] = {
        id,
        name: 'samsung SM-S731B',
        tokenHash: `hash-${id}`,
        createdAt,
        expiresAt: createdAt + 30 * 24 * 60 * 60 * 1000,
        ...lastSeenAt !== undefined && { lastSeenAt, lastAddress: '192.168.0.85' },
      }
    })
  }

  it('says when each device was paired, next to when it was last seen', async () => {
    // Two pairings of one handset, two hours apart, the stale one never used:
    // every other column on the page reads the same for both rows.
    const now = Date.now()
    const older = now - 2 * 60 * 60 * 1000
    await enrol('aaaaaaaa1111', older, older)
    await enrol('bbbbbbbb2222', now)

    const answer = await get('/edge-connect/devices')
    expect(answer.status).toBe(200)
    expect(answer.body).toContain('paired 2 h ago')
    expect(answer.body).toContain('paired just now')
    expect(answer.body).toContain('last seen 2 h ago')
    expect(answer.body).toContain('last seen never')
  })

  it('shows a short tail of each id, so equal names are distinguishable', async () => {
    const now = Date.now()
    await enrol('aaaaaaaa1111', now, now)
    await enrol('bbbbbbbb2222', now, now)

    const answer = await get('/edge-connect/devices')
    expect(answer.body.match(/samsung SM-S731B/g)).toHaveLength(2)
    expect(answer.body).toContain('>1111<')
    expect(answer.body).toContain('>2222<')
  })
})

/** A crypto object carrying only what a browser exposes on an insecure origin. */
function insecureCrypto(): { getRandomValues: (into: Uint8Array) => Uint8Array, randomUUID?: () => string } {
  let next = 0
  return {
    getRandomValues: (into) => {
      for (let at = 0; at < into.length; at += 1) into[at] = (next += 37) & 0xff
      return into
    },
  }
}

/** Stands in for the function a secure context already provides. */
const browserRandomUuid = (): string => 'the-browser-implementation'

describe('minting ids on a page the browser does not call secure', () => {
  /** A document shaped like the one the frontend actually serves. */
  const index = '<!doctype html><html><head><meta charset="utf-8">'
    + '<script type="module" src="/assets/index.js"></script></head><body><div id="root"></div></body></html>'

  /**
   * Execute the injected script against one crypto object.
   * @param crypto - the object the script will find at `globalThis.crypto`.
   * @returns that same object, after the script has had its way with it.
   */
  function run(crypto: unknown): { randomUUID?: () => string } {
    const script = /<script id="dsh-edge-connect-secure-context">([\s\S]*?)<\/script>/.exec(
      injectSecureContextShim(index),
    )?.[1]
    expect(script).toBeDefined()
    runInContext(script ?? '', createContext({ crypto }))
    return crypto as { randomUUID?: () => string }
  }

  it('injects one classic script after the opening head tag', () => {
    const injected = injectSecureContextShim(index)
    expect(injected).toContain('<script id="dsh-edge-connect-secure-context">')
    // Ahead of the deferred module, which is the only ordering that matters:
    // the module runs after parsing, this runs during it.
    expect(injected.indexOf('dsh-edge-connect-secure-context')).toBeLessThan(injected.indexOf('/assets/index.js'))
  })

  it('is idempotent — the tap runs on every index response, including SPA fallbacks', () => {
    const once = injectSecureContextShim(index)
    expect(injectSecureContextShim(once)).toBe(once)
  })

  it('falls back to the body element when a document carries no head', () => {
    expect(injectSecureContextShim('<body></body>')).toContain('dsh-edge-connect-secure-context')
  })

  it('leaves a document with neither element alone, rather than pushing the doctype into quirks mode', () => {
    expect(injectSecureContextShim('not html at all')).toBe('not html at all')
  })

  it('mints an RFC 4122 version 4 UUID from getRandomValues', () => {
    const minted = run(insecureCrypto()).randomUUID?.()
    expect(minted).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('mints a different id each time, or every RPC would correlate to the same call', () => {
    const crypto = run(insecureCrypto())
    expect(crypto.randomUUID?.()).not.toBe(crypto.randomUUID?.())
  })

  it('defines nothing where the real function exists, so TLS and loopback are untouched', () => {
    const crypto = run({ ...insecureCrypto(), randomUUID: browserRandomUuid })
    expect(crypto.randomUUID).toBe(browserRandomUuid)
  })

  it('defines nothing without getRandomValues either — a Math.random id would only look like it worked', () => {
    expect(run({}).randomUUID).toBeUndefined()
  })

  it('survives a crypto object that refuses the definition', () => {
    const frozen = Object.freeze(insecureCrypto())
    expect(() => run(frozen)).not.toThrow()
    expect(frozen.randomUUID).toBeUndefined()
  })

  it('survives a page with no crypto at all, because it runs inside the harness response', () => {
    expect(() => run(undefined)).not.toThrow()
  })
})

describe('a reverse proxy on loopback is not the operator', () => {
  // What Funnel, Serve, nginx, and Caddy actually send: a loopback TCP peer
  // whose requests carry the address they are forwarding for.
  const proxied = { 'x-forwarded-for': '203.0.113.7' }

  it('answers the forwarded request with the gate, not the harness', async () => {
    const response = await fetch(`${base}/`, { headers: proxied, redirect: 'manual' })
    expect(response.status).toBe(403)
    expect(await response.text()).not.toBe('harness')
  })

  it('sends a forwarded browser to sign in', async () => {
    await auth.setPassword('a-long-test-password')
    const response = await fetch(`${base}/`, { headers: { ...proxied, accept: 'text/html' }, redirect: 'manual' })
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/edge-connect/login?next=%2F')
  }, 20_000)

  it('keeps first-run password setup away from the proxy', async () => {
    const response = await fetch(`${base}/edge-connect/password`, { headers: proxied, redirect: 'manual' })
    expect(response.status).toBe(403)
    expect(auth.hasPassword).toBe(false)
  })

  it('throttles the proxy, which the operator never is', async () => {
    const upstreamAddress = upstream.address()
    const upstreamPort = typeof upstreamAddress === 'object' && upstreamAddress !== null ? upstreamAddress.port : 0
    const config = plainConfig(Config({ stateDir: dir, port: 0, tls: 'off', mdns: false, rateLimitPerMinute: 1 }) as Parameters<typeof plainConfig>[0])
    const throttled = new Authenticator(store, config)
    const listener = await startListener({
      runtime: { auth: throttled, config, target: { host: '127.0.0.1', port: upstreamPort, timeoutMs: 5000 }, log: () => undefined },
      bind: '127.0.0.1',
      port: 0,
      authorities: ['127.0.0.1', 'localhost'],
    })
    try {
      const origin = `http://127.0.0.1:${String(listener.port)}`
      expect((await fetch(`${origin}/`, { headers: proxied })).status).toBe(403)
      expect((await fetch(`${origin}/`, { headers: proxied })).status).toBe(429)
      // The operator's own requests never enter the throttle the proxy filled.
      expect((await fetch(`${origin}/`)).status).toBe(200)
    } finally {
      await listener.close()
      throttled.dispose()
    }
  })
})

describe('a locked-out caller is told to wait, not that the code was wrong', () => {
  it('answers a pairing lockout with 429 and a Retry-After', async () => {
    auth.pairing.issue(8, 300_000, Date.now())
    // Default maxFailedAttempts is 5; spend them on a code that cannot match.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const refused = await claim('00000000')
      expect(refused.status).toBe(403)
      expect(refused.body).toContain('pairing-failed')
    }

    // The sixth is refused for a different reason, and says so. Reporting it as pairing-failed
    // sends someone to reload the pairing page, which spends another attempt proving the same
    // thing — the code is not what is wrong.
    const locked = await claim('00000000')
    expect(locked.status).toBe(429)
    expect(locked.body).toContain('rate-limited')
    expect(Number(locked.retryAfter)).toBeGreaterThan(0)
  })

  it('answers a sign-in lockout with a Retry-After, as the client contract promises', async () => {
    await post('/edge-connect/password', { password: 'a-long-test-password', confirm: 'a-long-test-password' })
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await post('/edge-connect/login', { password: 'wrong-password-here' })
    }

    const response = await fetch(`${base}/edge-connect/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: 'a-long-test-password' }).toString(),
    })
    expect(response.status).toBe(429)
    // The rate limiter set this header and the lockout did not, which are indistinguishable from
    // outside — so a client that trusted the documented header busy-retried against a lockout.
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0)
  })
})

describe('the pairing QR names an address a phone can reach', () => {
  /** Two candidate adapters, the LAN one first — the same shape Edge Connect computes per page load. */
  const LAN_AND_VPN = pairingOrigins({
    Ethernet: [{ address: '192.168.1.122', family: 'IPv4' }],
    'Tailscale': [{ address: '100.121.55.94', family: 'IPv4' }],
  }, 'https', 3443)

  it('falls back to loopback with a warning when the machine has no network address', async () => {
    const answer = await get('/edge-connect/pair')
    expect(answer.status).toBe(200)
    // This listener is plaintext, so the fallback origin is its own http one.
    expect(answer.body).toContain(`${base}/edge-connect/pair`)
    expect(answer.body).toContain('No network address was found')
  })

  it('uses the first network origin instead of loopback', async () => {
    runtime.pairingAddresses = () => LAN_AND_VPN
    const answer = await get('/edge-connect/pair')
    expect(answer.status).toBe(200)
    // The instructions and the QR both name the reachable origin, not 127.0.0.1.
    expect(answer.body).toContain('https://192.168.1.122:3443/edge-connect/pair')
    expect(answer.body).not.toContain('https://127.0.0.1:')
    expect(answer.body).toContain('Address your device can reach')
  })

  it('labels each option with its adapter and numeric address', async () => {
    runtime.pairingAddresses = () => LAN_AND_VPN
    const answer = await get('/edge-connect/pair')
    expect(answer.status).toBe(200)
    // The option text is readable; the value stays the full origin the QR needs.
    expect(answer.body).toContain('>Ethernet — 192.168.1.122</option>')
    expect(answer.body).toContain('>Tailscale — 100.121.55.94</option>')
    expect(answer.body).toContain('value="https://100.121.55.94:3443"')
    expect(answer.body).not.toContain('>https://192.168.1.122:3443</option>')
  })

  it('picks up an adapter that joined a network after Edge Connect started', async () => {
    // Tailscale connecting — or a laptop docking — changes the interface map
    // while Edge Connect is already listening. A list snapshotted at startup made
    // a connected tailnet look absent until the whole harness was restarted.
    let addresses = pairingOrigins({ Ethernet: [{ address: '192.168.1.122', family: 'IPv4' }] }, 'https', 3443)
    runtime.pairingAddresses = () => addresses

    const before = await get('/edge-connect/pair')
    // One candidate: no picker, but the QR and the instructions name it.
    expect(before.body).toContain('https://192.168.1.122:3443/edge-connect/pair')
    expect(before.body).not.toContain('100.121.55.94')

    addresses = pairingOrigins({
      Ethernet: [{ address: '192.168.1.122', family: 'IPv4' }],
      'Tailscale': [
        { address: '100.121.55.94', family: 'IPv4' },
        { address: 'fd7a:115c:a1e0::fc01:3761', family: 'IPv6' },
      ],
    }, 'https', 3443)

    const after = await get('/edge-connect/pair')
    expect(after.body).toContain('>Tailscale — 100.121.55.94</option>')
    expect(after.body).toContain('>Tailscale — fd7a:115c:a1e0::fc01:3761</option>')
  })

  it('lets the operator pick another interface', async () => {
    runtime.pairingAddresses = () => LAN_AND_VPN
    const answer = await get(`/edge-connect/pair?origin=${encodeURIComponent('https://100.121.55.94:3443')}`)
    expect(answer.status).toBe(200)
    expect(answer.body).toContain('https://100.121.55.94:3443/edge-connect/pair')
  })

  it('ignores an origin that is not one of this machine\'s addresses', async () => {
    runtime.pairingAddresses = () => LAN_AND_VPN
    const answer = await get(`/edge-connect/pair?origin=${encodeURIComponent('https://attacker.example:3443')}`)
    expect(answer.status).toBe(200)
    expect(answer.body).not.toContain('attacker.example')
  })
})

describe('settings JSON APIs', () => {
  it('serves the operator pairing, device, computer, and password state as JSON', async () => {
    const pairResponse = await fetch(`${base}/edge-connect/pair`, { headers: { accept: 'application/json' } })
    expect(pairResponse.status).toBe(200)
    const pair = await pairResponse.json() as { code?: unknown, qrSvg?: unknown, origins?: unknown }
    expect(typeof pair.code).toBe('string')
    expect(String(pair.qrSvg)).toContain('<svg')
    expect(Array.isArray(pair.origins)).toBe(true)

    const devicesResponse = await fetch(`${base}/edge-connect/devices`, { headers: { accept: 'application/json' } })
    expect(devicesResponse.status).toBe(200)
    const devices = await devicesResponse.json() as { devices?: unknown[] }
    expect(Array.isArray(devices.devices)).toBe(true)

    const computersResponse = await fetch(`${base}/edge-connect/computers`, { headers: { accept: 'application/json' } })
    expect(computersResponse.status).toBe(200)
    const computers = await computersResponse.json() as { peers?: unknown[] }
    expect(Array.isArray(computers.peers)).toBe(true)

    const passwordResponse = await fetch(`${base}/edge-connect/password`, { headers: { accept: 'application/json' } })
    expect(passwordResponse.status).toBe(200)
    const password = await passwordResponse.json() as { hasPassword?: unknown }
    expect(password.hasPassword).toBe(false)

    const tunnelResponse = await fetch(`${base}/edge-connect/tunnel/status`, {
      headers: { accept: 'application/json' },
    })
    expect(tunnelResponse.status).toBe(200)
    const tunnel = await tunnelResponse.json() as { cloudflare?: { origin?: unknown } }
    expect(tunnel.cloudflare?.origin).toBe('http://127.0.0.1:3443')
  })

  it('reports password validation failures as JSON and accepts a valid password', async () => {
    const short = await fetch(`${base}/edge-connect/password`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'short', confirm: 'short' }),
    })
    expect(short.status).toBe(400)
    expect(await short.json()).toMatchObject({ error: 'invalid-password' })

    const valid = await fetch(`${base}/edge-connect/password`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'a-long-test-password', confirm: 'a-long-test-password' }),
    })
    expect(valid.status).toBe(200)
    expect(await valid.json()).toMatchObject({ ok: true })
    expect(auth.hasPassword).toBe(true)
  })
})

describe('legacy DSH Mobile aliases', () => {
  it('serves the old health, pairing, and WebView handoff paths', async () => {
    const health = await fetch(`${base}/relay/health`, { headers: { accept: 'application/json' } })
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ service: 'dsh-relay', ok: true })

    const pairResponse = await fetch(`${base}/edge-connect/pair`, { headers: { accept: 'application/json' } })
    expect(pairResponse.status).toBe(200)
    const pair = await pairResponse.json() as { code?: string }
    expect(typeof pair.code).toBe('string')

    const claimed = await fetch(`${base}/relay/pair`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ code: pair.code, name: 'test android' }),
    })
    expect(claimed.status).toBe(200)
    const paired = await claimed.json() as { deviceId?: string, token?: string, expiresAt?: number }
    expect(typeof paired.deviceId).toBe('string')
    expect(typeof paired.token).toBe('string')
    expect(typeof paired.expiresAt).toBe('number')

    const opened = await fetch(`${base}/relay/session/open`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${String(paired.token)}`,
        'content-type': 'application/json',
        'x-forwarded-for': '198.51.100.10',
      },
      body: JSON.stringify({ next: '/' }),
    })
    expect(opened.status).toBe(200)
    const session = await opened.json() as { path?: string }
    expect(session.path).toMatch(/^\/relay\/session\/enter\?code=/)

    const entered = await fetch(`${base}${String(session.path)}`, { redirect: 'manual' })
    expect(entered.status).toBe(303)
    const setCookie = entered.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('dsh_edge_connect_device=')
    expect(setCookie).toContain('dsh_relay_device=')
  })
})
