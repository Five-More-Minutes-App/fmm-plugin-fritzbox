# Changelog

## 1.0.0

The first version: cuts the internet for chosen devices on a FRITZ!Box network while Five More Minutes has the computer
locked (or whenever no time is running), and lets them back the moment time is given.

- Talks to the FRITZ!Box over TR-064, the interface AVM documents for apps on the home network, on port 49443 with HTTPS
  and digest authentication. Only five actions exist in the code: the device list, a device by MAC, a device by address,
  a device's internet access, and the per-device internet block.
- Chooses devices by MAC address; the FRITZ!Box blocks by IPv4 address, so every change first asks which address the
  device has and checks the FRITZ!Box agrees the address is still that device's. A device whose old address went to
  another device is not touched.
- Runs on the Five More Minutes Home Hub (1.2.0 or later), set up entirely from its settings page: FRITZ!Box address,
  user and password, and the parent's own confirmation of the FRITZ!Box's certificate, which is then pinned. Nothing is
  sent to an unconfirmed certificate. Or run it yourself with Docker and a `.env` file.
- Everything else as in the UniFi plugin it is built from: never leaves a device blocked (fail-open, release on stop,
  remembers before it blocks), only lifts blocks it made, a protected settings page.
