// @ts-check
//
// The little of the FRITZ!Box this plugin needs: list the devices it knows about, block one from the internet, let one
// back. Nothing else is reachable from here: there is no method that takes an action name, a service or an address from the
// caller, so nothing above this file can be talked into changing anything else on the router.
//
// It speaks TR-064, the interface AVM documents for apps on the home network ("Allow access for applications"), over HTTPS
// with digest authentication. The FRITZ!Box blocks by IPv4 address (X_AVM-DE_HostFilter:DisallowWANAccessByIP), and the
// block is the device's own "internet blocked" switch, the same one as in the FRITZ!Box's device list. The plugin chooses
// devices by MAC address, so every block and unblock first asks the FRITZ!Box which address that device has, and then
// checks the FRITZ!Box agrees the address is that device's: an address can be handed to another device while the first
// one is away, and blocking the wrong child's tablet is not a small mistake.

import { createHash, randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { normalizeMac, shortMac } from './mac.js';
import { request } from './transport.js';
import { Secret } from './secret.js';

export class FritzError extends Error {
  /**
   * @param {'auth' | 'network' | 'tls' | 'rate-limited' | 'not-possible' | 'unexpected'} kind
   * @param {string} message
   * @param {{ cause?: unknown, fingerprint?: string, code?: string }} [details]
   */
  constructor(kind, message, details = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'FritzError';
    this.kind = kind;
    this.fingerprint = details.fingerprint;
    /** The TR-064 error code, when the FRITZ!Box gave one. */
    this.code = details.code;
  }
}

/**
 * @typedef {object} Client
 * @property {string} mac        normalised
 * @property {string} name       the name the FRITZ!Box shows for it
 * @property {string | null} ip
 * @property {boolean} online
 * @property {boolean} blocked   its internet is blocked on the FRITZ!Box, by anyone
 * @property {boolean} wired
 */

/** @typedef {{ realm: string, nonce: string, qop: string | null, opaque: string | null, count: number }} Challenge */

/** The TR-064 port for HTTPS when the address gives none. The FRITZ!Box's own web page (443) is not where apps go. */
export const TR064_PORT = 49443;

const HOSTS = 'urn:dslforum-org:service:Hosts:1';
const FILTER = 'urn:dslforum-org:service:X_AVM-DE_HostFilter:1';
const DEFAULT_CONTROL = /** @type {Record<string, string>} */ ({ [HOSTS]: '/upnp/control/hosts', [FILTER]: '/upnp/control/x_hostfilter' });

/** The actions this file can send, and nothing else. */
const ACTIONS = /** @type {const} */ ({
  hostListPath: [HOSTS, 'X_AVM-DE_GetHostListPath'],
  hostByMac: [HOSTS, 'GetSpecificHostEntry'],
  hostByIp: [HOSTS, 'X_AVM-DE_GetSpecificHostEntryByIP'],
  wanAccess: [FILTER, 'GetWANAccessByIP'],
  disallow: [FILTER, 'DisallowWANAccessByIP'],
});

const CONTROL = /[\u0000-\u001f\u007f]/g;
const CONTROL_URL = /^\/upnp\/control\/[A-Za-z0-9_-]{1,64}$/;
const LIST_PATH = /^\/[A-Za-z0-9_-]{1,64}\.lua\?[A-Za-z0-9=&_-]{1,256}$/;

/** What the FRITZ!Box's TR-064 error codes mean for a parent. */
const FAULTS = /** @type {Record<string, [FritzError['kind'], string]>} */ ({
  401: ['auth', 'The FRITZ!Box did not accept that user name and password.'],
  606: ['auth', 'The FRITZ!Box account has no right to change settings. Give it the "FRITZ!Box settings" right (see the README).'],
  501: ['not-possible', 'This FRITZ!Box is not your router (it runs as an access point or IP client), so it cannot block the internet. Connect the plugin to the FRITZ!Box that is your router.'],
  866: ['not-possible', 'The FRITZ!Box wants this change confirmed on the box itself. Switch off two-factor confirmation for apps, or confirm it there.'],
  867: ['not-possible', 'The FRITZ!Box blocked this change: it needs to be confirmed on the box itself.'],
  868: ['rate-limited', 'The FRITZ!Box is busy with another confirmation. It will be tried again shortly.'],
  880: ['not-possible', 'The FRITZ!Box cannot block this device: it is a FRITZ! device itself (a repeater or a powerline adapter).'],
});

export class FritzBox {
  #origin;
  #username;
  #password;
  #tls;
  #timeoutMs;
  #transport;
  /** @type {Challenge | null} */
  #challenge = null;
  /** @type {Promise<Record<string, string>> | null} */
  #controls = null;

  /**
   * @param {{ url: string, username: string, password: Secret | string, tls?: import('./transport.js').TlsTrust, timeoutMs?: number,
   *           transport?: import('./transport.js').Transport }} options
   */
  constructor({ url, username, password, tls = {}, timeoutMs = 10_000, transport = request }) {
    this.#origin = new URL(url).origin;
    this.#username = username;
    this.#password = password instanceof Secret ? password : new Secret(password);
    this.#tls = tls;
    this.#timeoutMs = timeoutMs;
    this.#transport = transport;
  }

  /**
   * Signs in and checks the account may do what the plugin needs, so a wrong password or a missing right is found when it
   * is set up, not in the middle of a lock.
   */
  async check() {
    const clients = await this.clients();
    // Asking about one device's internet needs the same right as blocking it. Any device will do; none is changed.
    const any = clients.find((c) => c.ip);
    if (any?.ip) {
      try {
        await this.#soap('wanAccess', { NewIPv4Address: any.ip });
      } catch (error) {
        if (!(error instanceof FritzError && error.code === '714')) throw error;
      }
    }
  }

  /**
   * Every device the FRITZ!Box knows about, whether or not it is connected now, with what is blocked.
   * @returns {Promise<Client[]>}
   */
  async clients() {
    /** @type {Map<string, Client>} */
    const byMac = new Map();
    for (const item of await this.#hostList()) {
      const mac = normalizeMac(item.MACAddress);
      if (!mac) continue;
      const online = item.Active === '1';
      const existing = byMac.get(mac);
      // The list can name one device twice (an old and a new address); the connected entry wins.
      if (existing && existing.online && !online) continue;
      byMac.set(mac, {
        mac,
        name: nameOf(item, mac),
        ip: isIPv4(item.IPAddress ?? '') ? /** @type {string} */ (item.IPAddress) : null,
        online,
        blocked: item['X_AVM-DE_Disallow'] === '1',
        wired: item.InterfaceType === 'Ethernet',
      });
    }
    return [...byMac.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  }

  /**
   * Which of these devices are blocked right now. A device the FRITZ!Box does not know is not blocked.
   * @param {Iterable<string>} macs
   * @returns {Promise<Map<string, boolean>>}
   */
  async blocked(macs) {
    const wanted = new Set(macs);
    const blocked = new Map([...wanted].map((mac) => [mac, false]));
    for (const client of await this.clients()) {
      if (wanted.has(client.mac)) blocked.set(client.mac, client.blocked);
    }
    return blocked;
  }

  /** @param {string} mac */
  async block(mac) {
    await this.#setBlocked(mac, true);
  }

  /** @param {string} mac */
  async unblock(mac) {
    await this.#setBlocked(mac, false);
  }

  /** Nothing to end: every request signs in by itself. */
  async close() {}

  /**
   * @param {string} input
   * @param {boolean} blocked
   */
  async #setBlocked(input, blocked) {
    // The last line of defence: only a real, unicast MAC address is ever looked up.
    const mac = normalizeMac(input);
    if (!mac) throw new TypeError('That is not a device address.');
    const label = `Device ${shortMac(mac)}`;

    let entry;
    try {
      entry = await this.#soap('hostByMac', { NewMACAddress: mac.toUpperCase() });
    } catch (error) {
      // A device the FRITZ!Box has forgotten has no block left to lift.
      if (!blocked && error instanceof FritzError && error.code === '714') return;
      if (error instanceof FritzError && error.code === '714') {
        throw new FritzError('not-possible', `The FRITZ!Box does not know ${label} any more, so it cannot be blocked. Choose it again on the settings page once it has been online.`, { code: '714' });
      }
      throw error;
    }

    const ip = entry.NewIPAddress ?? '';
    if (!isIPv4(ip)) {
      throw new FritzError('not-possible', `${label} has no address on the FRITZ!Box right now, so it cannot be ${blocked ? 'blocked' : 'let back online'} yet. It is tried again shortly.`);
    }

    // The FRITZ!Box works by address. Make sure the address is still this device's, and not one it has given to another.
    const owner = await this.#soap('hostByIp', { NewIPAddress: ip });
    if (normalizeMac(owner.NewMACAddress) !== mac) {
      throw new FritzError('not-possible', `The address ${label} last had now belongs to another device, so nothing was changed. It is tried again when ${label} is back on the network.`);
    }

    await this.#soap('disallow', { NewIPv4Address: ip, NewDisallow: blocked ? '1' : '0' });
  }

  /** @returns {Promise<Record<string, string>[]>} */
  async #hostList() {
    const { 'NewX_AVM-DE_HostListPath': path = '' } = await this.#soap('hostListPath', {});
    // The path carries a session id: checked to be a path on the FRITZ!Box, and never logged.
    if (!LIST_PATH.test(path)) throw new FritzError('unexpected', 'The FRITZ!Box answered with a device list address this plugin does not trust.');

    const reply = await this.#send('GET', path, undefined, {});
    if (reply.status !== 200) throw new FritzError('unexpected', `The FRITZ!Box answered ${reply.status} when asked for its list of devices.`);

    /** @type {Record<string, string>[]} */
    const items = [];
    for (const [, body] of reply.text.matchAll(/<Item>([\s\S]*?)<\/Item>/g)) {
      /** @type {Record<string, string>} */
      const item = {};
      for (const [, tag, value] of body.matchAll(/<([A-Za-z][A-Za-z0-9_-]{0,63})>([^<]*)<\/\1>/g)) item[tag] = decode(value);
      items.push(item);
      if (items.length >= 2000) break;
    }
    return items;
  }

  /**
   * One TR-064 action. Only the ones in ACTIONS, with arguments that are escaped.
   * @param {keyof typeof ACTIONS} which
   * @param {Record<string, string>} args
   * @returns {Promise<Record<string, string>>}
   */
  async #soap(which, args) {
    const [service, action] = ACTIONS[which];
    const control = (await this.#controlUrls())[service] ?? DEFAULT_CONTROL[service];

    const body = '<?xml version="1.0" encoding="utf-8"?>'
      + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
      + `<s:Body><u:${action} xmlns:u="${service}">`
      + Object.entries(args).map(([name, value]) => `<${name}>${escape(value)}</${name}>`).join('')
      + `</u:${action}></s:Body></s:Envelope>`;

    const headers = { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${service}#${action}"` };
    const reply = await this.#send('POST', control, body, headers);

    if (reply.status === 200) {
      /** @type {Record<string, string>} */
      const out = {};
      for (const [, tag, value] of reply.text.matchAll(/<(New[A-Za-z0-9_-]{1,80})>([^<]*)<\/\1>/g)) out[tag] = decode(value);
      return out;
    }

    const code = /<errorCode>(\d{3,4})<\/errorCode>/.exec(reply.text)?.[1];
    if (code && FAULTS[code]) throw new FritzError(FAULTS[code][0], FAULTS[code][1], { code });
    if (code === '714') throw new FritzError('unexpected', 'The FRITZ!Box does not know that device.', { code });
    if (code) throw new FritzError('unexpected', `The FRITZ!Box refused the request (error ${code}).`, { code });
    throw new FritzError('unexpected', `The FRITZ!Box answered ${reply.status}, which this plugin does not know how to handle.`);
  }

  /**
   * Where each service answers, from the FRITZ!Box's own description. Asked once; the usual places if the description
   * says nothing usable.
   * @returns {Promise<Record<string, string>>}
   */
  #controlUrls() {
    this.#controls ??= (async () => {
      const reply = await this.#send('GET', '/tr64desc.xml', undefined, {}, { auth: false });
      if (reply.status !== 200 || !reply.text.includes('urn:dslforum-org')) {
        throw new FritzError('unexpected', 'That address does not answer like a FRITZ!Box. Check it, and that "Allow access for applications" is on (see the README).');
      }
      /** @type {Record<string, string>} */
      const found = {};
      for (const [, service] of reply.text.matchAll(/<service>([\s\S]*?)<\/service>/g)) {
        const type = /<serviceType>([^<]+)<\/serviceType>/.exec(service)?.[1];
        const control = /<controlURL>([^<]+)<\/controlURL>/.exec(service)?.[1];
        if (type && control && (type === HOSTS || type === FILTER) && CONTROL_URL.test(control)) found[type] = control;
      }
      if (!found[FILTER]) {
        throw new FritzError('not-possible', 'This FRITZ!Box cannot block devices for apps. Update it to FRITZ!OS 7.20 or later.');
      }
      return found;
    })().catch((error) => {
      this.#controls = null;
      throw error;
    });
    return this.#controls;
  }

  /**
   * One request, signed in with digest authentication when the FRITZ!Box asks for it. A stale challenge is answered once
   * more; a second refusal is the password.
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {string | undefined} body
   * @param {Record<string, string>} headers
   * @param {{ auth?: boolean }} [options]
   */
  async #send(method, path, body, headers, { auth = true } = {}) {
    for (let attempt = 0; ; attempt++) {
      /** @type {Record<string, string>} */
      const all = { ...headers };
      if (auth && this.#challenge) all.Authorization = this.#authorization(method, path);

      const reply = await this.#raw(method, path, body, all);
      if (reply.status === 503) {
        throw new FritzError('rate-limited', 'The FRITZ!Box is refusing sign-ins for a while, after too many. It will be tried again shortly.');
      }
      if (reply.status !== 401 || !auth) return reply;

      const challenge = parseChallenge(reply.headers['www-authenticate']);
      if (!challenge) throw new FritzError('unexpected', 'The FRITZ!Box asked for a sign-in this plugin does not know how to give.');
      this.#challenge = challenge;
      // First contact, or the FRITZ!Box changed its nonce: answer the new challenge once. A second refusal is the password.
      if (attempt === 0) continue;
      this.#challenge = null;
      throw new FritzError('auth', 'The FRITZ!Box did not accept that user name and password. Check them, and that the account may change FRITZ!Box settings.');
    }
  }

  /**
   * @param {'GET' | 'POST'} method
   * @param {string} path
   */
  #authorization(method, path) {
    const c = /** @type {Challenge} */ (this.#challenge);
    c.count += 1;
    const nc = c.count.toString(16).padStart(8, '0');
    const cnonce = randomBytes(8).toString('hex');
    const ha1 = md5(`${this.#username}:${c.realm}:${this.#password.reveal()}`);
    const ha2 = md5(`${method}:${path}`);
    const response = c.qop ? md5(`${ha1}:${c.nonce}:${nc}:${cnonce}:${c.qop}:${ha2}`) : md5(`${ha1}:${c.nonce}:${ha2}`);
    const parts = [
      `username="${quote(this.#username)}"`, `realm="${quote(c.realm)}"`, `nonce="${quote(c.nonce)}"`, `uri="${quote(path)}"`,
      'algorithm=MD5', `response="${response}"`,
      ...(c.qop ? [`qop=${c.qop}`, `nc=${nc}`, `cnonce="${cnonce}"`] : []),
      ...(c.opaque ? [`opaque="${quote(c.opaque)}"`] : []),
    ];
    return `Digest ${parts.join(', ')}`;
  }

  /**
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {string | undefined} body
   * @param {Record<string, string>} headers
   */
  async #raw(method, path, body, headers) {
    try {
      return await this.#transport({ url: new URL(path, this.#origin), method, headers, body, tls: this.#tls, timeoutMs: this.#timeoutMs });
    } catch (error) {
      const e = /** @type {any} */ (error);
      throw new FritzError(e?.kind === 'tls' ? 'tls' : 'network', String(e?.message ?? 'Could not reach the FRITZ!Box.'), { cause: error, fingerprint: e?.fingerprint });
    }
  }
}

