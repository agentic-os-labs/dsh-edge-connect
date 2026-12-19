/**
 * Edge Connect's own endpoints, everything under `/edge-connect`.
 *
 * These are the pages and the small JSON API that gate the proxy: sign-in,
 * device enrolment, the device list, and revocation. Nothing here is
 * forwarded upstream.
 *
 * Two rules shape the whole module. Invitations are issued only to an
 * operator — a request arriving on loopback, or one already carrying a
 * password session — never to the device asking to be paired, because an
 * endpoint that mints its own invitations on demand is a confused deputy. And
 * every unauthorized answer is HTTP 403, never 401: DSH Mobile reads 403 as
 * "the harness is there and refused this address", which is a usable pairing
 * hint, and anything else as "not a harness at all".
 * @module dsh-edge-connect/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import QRCode from 'qrcode'
import type { Authenticator, Identity } from './auth/index.ts'
import { DEVICE_COOKIE, SESSION_COOKIE } from './auth/index.ts'
import { pairingPayload } from './auth/pairing.ts'
import { installCloudflared, resolveCloudflareTunnel } from './cloudflare.ts'
import type { ComputersContext } from './computers.ts'
import { acceptLink, connectToPeer, listPeers, openNonces, requestOpen } from './computers.ts'
import type { Config } from './config.ts'
import type { PairingAddress } from './origins.ts'
import { isLoopbackOrigin, pairingOriginOptions } from './origins.ts'
import { peerName } from './peers.ts'
import {
  claimPage,
  computersPage,
  devicesPage,
  handoffPage,
  loginPage,
  messagePage,
  pairPage,
  pairedPage,
  passwordPage,
} from './pages/views.ts'
import { parseFields, readBody, safeNextPath, sendHtml, sendJson, sendRedirect, sessionCookie, wantsJson } from './wire.ts'

/** Prefix owning every route in this module. */
export const EDGE_PREFIX = '/edge-connect'

/** Legacy prefix kept for the current DSH Mobile Android client. */
export const LEGACY_PREFIX = '/relay'

/** The old client expects this device cookie name after its WebView handoff. */
const LEGACY_DEVICE_COOKIE = 'dsh_relay_device'

/** Old DSH Mobile paths mapped onto the current implementation. */
const LEGACY_ROUTE_ALIASES: Readonly<Record<string, string>> = {
  '/relay/health': '/edge-connect/health',
  '/relay/login': '/edge-connect/login',
  '/relay/pair': '/edge-connect/pair',
  '/relay/session/open': '/edge-connect/session/open',
  '/relay/session/enter': '/edge-connect/session/enter',
}

/**
 * Whether a path belongs to Edge Connect on either its current or legacy prefix.
 * @param pathname - a URL pathname.
 * @returns true for `/edge-connect...` and `/relay...`.
 */
export function isEdgeConnectPath(pathname: string): boolean {
  return pathname === EDGE_PREFIX || pathname.startsWith(`${EDGE_PREFIX}/`)
    || pathname === LEGACY_PREFIX || pathname.startsWith(`${LEGACY_PREFIX}/`)
}

/** Longest landing path a session handoff accepts; anything longer lands on the root. */
const MAX_NEXT_LENGTH = 2048

/** What a route handler is given. */
export interface RouteContext {
  readonly auth: Authenticator
  readonly config: Config
  readonly identity: Identity
  readonly address: string
  /** Origin the client reached Edge Connect on, for links and the QR payload. */
  readonly origin: string
  /**
   * The machine's network addresses a phone could reach Edge Connect at, best
   * guess first, each carrying the label the picker shows.
   *
   * Called when the pairing page renders rather than stored, so an adapter
   * that joined a network after Edge Connect started (a VPN, Tailscale) is
   * offered without restarting the harness. The page is usually opened on the
   * machine itself, whose own origin is loopback — an address no phone can
   * reach — so these are the alternatives the QR and the address picker use;
   * empty when the machine has no other address.
   */
  readonly pairingAddresses: () => readonly PairingAddress[]
  /** Plain-HTTP origin, when the compatibility listener is running. */
  readonly plainOrigin?: string | undefined
  /** SPKI pin of the served certificate; absent on a plaintext listener. */
  readonly fingerprint?: string | undefined
  /** Whether this request arrived over TLS, deciding the cookie's Secure flag. */
  readonly secure: boolean
  readonly now: number
}

