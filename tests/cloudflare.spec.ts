/**
 * Cloudflare tunnel detection: explicit paths, config parsing, and generic
 * PATH discovery for another person's machine.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installCloudflared, resolveCloudflareTunnel } from '../src/cloudflare.ts'

let dir: string
let executable: string
let configPath: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dsh-edge-connect-cloudflare-'))
  executable = join(dir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
  configPath = join(dir, 'config.yml')
  await writeFile(executable, '')
  await writeFile(configPath, [
    'tunnel: 706ad29f-1b39-4717-afef-77702d16e0f6',
    'credentials-file: /tmp/credentials.json',
    'ingress:',
    '  - hostname: example.example',
    '    service: https://127.0.0.1:3443',
    '  - service: http_status:404',
    '',
  ].join('\n'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('Cloudflare tunnel detection', () => {
  it('uses explicit paths, reads tunnel and hostname from the config, and is ready only when enabled', () => {
    const config = { enabled: true, executable, configPath, tunnel: '', hostname: '' }
    const found = resolveCloudflareTunnel(config)
    expect(found).toMatchObject({
      enabled: true,
      executable,
      executableFound: true,
      configPath,
      configFound: true,
      tunnelName: '706ad29f-1b39-4717-afef-77702d16e0f6',
      hostname: 'example.example',
      ready: true,
    })
    expect(resolveCloudflareTunnel({ ...config, enabled: false }).ready).toBe(false)
    expect(resolveCloudflareTunnel({ ...config, tunnel: 'my-tunnel' }).tunnelName).toBe('my-tunnel')
    expect(resolveCloudflareTunnel({ ...config, hostname: 'chosen.example' }).hostname).toBe('chosen.example')
  })

  it('reports missing files without pretending the tunnel is ready', () => {
    const found = resolveCloudflareTunnel({
      enabled: true,
      executable: join(dir, 'missing.exe'),
      configPath: join(dir, 'missing.yml'),
      tunnel: 'dsh',
      hostname: '',
    })
    expect(found.executableFound).toBe(false)
    expect(found.configFound).toBe(false)
    expect(found.ready).toBe(false)
  })

  it('finds cloudflared on PATH when no explicit executable is configured', () => {
    const original = process.env.PATH
    process.env.PATH = dir
    try {
      const found = resolveCloudflareTunnel({ enabled: true, executable: '', configPath, tunnel: 'dsh', hostname: '' })
      expect(found.executableFound).toBe(true)
      expect(found.executable).toBe(executable)
      expect(found.ready).toBe(true)
    } finally {
      if (original === undefined) delete process.env.PATH
      else process.env.PATH = original
    }
  })

  it('does not install when cloudflared already resolves', async () => {
    const found = resolveCloudflareTunnel({ enabled: true, executable, configPath, tunnel: '', hostname: '' })
    const result = await installCloudflared(found)
    expect(result.alreadyInstalled).toBe(true)
    expect(result.path).toBe(executable)
  })
})
