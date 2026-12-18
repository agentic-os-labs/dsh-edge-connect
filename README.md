# dsh-edge-connect

Remote access for a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) web profile: HTTPS, password sign-in, QR/passcode device pairing, per-device revocation, and an optional plugin-managed Cloudflare tunnel.

This fork is maintained for current DeepSeek Harness releases. It is not an official DeepSeek project.

## Compatibility

- DeepSeek Harness 0.1.7-rc.2 through 0.3.x.
- Desktop profile and `dsh web`.
- Node.js `^22.19.0 || >=24` to build from source.

## Install

Current release: **0.6.1**

In the harness, open **Plugins -> Add plugin**, paste the release tarball URL, and choose **Install**:

```
https://github.com/tomsebastiantom/dsh-edge-connect/releases/download/v0.6.1/dsh-edge-connect-0.6.1.tgz
```

Enable the bundle, then restart the desktop app. The tarball already contains the built plugin.

From a terminal:

```sh
dsh plugin --profile desktop add https://github.com/tomsebastiantom/dsh-edge-connect/releases/download/v0.6.1/dsh-edge-connect-0.6.1.tgz
dsh plugin --profile web add https://github.com/tomsebastiantom/dsh-edge-connect/releases/download/v0.6.1/dsh-edge-connect-0.6.1.tgz
```

## Cloudflare tunnel

The plugin can start, restart, and stop `cloudflared` as its own child process. Enable it in the relay config:

```yaml
- id: relay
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

Point the tunnel at the relay in `config.yml`:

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

The relay still listens on port 3443. `withholdFingerprint: true` hides the self-signed pin from pairing JSON because Cloudflare terminates TLS.

## Start using it

1. Keep the harness on loopback. Remove any patch that binds it to `0.0.0.0`.
2. Set the relay password at `https://127.0.0.1:3443/relay/password`.
3. Open `https://127.0.0.1:3443/relay/pair` and pair a device by QR code or 8-digit code.
4. Check `https://127.0.0.1:3443/relay/health` for `{"service":"dsh-relay","ok":true}`.

The relay treats loopback as the machine owner. Use a public hostname and password for any other device.

## Certificate recovery

The relay stores its generated identity in its state directory (`~/.dsh/relay` by default). From 0.6.1 it validates the certificate and key at startup and reissues the certificate on the existing key if the PEM files are damaged. Paired devices keep their pin because the fingerprint covers the key, not the whole certificate.

If `cloudflared` is running but the public URL returns 502, check that the relay is listening on port 3443.

## Configuration

- Settings: **Plugins -> dsh-edge-connect -> Configure**.
- One run: environment variables such as `DSH_RELAY_PORT=8443`.
- Permanent: the `relay` row in the profile's `cordis.patch.yml`.

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for every option and [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) for common failures.

## Security

Signing in to the relay gives the same power as a shell on the host, because the agent runs commands there. See [docs/SECURITY.md](docs/SECURITY.md).

Before exposing the relay to the internet:

- Forward the relay port, never the harness port.
- Use a real certificate.
- Set `compat.addressGrants: false`.
- Do not put another loopback proxy in front of the relay; it will be treated as the owner.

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

MIT. Based on the original dsh-relay project by sorsama.
