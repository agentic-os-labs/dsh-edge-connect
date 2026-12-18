/**
 * Find a Cloudflare tunnel connector and its configuration on this machine.
 *
 * Nothing here is specific to one workspace or one tunnel. A deployment can
 * point at exact paths; otherwise the common install locations and PATH are
 * searched. Detection only reports what exists — the tunnel is never started
 * unless `cloudflareTunnel.enabled` is true.
 * @module dsh-edge-connect/cloudflare
 */

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { CloudflareTunnelConfig } from './config.ts'

/** What was found on disk and whether the plugin can start the tunnel. */
export interface CloudflareTunnelResolution {
  readonly enabled: boolean
  readonly executable: string | undefined
  readonly executableFound: boolean
  readonly configPath: string | undefined
  readonly configFound: boolean
  readonly tunnelName: string | undefined
  readonly hostname: string | undefined
  /** True only when enabled and executable, config, and tunnel name are usable. */
  readonly ready: boolean
}

/** What the Settings-page install button gets back from the Host. */
export interface CloudflareTunnelInstallResult {
  readonly alreadyInstalled: boolean
  readonly path: string
  readonly platform: NodeJS.Platform
  readonly arch: string
}

/** Environment variable values a Windows install may use for common folders. */
const env = (name: string): string | undefined => {
  const value = process.env[name]
  return value === undefined || value === '' ? undefined : value
}

/** Candidate executable paths, in the order a user expects them checked. */
function executableCandidates(configured: string): string[] {
  if (configured !== '') return [configured]
  const names = process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared']
  const pathDirectories = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const homes = [
    env('ProgramFiles') && join(env('ProgramFiles') as string, 'cloudflared'),
    env('ProgramFiles(x86)') && join(env('ProgramFiles(x86)') as string, 'cloudflared'),
    env('LOCALAPPDATA') && join(env('LOCALAPPDATA') as string, 'cloudflared'),
    join(homedir(), '.cloudflared'),
  ].filter((value): value is string => value !== undefined)
  const directories = [...pathDirectories, ...homes]
  return directories.flatMap(directory => names.map(name => join(directory, name)))
}

/** Candidate config files, in the order a user expects them checked. */
function configCandidates(configured: string): string[] {
  if (configured !== '') return [configured]
  const directories = [
    join(homedir(), '.cloudflared'),
    env('APPDATA') && join(env('APPDATA') as string, 'cloudflared'),
  ].filter((value): value is string => value !== undefined)
  return directories.flatMap(directory => [
    join(directory, 'config.yml'),
    join(directory, 'config.yaml'),
  ])
}

/** Return the first existing path, or undefined. */
function firstExisting(candidates: readonly string[]): string | undefined {
  return candidates.find(candidate => existsSync(candidate))
}

