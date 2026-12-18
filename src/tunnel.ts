/**
 * The plugin's supervised `cloudflared` child process.
 *
 * The tunnel lives and dies with Edge Connect plugin: no Windows service, no
 * startup shortcut. If cloudflared exits unexpectedly it is restarted with a
 * capped backoff; an explicit stop prevents any further restart.
 * @module dsh-edge-connect/tunnel
 */

import { spawn, type ChildProcess } from 'node:child_process'
import type { CloudflareTunnelResolution } from './cloudflare.ts'

/** Minimal logger surface the supervisor needs. */
interface TunnelLog {
  info: (message: string) => void
  warn: (message: string) => void
}

/** Start, watch, and stop one cloudflared connector. */
export class CloudflareTunnelSupervisor {
  #child: ChildProcess | undefined
  #restartTimer: NodeJS.Timeout | undefined
  #stopping = false
  #delayMs = 1_000

  /** @param tunnel - resolved executable, config, and tunnel name. */
  constructor(
    private readonly tunnel: CloudflareTunnelResolution,
    private readonly log: TunnelLog,
  ) {}

  /** Start the connector unless this instance was already stopped. */
  start(): void {
    if (!this.tunnel.ready || this.tunnel.executable === undefined
      || this.tunnel.configPath === undefined || this.tunnel.tunnelName === undefined) {
      this.log.warn('cloudflared tunnel is enabled but cloudflared, its config, or the tunnel name was not found')
      return
    }
    this.#spawn()
  }

  #spawn(): void {
    if (this.#stopping) return
    const executable = this.tunnel.executable as string
    const configPath = this.tunnel.configPath as string
    const tunnelName = this.tunnel.tunnelName as string
    this.log.info(`starting cloudflared tunnel "${tunnelName}" (${executable})`)
    let child: ChildProcess
    try {
      child = spawn(executable, ['tunnel', '--config', configPath, 'run', tunnelName], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      this.log.warn(`could not start cloudflared: ${String(error)}`)
      this.#scheduleRestart()
      return
    }
    this.#child = child
    const startedAt = Date.now()
    this.#pipe(child.stdout, 'info')
    this.#pipe(child.stderr, 'warn')
    let finished = false
    const finish = (reason: string): void => {
      if (finished) return
      finished = true
      if (this.#child === child) this.#child = undefined
      if (this.#stopping) return
      this.log.warn(`cloudflared tunnel exited (${reason})`)
      if (Date.now() - startedAt > 30_000) this.#delayMs = 1_000
      this.#scheduleRestart()
    }
    child.on('error', error => { finish(error.message) })
    child.on('exit', (code, signal) => {
      finish(signal !== null ? `signal ${signal}` : `code ${String(code)}`)
    })
  }

  #pipe(stream: NodeJS.ReadableStream | null, level: 'info' | 'warn'): void {
    if (stream === null) return
    let pending = ''
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => {
      pending += chunk
      let newline = pending.indexOf('\n')
      while (newline >= 0) {
        const line = pending.slice(0, newline).trim()
        pending = pending.slice(newline + 1)
        if (line !== '') this.log[level](`cloudflared: ${line}`)
        newline = pending.indexOf('\n')
      }
    })
  }

  #scheduleRestart(): void {
    if (this.#stopping || this.#restartTimer !== undefined) return
    const delay = this.#delayMs
    this.#delayMs = Math.min(this.#delayMs * 2, 30_000)
    this.log.warn(`restarting cloudflared tunnel in ${String(Math.round(delay / 1000))}s`)
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = undefined
      this.#spawn()
    }, delay)
    this.#restartTimer.unref?.()
  }

  /** Stop the connector and never restart it. */
  async stop(): Promise<void> {
    this.#stopping = true
    if (this.#restartTimer !== undefined) {
      clearTimeout(this.#restartTimer)
      this.#restartTimer = undefined
    }
    const child = this.#child
    if (child === undefined) return
    this.#child = undefined
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        resolve()
      }
      child.once('exit', finish)
      child.once('error', finish)
      try {
        child.kill()
      } catch {
        finish()
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
        finish()
      }, 5_000)
      timer.unref?.()
    })
  }
}
