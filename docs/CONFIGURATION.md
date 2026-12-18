# Configuration

Edge Connect works out of the box. Come here when you want a different port, your own certificate, or access from outside your home network.

## Three ways to change settings

| Way | Good for | Where |
|---|---|---|
| Settings page | Everyday changes | **Settings → Edge Connect**, on the machine running the harness |
| Environment variables | One run only | `DSH_EDGE_CONNECT_PORT=8443 dsh web` |
| Config file | Anything permanent | An `edge-connect` row in `~/.dsh/profiles/web/cordis.patch.yml` |

There are no `--edge-connect-*` command-line flags, and there can't be. The harness web app owns the command line and rejects any option it doesn't know, so `dsh web --edge-connect-anything` fails before any plugin loads.

## The settings page

Go to **Settings → Edge Connect**. The page has the listen address and port, the upstream timeout and rate limit, the public hostnames and trusted hosts, the Cloudflare tunnel controls (enable, executable, config path, tunnel name, and hostname), and switches for remote configuration access, local-network announcement, computer linking, the phone add-on placement exception, and withholding the certificate pin. Edits are staged until you press **Save**. Saving restarts Edge Connect's listeners in place, which drops any connections in flight, but the harness keeps running.

When no cloudflared is found, the page shows an **Install cloudflared** button. The Host checks for an existing executable first and only downloads the official GitHub release for the current OS and architecture when nothing resolves. If you already have cloudflared in a custom folder, put that path in the executable field instead. The **Cloudflare** tab explains the remaining tunnel, DNS, and `config.yml` steps and provides a copyable sample config, since installing the binary does not create a tunnel.

The page has tabs for Config, Cloudflare, Pair, Devices, Computers, and Password. Each is a native Settings view; the standalone `/edge-connect/pair`, `/edge-connect/devices`, `/edge-connect/computers`, and `/edge-connect/password` pages remain available for direct browser and phone use.

This page only appears on the machine running the harness. Edge Connect doesn't choose that: the harness only offers settings to a browser on loopback, and decides by looking at the page's own address. A phone never sees the Edge Connect settings page.

Everything you need from a phone lives on Edge Connect's own pages instead. They work from any device, even before you've signed in:

| Page | What it's for |
|---|---|
| `/edge-connect/devices` | Paired devices with revoke buttons, Edge Connect status, the certificate pin, and "sign out everywhere" |
| `/edge-connect/pair` | The QR code and passcode for adding a device |
| `/edge-connect/computers` | Link another PC, open a linked computer's harness, and unlink |
| `/edge-connect/password` | Setting or changing the password |
| `/edge-connect/health` | A health check that needs no sign-in |

The settings page also links to pairing, paired devices, computers, and the password page. Those pages live on Edge Connect's own listener, so they work from any device and before sign-in.

## Environment variables

Edge Connect's built-in config reads these, so they work without editing any file:

| Variable | What it does |
|---|---|
| `DSH_EDGE_CONNECT_PORT` | Port for the main listener (default `3443`) |
| `DSH_EDGE_CONNECT_BIND` | Address to listen on (default `0.0.0.0`) |
| `DSH_EDGE_CONNECT_TLS` | `self-signed`, `files`, or `off` |
| `DSH_EDGE_CONNECT_PLAIN_PORT` | Port for the plain HTTP listener; `0` turns it off |
| `DSH_EDGE_CONNECT_DISABLE=1` | Skip Edge Connect for this run |

```sh
DSH_EDGE_CONNECT_PORT=8443 dsh web
```

## The config file

For permanent changes, add a `edge-connect` row to `~/.dsh/profiles/web/cordis.patch.yml`. Your file is applied after the plugin's own, so your values win.

```yaml
- id: edge-connect
  name: 'dsh-edge-connect'
  config:
    bind: '0.0.0.0'
    port: 3443
    stateDir: !!js dshHomePath('edge-connect')
    tls: 'files'
    tlsCertPath: '/path/to/fullchain.pem'
    tlsKeyPath: '/path/to/privkey.pem'
    publicHostnames: ['edge-connect.example.com']
    privilegedMethods: 'allow-authenticated'
    uiSyncSettings: true
    compat:
      addressGrants: true
      addressGrantTtlMs: 86400000
      plainPort: 3444
```

