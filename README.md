# dsh-edge-connect

Remote access for a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) web profile: HTTPS, password sign-in, QR/passcode device pairing, per-device revocation, and an optional plugin-managed Cloudflare tunnel.

This project is maintained for current DeepSeek Harness releases. It is not an official DeepSeek project.

Project home: [agentic-os-labs/dsh-edge-connect](https://github.com/agentic-os-labs/dsh-edge-connect).

## Compatibility

- DeepSeek Harness 0.1.7-rc.2 through 0.4.x (`engines.dsh` is `>=0.1.7-rc.2 <0.5.0-0`). Verified live on 0.4.0-rc.1.
- Desktop profile and `dsh web`.
- Node.js `^22.19.0 || >=24` to build from source.

## Install

> **Status:** version **1.0.0** is published and is the current release.

In the harness, open **Plugins -> Add plugin**, enter `dsh-edge-connect`, and choose **Install**. Enable the bundle, then restart the desktop app. The npm package contains the built plugin.

From a terminal:

```sh
dsh plugin --profile desktop add dsh-edge-connect
dsh plugin --profile web add dsh-edge-connect
```

## Cloudflare tunnel

The plugin can start, restart, and stop `cloudflared` as its own child process. Enable it in Edge Connect config:

```yaml
- id: edge-connect
  name: dsh-edge-connect
  config:
    withholdFingerprint: true
    cloudflareTunnel:
      enabled: true
      executable: ''        # empty: auto-detect
      configPath: ''        # empty: ~/.cloudflared/config.yml
      tunnel: my-dsh-tunnel
      hostname: ''          # empty: first hostname in config.yml
```

One-time Cloudflare setup:

```sh
winget install --id Cloudflare.cloudflared
cloudflared tunnel login
cloudflared tunnel create my-dsh-tunnel
cloudflared tunnel route dns my-dsh-tunnel dsh.example.com
```

Point the tunnel at Edge Connect in `config.yml`:

```yaml
tunnel: my-dsh-tunnel
credentials-file: C:\Users\<you>\.cloudflared\<tunnel-id>.json
ingress:
  - hostname: dsh.example.com
    service: https://127.0.0.1:3443
    originRequest:
      noTLSVerify: true
  - service: http_status:404
```

Edge Connect still listens on port 3443. `withholdFingerprint: true` hides the self-signed pin from pairing JSON because Cloudflare terminates TLS.

The same settings — Cloudflare tunnel enable, executable, config path, tunnel name, hostname, public hostnames, trusted hosts, and pin withholding — are editable from **Settings → Edge Connect**.

If cloudflared is missing, that page can install the official binary for Windows, macOS, or Linux after first checking whether one already resolves. The **Cloudflare** tab explains the remaining tunnel, DNS, and config steps and provides a copyable sample `config.yml`; installing cloudflared alone does not create a tunnel. Config, Pair, Devices, Computers, and Password are native tabs in the same Settings view; their standalone `/edge-connect/...` pages remain available.

## Start using it

1. Keep the harness on loopback. Remove any patch that binds it to `0.0.0.0`.
2. Set Edge Connect password at `https://127.0.0.1:3443/edge-connect/password`.
3. Open `https://127.0.0.1:3443/edge-connect/pair` and pair a device by QR code or 8-digit code.
4. Check `https://127.0.0.1:3443/edge-connect/health` for `{"service":"dsh-edge-connect","ok":true}`.

Edge Connect treats loopback as the machine owner. Use a public hostname and password for any other device.

## Certificate recovery

Edge Connect stores its generated identity in its state directory (`~/.dsh/edge-connect` by default). From 0.6.1 it validates the certificate and key at startup and reissues the certificate on the existing key if the PEM files are damaged. Paired devices keep their pin because the fingerprint covers the key, not the whole certificate.

If `cloudflared` is running but the public URL returns 502, check that Edge Connect is listening on port 3443.

## Configuration

- Settings: **Settings -> Edge Connect**.
- One run: environment variables such as `DSH_EDGE_CONNECT_PORT=8443`.
- Permanent: the `edge-connect` row in the profile's `cordis.patch.yml`.

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for every option and [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) for common failures.

## Security

Signing in to Edge Connect gives the same power as a shell on the host, because the agent runs commands there. See [docs/SECURITY.md](docs/SECURITY.md).

Before exposing Edge Connect to the internet:

- Forward Edge Connect port, never the harness port.
- Use a real certificate.
- Set `compat.addressGrants: false`.
- Do not put another loopback proxy in front of Edge Connect; it will be treated as the owner.

## Documentation

- [Getting started](docs/GETTING_STARTED.md)
- [Configuration](docs/CONFIGURATION.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Security](docs/SECURITY.md)
- [Client integration](docs/CLIENT_INTEGRATION.md)
- [Contributing](CONTRIBUTING.md)

## Development

```sh
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

## License

MIT. See [LICENSE](LICENSE).
