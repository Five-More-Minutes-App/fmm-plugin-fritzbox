# FRITZ!Box Internet Blocker for Five More Minutes

Cuts the internet for the devices you choose on your **FRITZ!Box** network (an iPad, a games console, a
phone) when [Five More Minutes](https://fivemoreminutes.app) locks the computer, and lets them back online
the moment you give more time.

| | |
|---|---|
| **What it does** | Blocks the devices you tick while the computer is locked (or, if you prefer, whenever no timer is running), and unblocks them again. |
| **What it needs from Five More Minutes** | One permission: `state:read`. It can *see* the computer's state and nothing else. It cannot start, extend or stop time. |
| **What it needs from the FRITZ!Box** | *Allow access for applications* switched on, and a FRITZ!Box user made for it with the right *FRITZ!Box settings*. |
| **Which FRITZ!Box** | The one that is your router, with FRITZ!OS 7.20 or later. Not a FRITZ!Box that only extends the Wi-Fi of another router. |
| **Where it runs** | On the Five More Minutes [Home Hub](https://github.com/Five-More-Minutes-App/fmm-hub) (the easy way), or anywhere with Docker on your home network. |

## How it works

```
Five More Minutes ──(state:read, local network only)──▶ this plugin ──(block / unblock)──▶ FRITZ!Box
   the computer's lock                                    decides                          your devices
```

1. The plugin asks Five More Minutes to say the moment anything changes (a long-poll: about two requests a minute while nothing happens, and an answer within a moment when a parent presses a button).
2. When the computer is locked, it tells the FRITZ!Box to block the internet for the devices you chose. When time is given, or the lock ends, it unblocks them.
3. A lock in Five More Minutes always carries its own end time. The plugin uses it, so **the devices come back online when the lock ends even if the plugin can no longer reach Five More Minutes**.

The block is the FRITZ!Box's own: the same "internet blocked" switch a device has in the FRITZ!Box's parental
controls. A blocked device stays on your Wi-Fi and can still reach things at home (a printer, a speaker); it just
cannot reach the internet.

### The promise: it never leaves anyone blocked

The worst thing a tool like this can do is leave a child's device offline after the lock has ended, or block the wrong
one. So:

- It **only touches the devices you chose**, and only ever blocks and unblocks their internet. There is no way for anything to make it change another setting on your FRITZ!Box.
- It **only unblocks what it blocked itself**. A device you had already blocked on the FRITZ!Box by hand stays blocked when the plugin lets go.
- The FRITZ!Box blocks by address. Before every change the plugin asks the FRITZ!Box which address the device has, and **checks that the address still belongs to that device**. If the FRITZ!Box has given it to another device, nothing is changed.
- When anything goes wrong it lets devices **back online**: Five More Minutes out of reach for too long, the FRITZ!Box restarting, the plugin being stopped or updated (a stop lets everyone back online first).
- If it was killed hard while devices were blocked, it remembers (on disk, before it blocks) and lets them go the next time it starts.
- Removing it never leaves a block that only it can lift: everything it does can be undone on the FRITZ!Box (see [Troubleshooting](#troubleshooting)).

## Setting it up

Two steps are the same however you run it: switching on access for apps, and a FRITZ!Box user for the plugin.
Both are done on the FRITZ!Box's own page, in a browser on your home network. The menu names below are those of
current FRITZ!OS; on older versions they can be worded a little differently.

### 1. Allow apps on the FRITZ!Box

1. Open **http://fritz.box** in a browser on your home network and sign in.
2. Go to **Home Network → Network → Network Settings**.
3. Switch on **Allow access for applications** (under *Home Network Sharing*) and press **Apply**.

This is AVM's documented way for apps on your home network to talk to the FRITZ!Box (it is called TR-064). It is
not access from the internet. Apps still need a user name and password for everything that matters.

### 2. Make a FRITZ!Box user for it

The plugin signs in to the FRITZ!Box to block devices. Give it **its own user**, not yours, so you can see what it
does and remove it with one click.

1. On the FRITZ!Box's page, go to **System → FRITZ!Box Users** and press **Add User**.
2. **User name**: `fmm-plugin`. **Password**: a long random one (a password manager can make one). You will type it once, in step 5.
3. Untick **Access from the internet allowed**.
4. Under *Rights*, tick **FRITZ!Box settings** and nothing else.
5. Press **Apply**. The FRITZ!Box may ask you to confirm the change by pressing a button on the box or on a FRITZ!Fon: that confirms it is you, and is needed once.

The FRITZ!Box only lets a user with *FRITZ!Box settings* block devices, so that right is needed. The plugin uses it
for one thing; [docs/security.md](docs/security.md) says exactly what it can and cannot do.

### On the Home Hub (the easy way)

You need the Five More Minutes Home Hub, **version 1.2.0 or later**, running on your home network.

3. **Add the plugin.** In the Five More Minutes portal, open **Plugins → Find plugins → FRITZ!Box Internet Blocker →
   Add**. Choose the computer whose lock should cut the internet, and choose **On the Home Hub**. Wait a minute for
   the Hub to start it.
4. **Let it reach your FRITZ!Box.** In the portal, press **Open settings** next to your Home Hub. The Hub's own page
   opens. Under *fritzbox*, in **Device on your network the plugin may reach**, type your FRITZ!Box's address with
   port 49443, usually:
   ```
   192.168.178.1:49443
   ```
   and press **Save**. (If your FRITZ!Box has another address, it is shown on its page under **Home Network → Network →
   Network Settings → IPv4 Settings**.) The plugin can reach that one port on that one device, and nothing else on
   your network. Wait a minute while it starts again.
5. **Connect the FRITZ!Box.** Press **Settings** next to *fritzbox*. Type the FRITZ!Box's address (`192.168.178.1`),
   the user name `fmm-plugin` and its password, and press **Connect**.
6. **Confirm the certificate.** The FRITZ!Box uses a certificate of its own, so the page shows its fingerprint and
   asks you to confirm it is your FRITZ!Box. Nothing, not even the password, has been sent to it yet. If you want to
   check: open `https://192.168.178.1:49443` in your browser, look at the certificate (the padlock or the warning
   page), and compare its SHA-256 fingerprint. Press **Yes, this is my FRITZ!Box**. From now on the plugin talks to
   that certificate and no other.
7. **Choose the devices.** Tick the devices to block, choose *when*, and press **Save**. Done.

The page is only on your home network, behind the Hub: the portal signs you in to it with a link that works once.
The FRITZ!Box password is kept on the Hub, in the plugin's own storage, and is never sent to Five More Minutes.

### Running it yourself

On a computer that is always on and on the same network as Five More Minutes (a NAS or a Raspberry Pi is ideal), with
Docker. Do steps 1 and 2 above first.

**3. Make a key.** In the Five More Minutes portal open **Plugins**, choose the computer, name the key `FRITZ!Box`,
tick only **See what is happening** (`state:read`), and copy the key.

**4. Get the plugin and fill in `.env`.**

```bash
git clone https://github.com/Five-More-Minutes-App/fmm-plugin-fritzbox
cd fmm-plugin-fritzbox
cp .env.example .env
```

```ini
FMM_URL=http://192.168.178.10:5072        # where Five More Minutes is reached from here
FMM_API_KEY=fmmk_...                       # the key from step 3
FRITZBOX_URL=https://192.168.178.1         # your FRITZ!Box (the plugin uses its port for apps, 49443)
FRITZBOX_USERNAME=fmm-plugin
FRITZBOX_PASSWORD=...
ADMIN_TOKEN=...                            # a password for the settings page
```

Make the admin token with `node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"`.
[docs/configuration.md](docs/configuration.md) lists every setting.

**5. Check it, then start it.**

```bash
docker compose run --rm fritzbox node src/main.js --check
```

```
OK    Five More Minutes: the key opens "Elliots laptop".
OK    The key can see the computer's state (state:read).
FAIL  FRITZ!Box: The FRITZ!Box's certificate was not accepted (DEPTH_ZERO_SELF_SIGNED_CERT). ...
      The FRITZ!Box's certificate has the fingerprint 3A:7F:...
      If you are sure that is your FRITZ!Box, pin it: FRITZBOX_TLS_FINGERPRINT=3A:7F:...
```

The first time, it will say the certificate is not trusted: see [Trusting the certificate](#trusting-the-certificate).
Once `--check` says *Everything needed is working*, start it:

```bash
docker compose up -d
```

### 6. Choose the devices

Open **http://the-computer-it-runs-on:8099** in a browser and sign in with the admin token.

- Tick the devices to block. Search by name or address if the list is long. A device shows under the name the FRITZ!Box gives it; you can rename devices on the FRITZ!Box's page under **Home Network → Network**.
- Choose **when**: *while the computer is locked* (the default) or *whenever no time is running*.
- Press **Save**.

To try it: lock the computer from the Five More Minutes portal and watch the device go offline; give time and watch it
come back. The page shows what happened and why.

## Trusting the certificate

Your FRITZ!Box presents a certificate it made itself, so by default the plugin will refuse to send anything to it.
That is the right behaviour: it means nobody on your network can pretend to be your FRITZ!Box. You have three ways to
tell it the FRITZ!Box is genuine, in order of preference:

1. **Pin it** (recommended). On the Home Hub, the settings page does this for you when you confirm the fingerprint. Run by hand, `--check` prints the fingerprint; if it is your FRITZ!Box, put it in `.env`:
   ```ini
   FRITZBOX_TLS_FINGERPRINT=3A:7F:...
   ```
   The plugin then accepts that certificate and no other. If the FRITZ!Box ever makes a new certificate (after a reset, or a new box), the plugin stops and says so, and you pin the new one.
2. **Give it your certificate authority**, if your FRITZ!Box uses a certificate you made: `FRITZBOX_CA_FILE=/data/ca.pem`.
3. **Switch checking off** with `FRITZBOX_INSECURE_TLS=true`. It works, and it is named "insecure" everywhere it appears. The password itself never crosses the network (the FRITZ!Box uses digest sign-in), but anything on your network could then pretend to be your FRITZ!Box. Use it only to get going.

## The settings page

It changes what is blocked on your network, so it is protected:

- On the Home Hub, only the Hub can open it, for a parent the portal has signed in to the Hub.
- Run by hand, nothing but the page itself is reachable without the **admin token**; sign-in attempts are rate limited. The token opens a session cookie that page scripts cannot read (`HttpOnly`) and other websites cannot send (`SameSite=Strict`), and every change also has to carry a header another website cannot add.
- It listens on `127.0.0.1` by default; the Docker setup makes it reachable on your home network (`HOST=0.0.0.0`). **Do not forward its port from the internet.**

More in [docs/security.md](docs/security.md).

## Troubleshooting

Start with the settings page (or `docker compose run --rm fritzbox node src/main.js --check`), then see
[docs/troubleshooting.md](docs/troubleshooting.md). The most common ones:

| You see | Do this |
|---|---|
| `The Home Hub did not let this plugin reach the FRITZ!Box` | On the Hub's page, set the device the plugin may reach to the FRITZ!Box's address **with** `:49443` ([step 4](#on-the-home-hub-the-easy-way)). |
| `does not answer like a FRITZ!Box` | The address is wrong, or *Allow access for applications* is off ([step 1](#1-allow-apps-on-the-fritzbox)). |
| `did not accept that user name and password` | Check the user name and password of the FRITZ!Box user. Several wrong tries make the FRITZ!Box wait before it accepts the next. |
| `has no right to change settings` | Give the FRITZ!Box user the right *FRITZ!Box settings* ([step 2](#2-make-a-fritzbox-user-for-it)). |
| `wants this change confirmed on the box itself` | The FRITZ!Box asks for confirmation of changes made by apps. Confirm it on the box, or see [docs/troubleshooting.md](docs/troubleshooting.md). |
| `is not your router` | Connect the plugin to the FRITZ!Box that connects you to the internet, not one used as a Wi-Fi extender. |
| `certificate was not accepted` | [Trust the certificate](#trusting-the-certificate). |
| A device is still blocked after you removed the plugin | On the FRITZ!Box's page: **Internet → Filters → Parental Controls**, find the device and allow its internet again. |

## Uninstall

On the Home Hub: remove the plugin in the portal under **Plugins**. Run by hand: `docker compose down` (it lets
everything it blocked back online first), then revoke its key in the portal.

Then delete the user `fmm-plugin` on the FRITZ!Box (**System → FRITZ!Box Users**). If you use no other app that
needs it, you can switch *Allow access for applications* off again.

## What has and has not been tested

- **Tested automatically** (`npm test`, 139 tests): the decision logic, the FRITZ!Box client against a stand-in that answers the way a FRITZ!Box does over TR-064 (the description file, digest sign-in with a nonce that goes stale, the device list, the lookups by MAC and address, the internet block, error codes for missing rights and an access-point FRITZ!Box), the check that an address still belongs to the device, certificate pinning against a real TLS server, the way through the Hub's proxy, the service end to end against stand-ins for both Five More Minutes and the FRITZ!Box (including fail-open and restart), and the settings page's sign-in, cross-site protection and validation.
- **Not tested against a real FRITZ!Box in CI.** The calls are AVM's documented TR-064 interface (*Hosts* and *X_AVM-DE_HostFilter*), but no automated test has a FRITZ!Box to talk to. If a FRITZ!OS update changes something, the settings page and `--check` will say what. Please open an issue with the message.

## Development

```bash
npm test          # everything above
npm run check     # type-check the JavaScript (no build step)
```

The design is in four small, separately tested pieces: `src/reconciler.js` decides (pure, no I/O), `src/fritzbox.js`
talks to the FRITZ!Box, `src/service.js` connects the two to Five More Minutes, and `src/web.js` is the settings page.
`src/fmm-client.js` is an unmodified copy of the client from
[fmm-plugin-template-node](https://github.com/Five-More-Minutes-App/fmm-plugin-template-node). It is built from the
[UniFi plugin](https://github.com/Five-More-Minutes-App/fmm-plugin-unifi), and shares its blocker and settings page.

FRITZ!Box and FRITZ!OS are trademarks of FRITZ! GmbH (formerly AVM). This plugin is not made or endorsed by them.

## Licence

MIT. See [LICENSE](LICENSE).