Your row replaces the plugin's whole `config` block. It doesn't merge with it. Two things follow from that:

- Restate every key you care about, including `stateDir`. It has no default, and Edge Connect won't load without it.
- The environment variables above stop working for any key you write as a plain value, since they come from the plugin's own row. If you still want one, copy its expression from the shipped [`cordis.patch.yml`](../cordis.patch.yml), for example `port: !!js Number(process.env.DSH_EDGE_CONNECT_PORT ?? 3443)`.

Changes to this file apply without a restart. Installing or removing the plugin needs one.

## All options

| Option | Default | What it controls |
|---|---|---|
| `bind` | `0.0.0.0` | Address the main listener uses. |
| `port` | `3443` | Port the main listener uses. |
| `stateDir` | none (the plugin sets `~/.dsh/edge-connect`) | Where Edge Connect keeps its state, certificate, and key. |
| `tls` | `self-signed` | `files` for a certificate browsers trust, `self-signed` for apps that pin the key, `off` for plain HTTP. |
| `tlsCertPath` / `tlsKeyPath` | empty | Certificate and key files. Required when `tls` is `files`. |
| `publicHostnames` | `[]` | Extra names people use to reach Edge Connect. They're added to the certificate and accepted as `Host` values. |
| `trustedHosts` | `[]` | More addresses Edge Connect will answer to, as `host` or `host:port`. |
| `auth` | `both` | Which sign-in methods are accepted: `password`, `device-token`, or `both`. |
| `sessionTtlMs` | 12 hours | How long a browser stays signed in. |
| `deviceTokenTtlMs` | 30 days | How long a paired device's token lasts. |
| `pairingWindowMs` | 5 minutes | How long a pairing code can be used. |
| `pairingCodeLength` | `8` | Digits in a pairing code, from 6 to 12. |
| `maxFailedAttempts` / `lockoutMs` | 5 / 15 minutes | Wrong guesses allowed from one address, and how long it's locked out after that. |
| `rateLimitPerMinute` | `600` | Requests allowed per minute from one address. |
| `privilegedMethods` | `allow-authenticated` | Whether a signed-in remote device can reach harness settings, credentials, model discovery, and the host's folder pickers. Set `loopback-only` to keep those on the harness machine; the one exception is the `ui-sync` plugin-targets namespace, which signed-in devices can still read and write ([why](SECURITY.md#the-one-exception-ui-sync)) unless you turn `uiSyncSettings` off. Devices let in by address never reach them. On harness 0.1.2 and later this setting is the only thing guarding them, because the harness no longer restricts them itself. |
| `uiSyncSettings` | `true` | Under `privilegedMethods: loopback-only`, whether signed-in devices can still read and write the `ui-sync` namespace, which says where each web plugin item shows (phone, desktop, both, or off). Set `false` to keep every settings call on the harness machine, as before 0.5.0. The phone app then can't change where add-ons show. It has no effect under `allow-authenticated`. |
| `extraProxyPaths` | `[]` | More path prefixes (each starting with `/`) that a write request may go to. |
| `peersEnabled` | `true` | Allow linking Edge Connect with another PC: share this one, or connect to another and open its harness here. Both computers need this on. |
| `peerTimeoutMs` | 2 seconds | How long one call to a linked computer may take before the Computers page shows it as not answering. |
| `proxyTimeoutMs` | 2 minutes | How long to wait for the harness to answer a request. |
| `compat.addressGrants` | `true` | The bridge for DSH Mobile 0.5.0 to 0.7.0, which lets a device in by its network address. |
| `compat.addressGrantTtlMs` | 1 day | How long an address stays trusted. |
| `compat.plainPort` | `0` (off) | A plain HTTP listener for apps that can't use HTTPS. It accepts device tokens too, so it keeps working after you turn address grants off. |
| `withholdFingerprint` | `false` | Omit the self-signed pin from pairing JSON when a TLS-terminating proxy such as Cloudflare is in front. |
| `cloudflareTunnel.enabled` | `false` | Start and supervise `cloudflared` from Edge Connect. |
| `cloudflareTunnel.executable` | auto-detect | Path to `cloudflared.exe`. |
| `cloudflareTunnel.configPath` | auto-detect | Path to the Cloudflare tunnel `config.yml`. |
| `cloudflareTunnel.tunnel` | from config | Tunnel name or UUID. |
| `cloudflareTunnel.hostname` | from config | Public hostname shown on the settings page. |
| `mdns` | `true` | Advertise Edge Connect on your network as `_dsh._tcp`. |
| `mdnsName` | from your hostname | The name used in the mDNS advertisement. |

