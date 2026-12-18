# Troubleshooting

On the Home Hub, start with the plugin's settings page (portal: **Plugins → Home Hub → Open settings → Settings** next
to *fritzbox*). It shows the problem in words (top card, and under **What happened**). The Hub's log has the rest:
`docker logs fmm-hub`.

Run by hand, always start here:

```bash
docker compose run --rm fritzbox node src/main.js --check
```

It changes nothing, and says for each part whether it works and what to do if not. Logs:

```bash
docker compose logs -f fritzbox
```

## Five More Minutes

| Message | Meaning and fix |
|---|---|
| `That does not look like a Five More Minutes API key` | It starts with `fmmk_` and is 81 characters. Copy all of it, with nothing before or after and no quotes. |
| `no longer accepts this plugin's key` | Revoked or expired. Make a new one in the portal under **Plugins** and restart the plugin. A key's permissions cannot be edited; make a new one. |
| `missing the permission to see the computer's state` | Make a new key with `state:read` ticked. |
| `will only talk to plugins on the local network` | The plugin must run on the same network as Five More Minutes and use its local address in `FMM_URL`. Five More Minutes refuses plugin keys from the internet on purpose. If it runs on a different subnet, the Five More Minutes service needs that subnet in its `Integrations:AllowedNetworks`. |
| `Could not reach Five More Minutes` | Is it running? Can this computer open `FMM_URL` in a browser? In Docker, `localhost` means the container itself: use the computer's real address. |

## The FRITZ!Box

| Message | Meaning and fix |
|---|---|
| `The Home Hub did not let this plugin reach the FRITZ!Box` / `Could not reach the FRITZ!Box through the Home Hub` | On the Hub's page, set *Device on your network the plugin may reach* to the FRITZ!Box's address **and port**, e.g. `192.168.178.1:49443`, press Save, and wait a minute. Needs Hub 1.2.0 or later. |
| `does not answer like a FRITZ!Box` | The address is not the FRITZ!Box, or **Allow access for applications** is off (Home Network → Network → Network Settings). |
| `Could not reach the FRITZ!Box` | Wrong address, or the FRITZ!Box answers apps on another port: check `https://<address>:49443/tr64desc.xml` opens in a browser on your network (after the certificate warning it shows a page of XML). |
| `did not accept that user name and password` | Wrong user name or password. After several wrong tries the FRITZ!Box makes the next sign-in wait; the plugin waits too. |
| `has no right to change settings` | Give the FRITZ!Box user the right **FRITZ!Box settings** (System → FRITZ!Box Users). |
| `refusing sign-ins for a while` | Too many sign-ins that failed. Wait a few minutes; the plugin tries again by itself. |
| `wants this change confirmed on the box itself` / `needs to be confirmed on the box itself` | The FRITZ!Box asks for a confirmation (a button on the box, or a FRITZ!Fon) before some changes by apps. It is a FRITZ!OS security setting: confirm it, or see AVM's help for *confirmation for settings changes* (System → FRITZ!Box Users → Login to the Home Network). |
| `is not your router` | This FRITZ!Box works as an access point or IP client behind another router, so it does not control the internet. Connect the plugin to the router. |
| `cannot block devices for apps. Update it` | FRITZ!OS is older than 7.20. Update it under System → Update. |
| `cannot block this device: it is a FRITZ! device itself` | Repeaters and powerline adapters cannot be blocked. Untick it. |
| `has no address on the FRITZ!Box right now` | The device has not been on the network for a while. It is blocked as soon as it comes back and gets an address. |
| `now belongs to another device, so nothing was changed` | The FRITZ!Box gave this device's old address to another one. The plugin waits until the device is back. Nothing is wrong. |
| `certificate was not accepted` | See [Trusting the certificate](../README.md#trusting-the-certificate). |
| `presented a different certificate from the one pinned` | The FRITZ!Box's certificate changed (a reset or a new box). Connect again on the settings page and confirm the new fingerprint, or update `FRITZBOX_TLS_FINGERPRINT`. |

## Behaviour

**A device is not blocked when the computer is locked.**
Is it ticked and saved? Is the mode right? Does the page say *Blocking N devices*? If it says the
computer is not locked, Five More Minutes and this plugin disagree; check that the key is for the right
computer (`--check` prints its name). Some devices use a different address when they are on a VPN or use
"private Wi-Fi address" features: the FRITZ!Box sees each such address as a new device, so choose that device's
current entry (it is the one shown as online), and leave the setting as it is.

**A device is still blocked after the lock ended.**
It was blocked by someone else, or by this plugin and could not be released (the FRITZ!Box unreachable). The page
says which. Fix the cause, or allow its internet again on the FRITZ!Box (**Internet → Filters → Parental Controls**, the
device), or, run by hand:

```bash
docker compose run --rm fritzbox node src/main.js --release
```

**It blocks and unblocks in a loop.**
Something else (another app, or a parental-control schedule on the FRITZ!Box) is unblocking it. The plugin puts the block back while the
rule says so. Remove the other automation.

**I forgot the admin token** (run by hand).
It is in your `.env`. Change it there and restart: `docker compose up -d`.

**The page says "Too many wrong tries".**
Wait 15 minutes, or restart the plugin.

## Still stuck?

Open an issue with the output of `--check` (it never prints secrets) and the last lines of the log.
