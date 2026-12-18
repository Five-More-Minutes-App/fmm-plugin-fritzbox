// @ts-check
//
// The FRITZ!Box, when it is set up on the settings page instead of with settings. That is how it is done on the Home Hub,
// where a parent never sees a command line: the page asks for the address, the FRITZ!Box user and its password, checks
// them, and asks the parent to confirm the FRITZ!Box's certificate before anything is sent to it.
//
// What the page saves is one small file next to the plugin's state, written atomically and readable only by the account
// that runs the plugin. The password is in it, because the plugin has to sign in again after every restart; it never
// leaves the plugin's own volume, and the page never shows it again.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from './secret.js';
import { FritzError } from './fritzbox.js';

/**
 * @typedef {object} Connection
 * @property {string} url           the FRITZ!Box's origin, https://...:49443
 * @property {string} username
 * @property {Secret} password
 * @property {string | null} fingerprint  the certificate the parent confirmed; null when it is trusted as usual
 */

export class ConnectionStore {
  #file;

  /** @param {string} directory */
  constructor(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.#file = join(directory, 'fritzbox-connection.json');
  }

  /** @returns {Connection | null} */
  load() {
    if (!existsSync(this.#file)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.#file, 'utf8'));
      if (typeof raw?.url !== 'string' || typeof raw?.username !== 'string' || typeof raw?.password !== 'string') return null;
      return {
        url: raw.url,
        username: raw.username,
        password: new Secret(raw.password),
        fingerprint: typeof raw.fingerprint === 'string' ? raw.fingerprint : null,
      };
    } catch {
      return null;
    }
  }

  /** @param {Connection} connection */
  save(connection) {
    const temp = `${this.#file}.tmp`;
    writeFileSync(temp, JSON.stringify({
      version: 1,
      url: connection.url,
      username: connection.username,
      password: connection.password.reveal(),
      fingerprint: connection.fingerprint,
    }), { mode: 0o600 });
    renameSync(temp, this.#file);
  }
}

/**
 * Stands in for the FRITZ!Box client the rest of the plugin talks to, so the FRITZ!Box can be set up, or changed, while the
 * plugin runs. Until it is set up every call fails the way an unreachable FRITZ!Box does, which the blocker already treats
 * as "nothing to do yet, and never leave anyone blocked".
 */
export class SwitchableFritzBox {
  /** @type {import('./fritzbox.js').FritzBox | null} */
  #current = null;

  /** @param {import('./fritzbox.js').FritzBox | null} [initial] */
  constructor(initial = null) {
    this.#current = initial;
  }

  get configured() {
    return this.#current !== null;
  }

  /** @param {import('./fritzbox.js').FritzBox} next */
  async use(next) {
    const previous = this.#current;
    this.#current = next;
    await previous?.close();
  }

  #inner() {
    if (!this.#current) throw new FritzError('unexpected', 'The FRITZ!Box is not set up yet. Open the settings page and connect it.');
    return this.#current;
  }

  async check() { return await this.#inner().check(); }
  async clients() { return await this.#inner().clients(); }
  /** @param {string[]} macs */
  async blocked(macs) { return await this.#inner().blocked(macs); }
  /** @param {string} mac */
  async block(mac) { return await this.#inner().block(mac); }
  /** @param {string} mac */
  async unblock(mac) { return await this.#inner().unblock(mac); }
  async close() { await this.#current?.close(); }
}