/**
 * Where a session handoff lands, confined to this origin.
 *
 * It ends up in a `Location` header, so anything outside printable ASCII is
 * refused outright rather than escaped: a control character there is a header
 * injection, and no harness route needs one.
 * @param requested - the `next` the app asked for, if any.
 * @returns a same-origin absolute path, defaulting to the root.
 */
function landingPath(requested: string | undefined): string {
  if (requested === undefined || requested.length > MAX_NEXT_LENGTH) return '/'
  if (!/^[\x21-\x7e]*$/.test(requested)) return '/'
  return safeNextPath(requested)
}

/** Whether this identity may issue invitations and manage devices. */
function isOperator(identity: Identity): boolean {
  return identity.credential === 'loopback' || identity.credential === 'session'
}

/** Whether this identity may see the harness at all. */
export function isAuthenticated(identity: Identity): boolean {
  return identity.credential !== 'none'
}

/**
 * The context the linking handlers work from.
 * @param context - this request's route context.
 * @returns the same facts, narrowed to what computer linking needs.
 */
function computersContextOf(context: RouteContext): ComputersContext {
  return {
    auth: context.auth,
    config: context.config,
    origin: context.origin,
    fingerprint: context.fingerprint,
    address: context.address,
    now: context.now,
  }
}

/**
 * Render the Computers page from live state, probing each link as it does.
 * @param context - this request's route context.
 * @param extra - an error to show, or which confirmation was just completed.
 * @returns the document.
 */
async function renderComputers(
  context: RouteContext,
  extra: { readonly error?: string | undefined, readonly linked?: boolean | undefined, readonly unlinked?: boolean | undefined },
): Promise<string> {
  const peers = await listPeers(computersContextOf(context))
  // A loopback origin is this machine talking to itself; the other computer
  // cannot use it. The pairing page keeps it as a last-resort QR target, but
  // here it would only offer a link that is guaranteed to fail.
  const origins = pairingOriginOptions(context.origin, context.pairingAddresses())
    .filter(entry => !isLoopbackOrigin(entry.origin))
  return computersPage({
    name: peerName(),
    now: context.now,
    origins,
    fingerprint: context.fingerprint,
    tlsMode: context.config.tls,
    hasPassword: context.auth.hasPassword,
    deviceCount: context.auth.devices.length,
    peers,
    enabled: context.config.peersEnabled,
    navigable: context.secure,
    ...extra,
  })
}

/**
 * Refuse a request, in whichever representation the caller asked for.
 * @param req - the inbound request, read for its Accept header.
 * @param res - the response to write.
 * @param message - the reason, safe to show a client.
 */
function refuse(req: IncomingMessage, res: ServerResponse, message: string): void {
  if (wantsJson(req)) {
    sendJson(res, 403, { error: 'forbidden', message })
    return
  }
  sendHtml(res, 403, messagePage({ title: 'Not allowed', message, kind: 'error' }))
}

/**
 * Render the QR carrying an invitation.
 * @param context - Edge Connect's origins and certificate identity.
 * @param code - the live invitation.
 * @param selected - the origin the QR should name: one a phone can reach.
 * @param options - every reachable origin, selected first, for clients that
 * support failover.
 * @returns the QR as inline SVG.
 */
async function renderQr(
  context: RouteContext,
  code: { code: string, expiresAt: number },
  selected: string,
  options: readonly PairingAddress[],
): Promise<string> {
  const urls = options.map(entry => entry.origin)
  const payload = pairingPayload({
    url: selected,
    urls: urls.length > 1 ? urls : undefined,
    plainUrl: context.plainOrigin,
    fingerprint: context.fingerprint,
    code,
  })
  return QRCode.toString(JSON.stringify(payload), {
    type: 'svg',
    margin: 0,
    errorCorrectionLevel: 'M',
    color: { dark: '#0f1115', light: '#ffffff' },
  })
}