/** Read `tunnel:` and the first ingress `hostname:` without a YAML dependency. */
function readTunnelConfig(path: string): { tunnel?: string, hostname?: string } {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return {}
  }
  const tunnel = /^\s*tunnel:\s*(['"]?)([^'"#\s]+)\1\s*(?:#.*)?$/m.exec(text)?.[2]
  const hostname = /^\s*(?:-\s*)?hostname:\s*(['"]?)([^'"#\s]+)\1\s*(?:#.*)?$/m.exec(text)?.[2]
  return {
    ...(tunnel !== undefined && tunnel !== '' ? { tunnel } : {}),
    ...(hostname !== undefined && hostname !== '' ? { hostname } : {}),
  }
}

/**
 * Resolve the configured or discovered Cloudflare tunnel.
 * @param config - Edge Connect's cloudflareTunnel configuration block.
 * @returns what was found; `ready` means it may be started.
 */
export function resolveCloudflareTunnel(config: CloudflareTunnelConfig): CloudflareTunnelResolution {
  const executable = firstExisting(executableCandidates(config.executable))
  const configPath = firstExisting(configCandidates(config.configPath))
  const parsed = configPath === undefined ? {} : readTunnelConfig(configPath)
  const tunnelName = config.tunnel !== '' ? config.tunnel : parsed.tunnel
  const hostname = config.hostname !== '' ? config.hostname : parsed.hostname
  const executableFound = executable !== undefined
  const configFound = configPath !== undefined
  const ready = config.enabled && executableFound && configFound && tunnelName !== undefined && tunnelName !== ''
  return {
    enabled: config.enabled,
    executable,
    executableFound,
    configPath,
    configFound,
    tunnelName,
    hostname,
    ready,
  }
}

/** Where the Settings-page installer places a cloudflared it had to download. */
function installTargetPath(): string {
  if (process.platform === 'win32') {
    const local = env('LOCALAPPDATA') ?? join(homedir(), 'AppData', 'Local')
    return join(local, 'cloudflared', 'cloudflared.exe')
  }
  return join(homedir(), '.cloudflared', 'cloudflared')
}

/** Pick the official asset name for this platform and architecture. */
function cloudflaredAsset(): { readonly name: string, readonly archive: 'binary' | 'tgz' } {
  if (process.platform === 'win32') {
    if (process.arch === 'x64') return { name: 'cloudflared-windows-amd64.exe', archive: 'binary' }
    if (process.arch === 'ia32') return { name: 'cloudflared-windows-386.exe', archive: 'binary' }
  }
  if (process.platform === 'darwin') {
    if (process.arch === 'x64') return { name: 'cloudflared-darwin-amd64.tgz', archive: 'tgz' }
    if (process.arch === 'arm64') return { name: 'cloudflared-darwin-arm64.tgz', archive: 'tgz' }
  }
  if (process.platform === 'linux') {
    if (process.arch === 'x64') return { name: 'cloudflared-linux-amd64', archive: 'binary' }
    if (process.arch === 'arm64') return { name: 'cloudflared-linux-arm64', archive: 'binary' }
    if (process.arch === 'ia32') return { name: 'cloudflared-linux-386', archive: 'binary' }
    if (process.arch === 'arm') return { name: 'cloudflared-linux-arm', archive: 'binary' }
  }
  throw new Error(`cloudflared has no prebuilt binary for ${process.platform}/${process.arch}`)
}

/**
 * Check for an installed cloudflared, and only download one when it is needed.
 *
 * The installer never runs when the configured executable already resolved, and
 * it does not replace a file already present at its own standard install path.
 * The download is the official GitHub release asset for the current OS and
 * architecture.
 * @param existing - the current resolution from {@link resolveCloudflareTunnel}.
 * @returns where cloudflared is, and whether this call installed it.
 */
export async function installCloudflared(
  existing: CloudflareTunnelResolution,
): Promise<CloudflareTunnelInstallResult> {
  if (existing.executableFound && existing.executable !== undefined) {
    return { alreadyInstalled: true, path: existing.executable, platform: process.platform, arch: process.arch }
  }
  const target = installTargetPath()
  try {
    const info = await stat(target)
    if (info.isFile() && info.size > 0) {
      return { alreadyInstalled: true, path: target, platform: process.platform, arch: process.arch }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  const asset = cloudflaredAsset()
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset.name}`
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`cloudflared download failed: HTTP ${String(response.status)}`)
  const download = Buffer.from(await response.arrayBuffer())
  if (download.length < 1024) throw new Error('cloudflared download was empty or incomplete')

  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const temporary = `${target}.download-${randomBytes(6).toString('hex')}${asset.archive === 'tgz' ? '.tgz' : ''}`
  try {
    await writeFile(temporary, download, { mode: 0o600 })
    if (asset.archive === 'tgz') {
      await new Promise<void>((resolve, reject) => {
        execFile('tar', ['-xzf', temporary, '-C', dirname(target), 'cloudflared'], error => {
          if (error !== null) reject(error)
          else resolve()
        })
      })
    } else {
      await rename(temporary, target)
    }
    await chmod(target, 0o755).catch(() => undefined)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
  return { alreadyInstalled: false, path: target, platform: process.platform, arch: process.arch }
}
