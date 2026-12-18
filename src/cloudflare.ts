/**
 * Find a Cloudflare tunnel connector and its configuration on this machine.
 *
 * Nothing here is specific to one workspace or one tunnel. A deployment can
 * point at exact paths; otherwise the common install locations and PATH are
 * searched. Detection only reports what exists — the tunnel is never started
 * unless `cloudflareTunnel.enabled` is true.
 * @module dsh-edge-connect/cloudflare
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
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
