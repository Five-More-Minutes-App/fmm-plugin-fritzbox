// @ts-check
//
// Setting the FRITZ!Box up from the settings page: the address, the FRITZ!Box user, its password, and the parent's own
// "yes, that is my FRITZ!Box" for its certificate. Nothing is saved, and nothing is sent to the FRITZ!Box beyond what
// checking it takes, until the sign-in has worked.

import { validateFritzUrl } from './config.js';
import { Secret } from './secret.js';
import { FritzError } from './fritzbox.js';

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * @param {{ router: import('./connection.js').SwitchableFritzBox, connections: import('./connection.js').ConnectionStore,
 *           fromSettings: { url: string, username: string } | null,
 *           make: (connection: import('./connection.js').Connection) => import('./fritzbox.js').FritzBox,
 *           probe: (url: URL) => Promise<string>, onConnected: () => void, onHub: boolean,
 *           log: { info: (m: string) => void, warn: (m: string) => void } }} parts
 */
export function createSetup({ router, connections, fromSettings, make, probe, onConnected, onHub, log }) {
  return {
    /** What the page shows. Never the password. */
    describe() {
      if (fromSettings) return { source: 'settings', configured: true, url: fromSettings.url, username: fromSettings.username, onHub };
      const saved = connections.load();
      return {
        source: 'page',
        configured: router.configured,
        url: saved?.url ?? null,
        username: saved?.username ?? null,
        fingerprint: saved?.fingerprint ?? null,
        hasPassword: Boolean(saved),
        onHub,
      };
    },

    /**
     * @param {any} body
     * @returns {Promise<{ status: number, body: object }>}
     */
    async connect(body) {
      if (fromSettings) {
        return { status: 409, body: { error: 'The FRITZ!Box is set with the plugin\'s settings (FRITZBOX_URL), so it cannot be changed here.' } };
      }

      /** @type {string[]} */
      const problems = [];
      const typedUrl = typeof body?.url === 'string' ? body.url.trim().slice(0, 200) : '';
      if (!typedUrl) problems.push('Type the address of your FRITZ!Box, for example 192.168.178.1.');
      const url = typedUrl ? validateFritzUrl(typedUrl, problems) : undefined;
      const username = typeof body?.username === 'string' ? body.username.trim().slice(0, 100) : '';
      if (!username) problems.push('Type the name of the FRITZ!Box user made for this plugin.');

      const saved = connections.load();
      const typed = typeof body?.password === 'string' ? body.password.slice(0, 200) : '';
      // Left empty, the password already saved is kept, but only for the same FRITZ!Box and user.
      const password = typed || (saved && saved.url === url && saved.username === username ? saved.password.reveal() : '');
      if (!password) problems.push('Type the password of that user.');

      /** @type {string | null} */
      let fingerprint = null;
      if (typeof body?.trustFingerprint === 'string' && body.trustFingerprint) {
        const given = body.trustFingerprint.toUpperCase();
        if (!FINGERPRINT.test(given)) problems.push('That is not a certificate fingerprint.');
        else fingerprint = given;
      } else if (saved && saved.url === url) {
        fingerprint = saved.fingerprint;
      }

      if (problems.length > 0 || !url) return { status: 400, body: { error: problems.join(' ') } };

      /** @type {import('./connection.js').Connection} */
      const connection = { url, username, password: new Secret(password), fingerprint };
      const candidate = make(connection);

      let devices = 0;
      try {
        await candidate.check();
        devices = (await candidate.clients()).length;
      } catch (error) {
        await candidate.close().catch(() => {});
        if (error instanceof FritzError && error.kind === 'tls') {
          const seen = error.fingerprint ?? await probe(new URL(url)).catch(() => null);
          return {
            status: 409,
            body: {
              needsTrust: true,
              fingerprint: seen,
              error: fingerprint
                ? 'The FRITZ!Box presented a different certificate from the one you confirmed before.'
                : 'Your FRITZ!Box uses a certificate of its own. Check that this is your FRITZ!Box, then confirm it.',
            },
          };
        }
        const reach = onHub && error instanceof FritzError && error.kind === 'network' ? new URL(url).host : null;
        return {
          status: error instanceof FritzError && error.kind === 'auth' ? 400 : 502,
          body: { error: error instanceof Error ? error.message : 'Could not reach the FRITZ!Box.', ...(reach ? { reach } : {}) },
        };
      }

      connections.save(connection);
      await router.use(candidate);
      log.info(`FRITZ!Box set up on the settings page: ${url}, ${devices} devices known.`);
      onConnected();
      return { status: 200, body: { connected: true, devices } };
    },
  };
}