## Certificates

With the default `self-signed` setting, every browser shows a certificate warning. To get rid of it, give Edge Connect a certificate your browser already trusts:

- On a home network, [mkcert](https://github.com/FiloSottile/mkcert) installs a local certificate authority and issues a certificate for your machine's IP address.
- On a public hostname, any ACME or Let's Encrypt certificate for that name works.

Then set `tls: 'files'` and point `tlsCertPath` and `tlsKeyPath` at the files.

Self-signed mode is meant for apps that pin the key. Edge Connect publishes a SHA-256 fingerprint of its public key on the pairing page, on the devices page, and inside the QR code. An app that checks that fingerprint gets real transport security without any certificate authority. Browsers can't do that, which is why they warn. Because the fingerprint covers the key and not the whole certificate, renewing the certificate with the same key keeps paired devices working.

Edge Connect writes its generated key with file mode `0600`. On Windows that setting does nothing, and the file takes the permissions of your harness home folder. If other people can read that folder, lock the file down with `icacls`, or use `tls: files` and manage the certificate yourself.

## Reaching Edge Connect from the internet

Forward Edge Connect's port, never the harness's. Then:

- Add the public name you'll use to `publicHostnames`. Otherwise Edge Connect refuses requests addressed to it.
- Use a real certificate. Self-signed with pinning is fine on a home network, but not on the open internet.
- Turn off `compat.addressGrants`. Behind carrier-grade NAT, your public address is shared with strangers, and Edge Connect won't trust a public address anyway.
- Set `privilegedMethods: loopback-only`. On harness 0.1.2 and later this is the only thing keeping settings and credentials away from remote devices, since the harness serves its whole API to anyone signed in. Signed-in devices can still choose where add-ons show (the `ui-sync` namespace); add `uiSyncSettings: false` if you want no settings call at all from the internet.

### Reverse proxies

Don't point Tailscale Funnel, Tailscale Serve, nginx, or Caddy at `http://127.0.0.1:3443`. Those proxies connect from loopback, and Edge Connect treats loopback as you, so it won't ask for a password or a device token.

Instead, point the proxy at an address Edge Connect listens on that isn't loopback, such as your Tailscale IP or a VPC address. Keep `bind: 0.0.0.0`, and block port 3443 on your public network interface so that address doesn't become a second way in.

Edge Connect does try to catch this mistake. When a loopback request carries a forwarding header (`Forwarded`, `X-Forwarded-*`, `X-Real-IP`, or `Via`), Edge Connect treats it as network traffic, so it has to sign in and counts against the rate limit. Funnel, Serve, and Caddy always add `X-Forwarded-For`, so they get caught even in the setup above. But a proxy configured to strip those headers looks exactly like your own browser, so don't rely on this check. Use a non-loopback target.

To test your setup, request `/` through the public URL without signing in. You should get a **403**. If you get the harness page with a **200**, the proxy is connecting from loopback and hiding its forwarding headers, so move its target off loopback.

### Tailscale Funnel

Funnel handles HTTPS at its edge, so run Edge Connect with `tls: off` behind it. The QR code at `http://127.0.0.1:3443/edge-connect/pair` contains that loopback address, so it won't work from outside. To pair from outside, type the public `https://` address on the device instead of scanning. See the [project issue tracker](https://github.com/agentic-os-labs/dsh-edge-connect/issues) for more.