/**
 * @param {string | string[] | undefined} header
 */
function parseChallenge(header) {
  const text = Array.isArray(header) ? header.find((h) => /^\s*digest/i.test(h)) : header;
  if (!text || !/^\s*digest\s/i.test(text)) return null;
  /** @type {Record<string, string>} */
  const fields = {};
  for (const [, key, quoted, bare] of text.matchAll(/([a-z]+)=(?:"([^"]*)"|([^,\s]*))/gi)) fields[key.toLowerCase()] = quoted ?? bare;
  if (!fields.realm || !fields.nonce) return null;
  if (fields.algorithm && fields.algorithm.toUpperCase() !== 'MD5') return null;
  const qop = fields.qop ? (fields.qop.split(',').map((q) => q.trim()).includes('auth') ? 'auth' : null) : null;
  if (fields.qop && !qop) return null;
  return { realm: fields.realm, nonce: fields.nonce, qop, opaque: fields.opaque ?? null, count: 0 };
}

/** @param {string} text */
function md5(text) {
  return createHash('md5').update(text, 'utf8').digest('hex');
}

/** @param {string} text a value inside a quoted header field */
function quote(text) {
  return text.replace(/["\\\r\n]/g, '');
}

/** @param {string} text */
function escape(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** @param {string} text */
function decode(text) {
  return text
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, dec) => safeChar(Number(dec)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** @param {number} code */
function safeChar(code) {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
}

/**
 * @param {Record<string, string>} item
 * @param {string} mac
 */
function nameOf(item, mac) {
  const text = (item.HostName ?? '').replace(CONTROL, ' ').trim().slice(0, 80);
  // The FRITZ!Box calls a device it has no name for "PC-192-168-178-20"; that is still more use than a MAC.
  return text || `Device ${shortMac(mac)}`;
}