/**
 * Handle one `/edge-connect` request.
 * @param req - the inbound request.
 * @param res - the response, owned entirely by this call.
 * @param url - the parsed request URL.
 * @param context - Edge Connect's live state for this request.
 * @returns resolution once the response is finished.
 */
export async function handleEdgeRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  context: RouteContext,
): Promise<void> {
  const { auth, config, identity, now } = context
  const originalPath = url.pathname
  const legacy = originalPath === LEGACY_PREFIX || originalPath.startsWith(`${LEGACY_PREFIX}/`)
  const path = legacy ? LEGACY_ROUTE_ALIASES[originalPath] ?? originalPath : originalPath
  const method = req.method ?? 'GET'

  // Liveness only. It names the product and nothing about the harness behind
  // it, so an unauthenticated scan learns no more than that a port is open.
  if (path === '/edge-connect/health' && (method === 'GET' || method === 'HEAD')) {
    sendJson(res, 200, { service: legacy ? 'dsh-relay' : 'dsh-edge-connect', ok: true })
    return
  }

  if (path === '/edge-connect/tunnel/status' && method === 'GET') {
    if (!isOperator(identity)) {
      refuse(req, res, 'Tunnel status is available only on the machine running the harness or after signing in.')
      return
    }
    const tunnel = resolveCloudflareTunnel(config.cloudflareTunnel)
    sendJson(res, 200, {
      service: 'dsh-edge-connect',
      cloudflare: {
        enabled: tunnel.enabled,
        executableFound: tunnel.executableFound,
        executable: tunnel.executable ?? null,
        configFound: tunnel.configFound,
        configPath: tunnel.configPath ?? null,
        tunnelName: tunnel.tunnelName ?? null,
        hostname: tunnel.hostname ?? null,
        ready: tunnel.ready,
        platform: process.platform,
        arch: process.arch,
        origin: `${config.tls === 'off' ? 'http' : 'https'}://127.0.0.1:${String(config.port === 0 ? 3443 : config.port)}`,
      },
    })
    return
  }

  if (path === '/edge-connect/tunnel/install' && method === 'POST') {
    if (!isOperator(identity)) {
      refuse(req, res, 'Installing cloudflared is available only on the machine running the harness or after signing in.')
      return
    }
    try {
      const result = await installCloudflared(resolveCloudflareTunnel(config.cloudflareTunnel))
      sendJson(res, 200, result)
    } catch (error) {
      sendJson(res, 502, {
        error: 'install-failed',
        message: error instanceof Error ? error.message : String(error),
      })
    }
    return
  }

  if (path === '/edge-connect/login' && method === 'GET') {
    // Setup comes before the redirect. A loopback request is the operator and
    // is let through to the harness without signing in — which, before this
    // branch existed, meant the one place a password could be set bounced
    // straight past the form and no password could ever be set at all.
    if (!auth.hasPassword && isOperator(identity)) {
      sendRedirect(res, '/edge-connect/password')
      return
    }
    if (isAuthenticated(identity)) {
      sendRedirect(res, safeNextPath(url.searchParams.get('next')))
      return
    }
    if (!auth.hasPassword) {
      refuse(req, res, 'No password is set yet. Set one from the machine running the harness first.')
      return
    }
    sendHtml(res, 200, loginPage({ next: safeNextPath(url.searchParams.get('next')) }))
    return
  }

  if (path === '/edge-connect/password' && method === 'GET') {
    if (auth.hasPassword ? !isOperator(identity) : identity.credential !== 'loopback') {
      refuse(req, res, 'Set the password from the machine running the harness.')
      return
    }
    if (wantsJson(req)) {
      sendJson(res, 200, { hasPassword: auth.hasPassword, next: safeNextPath(url.searchParams.get('next')) })
      return
    }
    sendHtml(res, 200, passwordPage({
      hasPassword: auth.hasPassword,
      next: safeNextPath(url.searchParams.get('next')),
    }))
    return
  }

  if (path === '/edge-connect/password' && method === 'POST') {
    // Setting the first password is a loopback-only act: until one exists
    // there is nothing to authenticate against, so accepting it from the
    // network would let whoever reaches the port first claim Edge Connect.
    if (auth.hasPassword ? !isOperator(identity) : identity.credential !== 'loopback') {
      refuse(req, res, 'Set the password from the machine running the harness.')
      return
    }
    const body = await readBody(req)
    if (body === undefined) { refuse(req, res, 'Request too large.'); return }
    const fields = parseFields(req, body)
    const password = fields.password ?? ''
    const next = safeNextPath(fields.next ?? '/edge-connect/devices')
    const reject = (message: string): void => {
      if (wantsJson(req)) {
        sendJson(res, 400, { error: 'invalid-password', message })
        return
      }
      sendHtml(res, 400, passwordPage({ hasPassword: auth.hasPassword, error: message, next }))
    }
    if (password.length < 10) { reject('Use at least 10 characters.'); return }
    if (fields.confirm !== undefined && fields.confirm !== password) {
      reject('The two passwords do not match.')
      return
    }
    await auth.setPassword(password)
    if (wantsJson(req)) { sendJson(res, 200, { ok: true }); return }
    sendRedirect(res, next)
    return
  }

  if (path === '/edge-connect/login' && method === 'POST') {
    const body = await readBody(req)
    if (body === undefined) { refuse(req, res, 'Request too large.'); return }
    const fields = parseFields(req, body)
    const next = safeNextPath(fields.next ?? '/')
    const outcome = await auth.signIn(fields.password ?? '', context.address, now)
    if (outcome === 'no-password') {
      refuse(req, res, 'No password is set yet.')
      return
    }
    if (outcome === 'locked-out') {
      // `Retry-After` because the client contract says a 429 carries one, and a client that
      // believed it would otherwise busy-retry against a lockout: the rate limiter sets the header
      // but this path never did, and the two are indistinguishable from the outside.
      sendHtml(res, 429, loginPage({ error: 'Too many attempts. Try again later.', next }), {
        'retry-after': String(Math.ceil(config.lockoutMs / 1000)),
      })
      return
    }
    if (outcome === 'bad-password') {
      sendHtml(res, 403, loginPage({ error: 'That password did not match.', next }))
      return
    }
    const cookie = sessionCookie({
      name: SESSION_COOKIE,
      value: outcome.cookie,
      maxAgeSeconds: Math.floor(config.sessionTtlMs / 1000),
      secure: context.secure,
    })
    if (wantsJson(req)) {
      sendJson(res, 200, { expiresAt: outcome.expiresAt }, { 'set-cookie': cookie })
      return
    }
    sendRedirect(res, next, { 'set-cookie': cookie })
    return
  }

  if (path === '/edge-connect/logout' && method === 'POST') {
    const cookie = sessionCookie({ name: SESSION_COOKIE, value: '', maxAgeSeconds: 0, secure: context.secure })
    sendRedirect(res, '/edge-connect/login', { 'set-cookie': cookie })
    return
  }

  if (path === '/edge-connect/pair/new' && method === 'POST') {
    if (!isOperator(identity)) {
      refuse(req, res, 'Pairing codes are issued from the machine running the harness.')
      return
    }
    auth.pairing.issue(config.pairingCodeLength, config.pairingWindowMs, now)
    if (wantsJson(req)) {
      sendJson(res, 200, { ok: true })
      return
    }
    sendRedirect(res, '/edge-connect/pair')
    return
  }

  if (path === '/edge-connect/pair' && method === 'GET') {
    // An operator sees the invitation to hand out; a device sees the form to
    // claim one. The same path serves both so a QR and a typed URL agree.
    if (isOperator(identity)) {
      const code = auth.pairing.peek(now) ?? auth.pairing.issue(config.pairingCodeLength, config.pairingWindowMs, now)
      // The page was most likely opened on this machine, whose own origin is
      // loopback. A QR naming that address scans fine and then cannot connect,
      // so the operator picks (or the heuristic guesses) a network origin.
      // Read the addresses now: the previous snapshot went stale the moment
      // the machine joined a network Edge Connect had not seen at startup.
      const options = pairingOriginOptions(context.origin, context.pairingAddresses())
      const requested = url.searchParams.get('origin')
      const selected = requested !== null && options.some(option => option.origin === requested)
        ? requested
        : options[0]?.origin ?? context.origin
      const qrSvg = await renderQr(context, code, selected, options)
      if (wantsJson(req)) {
        sendJson(res, 200, {
          qrSvg,
          code: code.code,
          expiresAt: code.expiresAt,
          url: selected,
          origins: options,
          loopbackOnly: isLoopbackOrigin(selected),
          ...context.plainOrigin === undefined ? {} : { plainUrl: context.plainOrigin },
          ...context.fingerprint === undefined ? {} : { fingerprint: context.fingerprint },
        })
        return
      }
      sendHtml(res, 200, pairPage({
        qrSvg,
        code: code.code,
        expiresInSeconds: Math.max(0, Math.round((code.expiresAt - now) / 1000)),
        url: selected,
        origins: options.length > 1 ? options : undefined,
        loopbackOnly: isLoopbackOrigin(selected),
        plainUrl: context.plainOrigin,
        fingerprint: context.fingerprint,
      }))
      return
    }
    const supplied = url.searchParams.get('code')
    sendHtml(res, 200, claimPage({ code: supplied ?? undefined }))
    return
  }

  if (path === '/edge-connect/pair' && method === 'POST') {
    const body = await readBody(req)
    if (body === undefined) { refuse(req, res, 'Request too large.'); return }
    const fields = parseFields(req, body)
    const paired = await auth.pair({
      code: fields.code ?? '',
      name: fields.name ?? fields.deviceName ?? 'device',
      address: context.address,
    }, now)
    if (paired === 'locked-out') {
      // 429 rather than the pairing-failed 403: nothing is wrong with the code, and a client told
      // otherwise reloads the pairing page and spends another attempt learning the same thing.
      const until = auth.lockedUntil(context.address, now) ?? now + config.lockoutMs
      const retryAfter = String(Math.max(1, Math.ceil((until - now) / 1000)))
      if (wantsJson(req)) {
        sendJson(res, 429, { error: 'rate-limited', message: 'Too many attempts. Try again later.' }, {
          'retry-after': retryAfter,
        })
        return
      }
      sendHtml(res, 429, claimPage({ error: 'Too many attempts from this device. Try again later.' }), {
        'retry-after': retryAfter,
      })
      return
    }
    if (paired === undefined) {
      if (wantsJson(req)) {
        sendJson(res, 403, { error: 'pairing-failed', message: 'That code is not valid.' })
        return
      }
      sendHtml(res, 403, claimPage({ error: 'That code is not valid, has expired, or was already used.' }))
      return
    }
    const granted = context.config.compat.addressGrants
      && auth.identify({ headers: {}, address: context.address, local: false }, now).credential === 'address-grant'
    if (wantsJson(req)) {
      sendJson(res, 200, {
        deviceId: paired.device.id,
        token: paired.token,
        expiresAt: paired.device.expiresAt,
        ...context.fingerprint !== undefined && !context.config.withholdFingerprint
          ? { fingerprint: context.fingerprint }
          : {},
      })
      return
    }
    const cookie = sessionCookie({
      name: SESSION_COOKIE,
      value: '',
      maxAgeSeconds: 0,
      secure: context.secure,
    })
    sendHtml(res, 200, pairedPage({
      deviceName: paired.device.name,
      token: paired.token,
      granted,
      plainUrl: context.plainOrigin,
    }), { 'set-cookie': cookie })
    return
  }

  if (path === '/edge-connect/devices' && method === 'GET') {
    if (!isOperator(identity)) { refuse(req, res, 'Sign in to manage devices.'); return }
    if (wantsJson(req)) {
      sendJson(res, 200, {
        devices: auth.devices.map(device => ({
          id: device.id,
          name: device.name,
          createdAt: device.createdAt,
          expiresAt: device.expiresAt,
          ...device.lastSeenAt === undefined ? {} : { lastSeenAt: device.lastSeenAt },
          ...device.lastAddress === undefined ? {} : { lastAddress: device.lastAddress },
          ...device.revokedAt === undefined ? {} : { revokedAt: device.revokedAt },
        })),
        now,
        tlsMode: config.tls,
        hasPassword: auth.hasPassword,
        ...context.fingerprint === undefined ? {} : { fingerprint: context.fingerprint },
        url: context.origin,
        ...context.plainOrigin === undefined ? {} : { plainUrl: context.plainOrigin },
      })
      return
    }
    sendHtml(res, 200, devicesPage({
      devices: auth.devices,
      now,
      tlsMode: config.tls,
      hasPassword: auth.hasPassword,
      fingerprint: context.fingerprint,
      url: context.origin,
      plainUrl: context.plainOrigin,
    }))
    return
  }

  if (path === '/edge-connect/devices/revoke' && method === 'POST') {
    if (!isOperator(identity)) { refuse(req, res, 'Sign in to manage devices.'); return }
    const body = await readBody(req)
    if (body === undefined) { refuse(req, res, 'Request too large.'); return }
    const fields = parseFields(req, body)
    await auth.revoke(fields.deviceId ?? '', now)
    if (wantsJson(req)) {
      sendJson(res, 200, { ok: true })
      return
    }
    sendRedirect(res, '/edge-connect/devices')
    return
  }

  if (path === '/edge-connect/signout-everywhere' && method === 'POST') {
    if (!isOperator(identity)) { refuse(req, res, 'Sign in to manage devices.'); return }
    await auth.signOutEverywhere()
    const cookie = sessionCookie({ name: SESSION_COOKIE, value: '', maxAgeSeconds: 0, secure: context.secure })
    if (wantsJson(req)) {
      sendJson(res, 200, { ok: true }, { 'set-cookie': cookie })
      return
    }
    sendRedirect(res, '/edge-connect/login', { 'set-cookie': cookie })
    return
  }

  // ---- a paired device's WebView session

  if (path === '/edge-connect/session/open' && method === 'POST') {
    // The bearer token itself, and nothing weaker or merely equivalent: an
    // operator has no device to hand a session to, and a device session must
    // not mint its successor, or a cookie lifted from a WebView would renew
    // itself for as long as the device stays paired.
    if (identity.credential !== 'device' || identity.deviceId === undefined) {
      sendJson(res, 403, { error: 'forbidden', message: 'present this device\'s bearer token to open a session' })
      return
    }
    const body = await readBody(req)
    if (body === undefined) {
      sendJson(res, 413, { error: 'too-large', message: 'Request too large.' })
      return
    }
    const opened = auth.openDeviceSession(identity.deviceId, landingPath(parseFields(req, body).next), now)
    if (opened === undefined) {
      sendJson(res, 403, { error: 'forbidden', message: 'this device is no longer paired' })
      return
    }
    const enterPath = `${legacy ? LEGACY_PREFIX : EDGE_PREFIX}/session/enter?code=${encodeURIComponent(opened.code)}`
    sendJson(res, 200, {
      code: opened.code,
      path: enterPath,
      url: `${context.origin}${enterPath}`,
      expiresAt: opened.expiresAt,
    })
    return
  }

  if (path === '/edge-connect/session/enter' && method === 'GET') {
    const entered = auth.enterDeviceSession(url.searchParams.get('code') ?? '', now)
    if (entered === undefined) {
      // 403 like every other unauthorized answer. The code is single-use, so
      // a reload after the cookie was set lands here too; the app asks for a
      // fresh code rather than retrying this one.
      const message = 'That handoff code was already used, has expired, or its device is no longer paired. Open it again from the app.'
      if (wantsJson(req)) {
        sendJson(res, 403, { error: 'handoff-failed', message }, { 'referrer-policy': 'no-referrer' })
        return
      }
      sendHtml(res, 403, messagePage({ title: 'Handoff not accepted', message, kind: 'error' }), {
        'referrer-policy': 'no-referrer',
      })
      return
    }
    const cookie = sessionCookie({
      name: DEVICE_COOKIE,
      value: entered.cookie,
      maxAgeSeconds: Math.max(1, Math.floor((entered.expiresAt - now) / 1000)),
      secure: context.secure,
    })
    const setCookie = legacy
      ? [
        cookie,
        sessionCookie({
          name: LEGACY_DEVICE_COOKIE,
          value: entered.cookie,
          maxAgeSeconds: Math.max(1, Math.floor((entered.expiresAt - now) / 1000)),
          secure: context.secure,
        }),
      ]
      : cookie
    // A redirect, not the interstitial the computer handoff uses: the app
    // starts this navigation itself, so the chain is same-site and the Strict
    // cookie rides the very next request, and a transparent WebView would
    // otherwise flash Edge Connect page over the chat. No-referrer keeps the spent
    // code out of the next request's headers.
    sendRedirect(res, entered.next, { 'set-cookie': setCookie, 'referrer-policy': 'no-referrer' })
    return
  }

  // ---- linked computers

  if (path === '/edge-connect/computers' && method === 'GET') {
    if (!isOperator(identity)) { refuse(req, res, 'Sign in to manage computers.'); return }
    if (wantsJson(req)) {
      const peers = await listPeers(computersContextOf(context))
      const origins = pairingOriginOptions(context.origin, context.pairingAddresses())
        .filter(entry => !isLoopbackOrigin(entry.origin))
      sendJson(res, 200, {
        name: peerName(),
        now: context.now,
        origins,
        ...context.fingerprint === undefined ? {} : { fingerprint: context.fingerprint },
        tlsMode: config.tls,
        hasPassword: auth.hasPassword,
        deviceCount: auth.devices.length,
        peers: peers.map(({ peer, online }) => ({
          id: peer.id,
          linkId: peer.linkId,
          name: peer.name,
          url: peer.url,
          createdAt: peer.createdAt,
          ...peer.lastSeenAt === undefined ? {} : { lastSeenAt: peer.lastSeenAt },
          ...peer.lastAddress === undefined ? {} : { lastAddress: peer.lastAddress },
          online,
        })),
        enabled: config.peersEnabled,
        navigable: context.secure,
      })
      return
    }
    sendHtml(res, 200, await renderComputers(context, {
      linked: url.searchParams.get('linked') === '1',
      unlinked: url.searchParams.get('unlinked') === '1',
    }))
    return
  }

  if (path === '/edge-connect/computers/connect' && method === 'POST') {
    if (!isOperator(identity)) { refuse(req, res, 'Sign in to link another computer.'); return }
    const body = await readBody(req)
    if (body === undefined) { refuse(req, res, 'Request too large.'); return }
    const fields = parseFields(req, body)
    const result = await connectToPeer(computersContextOf(context), {
      url: fields.url ?? '',
      code: fields.code ?? '',
      selfUrl: fields.selfUrl ?? '',
      pin: fields.pin,
    })
    if (!result.ok) {
      if (wantsJson(req)) {
        sendJson(res, 400, { ok: false, error: result.error })
        return
      }
      sendHtml(res, 400, await renderComputers(context, { error: result.error }))
      return
    }
    if (wantsJson(req)) {
      sendJson(res, 200, { ok: true })
      return
    }
    sendRedirect(res, '/edge-connect/computers?linked=1')
    return
  }

  if (path === '/edge-connect/computers/open' && method === 'POST') {
    if (!isOperator(identity)) { refuse(req, res, 'Sign in to open another computer.'); return }
    // The harness-origin copy of this page is the desktop app's window. A
    // redirect there onto another computer's self-signed certificate is a
    // failed main-frame navigation, which Electron reports as a crash and the
    // app restarts onto. The link still works from a browser on Edge Connect's
    // own address, which is what the page tells the person to use.
    if (!context.secure) {
      if (wantsJson(req)) {
        sendJson(res, 400, {
          ok: false,
          error: 'Open from a browser at this PC\'s Edge Connect address. The harness window cannot load another computer\'s self-signed certificate.',
        })
        return
      }
      sendHtml(res, 400, await renderComputers(context, {
      error: 'Open from a browser at this PC\'s Edge Connect address. The harness window cannot load another computer\'s self-signed certificate.',
      }))
      return
    }
    const body = await readBody(req)
    if (body === undefined) { refuse(req, res, 'Request too large.'); return }
    const fields = parseFields(req, body)
    const result = await requestOpen(computersContextOf(context), fields.peerId ?? '')
    if ('error' in result) {
      if (wantsJson(req)) {
        sendJson(res, 400, { ok: false, error: result.error })
        return
      }
      sendHtml(res, 400, await renderComputers(context, { error: result.error }))
      return
    }
    if (wantsJson(req)) {
      sendJson(res, 200, { ok: true, url: result.url })
      return
    }
    sendRedirect(res, result.url)
    return
  }

  if (path === '/edge-connect/computers/unlink' && method === 'POST') {
    if (!isOperator(identity)) { refuse(req, res, 'Sign in to unlink a computer.'); return }
    const body = await readBody(req)
    if (body === undefined) { refuse(req, res, 'Request too large.'); return }
    const fields = parseFields(req, body)
    const removed = await auth.removePeer(fields.peerId ?? '')
    if (!removed) {
      if (wantsJson(req)) {
        sendJson(res, 400, { ok: false, error: 'That computer is not linked.' })
        return
      }
      sendHtml(res, 400, await renderComputers(context, { error: 'That computer is not linked.' }))
      return
    }
    if (wantsJson(req)) {
      sendJson(res, 200, { ok: true })
      return
    }
    sendRedirect(res, '/edge-connect/computers?unlinked=1')
    return
  }

  if (path === '/edge-connect/link' && method === 'POST') {
    const body = await readBody(req)
    if (body === undefined) {
      sendJson(res, 413, { error: 'too-large', message: 'Request too large.' })
      return
    }
    const answer = await acceptLink(computersContextOf(context), parseFields(req, body))
    sendJson(res, answer.status, answer.body)
    return
  }

  if (path === '/edge-connect/peer/status' && method === 'GET') {
    if (!config.peersEnabled) { sendJson(res, 404, { error: 'not-found' }); return }
    const peer = auth.identifyPeer(req.headers)
    if (peer === undefined) {
      sendJson(res, 403, { error: 'forbidden', message: 'link token not accepted' })
      return
    }
    await auth.touchPeer(peer.id, context.address, now)
    sendJson(res, 200, { ok: true, service: 'dsh-edge-connect', name: peerName() })
    return
  }

  if (path === '/edge-connect/peer/open' && method === 'POST') {
    if (!config.peersEnabled) { sendJson(res, 404, { error: 'not-found' }); return }
    const peer = auth.identifyPeer(req.headers)
    if (peer === undefined) {
      sendJson(res, 403, { error: 'forbidden', message: 'link token not accepted' })
      return
    }
    await auth.touchPeer(peer.id, context.address, now)
    const nonce = openNonces.issue(peer.id, now)
    sendJson(res, 200, { url: `${context.origin}/edge-connect/peer/enter?nonce=${encodeURIComponent(nonce)}` })
    return
  }

  if (path === '/edge-connect/peer/enter' && method === 'GET') {
    if (!config.peersEnabled) { sendJson(res, 404, { error: 'not-found' }); return }
    const nonce = url.searchParams.get('nonce') ?? ''
    const peerId = openNonces.consume(nonce, now)
    const peer = peerId === undefined ? undefined : auth.peers.find(entry => entry.id === peerId)
    if (peer === undefined) {
      // 403 like every other unauthorized answer. The nonce is single-use, so
      // a reload after the cookie was set lands here: the person is already
      // signed in and only needs the harness itself, which the button reaches.
      sendHtml(res, 403, messagePage({
        title: 'Link not accepted',
        message: 'That handoff link was already used, has expired, or the link was removed. Open the computer again from the other PC.',
        kind: 'error',
      }))
      return
    }
    const grant = auth.sessionGrant(now)
    const cookie = sessionCookie({
      name: SESSION_COOKIE,
      value: grant.cookie,
      maxAgeSeconds: Math.floor(config.sessionTtlMs / 1000),
      secure: context.secure,
    })
    void auth.touchPeer(peer.id, context.address, now)
    sendHtml(res, 200, handoffPage(peer.name), { 'set-cookie': cookie, 'referrer-policy': 'no-referrer' })
    return
  }

  if (wantsJson(req)) {
    sendJson(res, 404, { error: 'not-found' })
    return
  }
    sendHtml(res, 404, messagePage({ title: 'Not found', message: 'No such Edge Connect endpoint.', kind: 'error' }))
}
