# Security

This plugin holds the keys to two things: a **Five More Minutes key** that can only *read* one computer's
state, and a **FRITZ!Box user** with the right *FRITZ!Box settings*. It is written so that neither can be misused through it.

## What it can and cannot do

- **In Five More Minutes**: `state:read` on one computer. It cannot start, extend, stop or cancel time, cannot see other computers or the household, and the key only works from your local network. If the key leaked, it would reveal whether one computer is locked, to someone already on your network.
- **On the FRITZ!Box**: it can list devices and switch one device's internet off and on. The code (`src/fritzbox.js`) has five TR-064 actions and no others: the device list (`Hosts:X_AVM-DE_GetHostListPath`), a device by MAC (`Hosts:GetSpecificHostEntry`), a device by address (`Hosts:X_AVM-DE_GetSpecificHostEntryByIP`), a device's internet access (`X_AVM-DE_HostFilter:GetWANAccessByIP`, read only) and the block itself (`X_AVM-DE_HostFilter:DisallowWANAccessByIP`). No method takes an action name, a service or an address from a caller; a device is chosen by a MAC address checked to be a real device address (not empty, not broadcast, not a group address), and every value sent is XML-escaped. The FRITZ!Box user itself can do more (the right *FRITZ!Box settings* is the smallest one the FRITZ!Box offers that allows blocking), which is why it should be a separate user you can delete, with no access from the internet.
- **Blocking the right device**: the FRITZ!Box blocks by IPv4 address. Before each change the plugin looks up the device's address by its MAC, then asks the FRITZ!Box which device has that address, and changes nothing unless it is the same device.

## Secrets

- Read once at start-up, from the environment or a file (`*_FILE`). Held in a wrapper that prints as `[hidden]` in logs, errors, JSON and `console.log`; the only way to the value is an explicit call. Logging additionally scrubs any secret it was given.
- Never written to disk by the plugin, never returned by the settings page or its API.
- The Five More Minutes key is validated for shape before use, the client refuses redirects (it would send the key wherever the redirect pointed), and it never appears in an error message.
- Docker: runs as the unprivileged `node` user, read-only root file system, all Linux capabilities dropped, `no-new-privileges`.

## The FRITZ!Box connection

The plugin talks to the FRITZ!Box over HTTPS only (plain `http://` is refused unless it is on the same computer), and
**the certificate is checked before anything is written to the connection**. With a pinned fingerprint, a connection to
a different certificate is dropped before a request is sent; there is a test that proves nothing arrives. The sign-in is
HTTP digest authentication, as TR-064 requires: the password itself never crosses the network. The device list is fetched
from a path the FRITZ!Box gives, which carries a short-lived session id; the path is checked to be a list on the
FRITZ!Box itself, and it is never logged. Its XML is read with fixed patterns, never with an XML parser that could fetch
anything. See [Trusting the certificate](../README.md#trusting-the-certificate).

On the Home Hub, the plugin's only way out is the Hub's proxy, which lets it reach Five More Minutes and the one device
and port set on the Hub's page, and nothing else.

## The settings page

| Threat | Defence |
|---|---|
| Someone on the network opens it | Everything except the page's own files needs the admin token. Compared in constant time. |
| Guessing the token | 5 wrong tries per address and 40 in all per 15 minutes, then it refuses even the right one for a while. Tokens under 16 characters are refused at start-up. |
| Stealing the session | The cookie is `HttpOnly` and `SameSite=Strict`; only its hash is kept in memory; sessions end after 8 hours and on sign-out; at most 20 at once. |
| Another website making your browser change settings (CSRF) | Every change needs a custom header a page on another origin cannot send without a permission this server never grants; `Origin` and `Sec-Fetch-Site` are checked; no CORS headers are ever sent. |
| Script injection through a device name (`<script>`, which anyone can give a device) | Names are put on the page with `textContent` only, never as HTML. A test fails the build if the page's script uses `innerHTML` or similar. The content security policy allows only the page's own scripts and styles (no inline, no `eval`) and no framing. |
| Reading other files | Five files are served, from a fixed list read at start-up. There is no path handling to get wrong. |
| Oversized or malformed requests | Bodies over 16 KB are refused; only JSON objects are accepted; header and request timeouts are set. |
| Error messages leaking things | The page says what a service said in general terms. Unexpected errors return a fixed message and log only their type. |

**What it does not do**: it does not use TLS itself. It is a page for your home network; do not expose
it to the internet. To use it from elsewhere, use a VPN or an HTTPS reverse proxy and set
`COOKIE_SECURE=true`.

## Files on disk

`state.json` (choices and what is blocked) is written atomically, readable only by its owner, and read
back as untrusted input: only real device addresses, known modes and sane sizes survive, so a
hand-edited file cannot make the plugin do more than the settings page could.

## Reporting a problem

Please report a vulnerability privately, by email to the address on the maintainers' GitHub profile
or through GitHub's private vulnerability reporting on this repository, rather than in a public issue.
