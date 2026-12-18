// @ts-check
//
// Everything the plugin is told, read once at start-up and checked all together, so that someone
// setting it up is told everything wrong with the setup in one go instead of one line per restart.
//
// Secrets can be given either directly (FMM_API_KEY=...) or as the path to a file that holds them
// (FMM_API_KEY_FILE=/run/secrets/fmm_key), which is what Docker and Kubernetes secrets provide.

import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { FiveMoreMinutes, FmmError } from './fmm-client.js';
import { Secret } from './secret.js';
import { TR064_PORT } from './fritzbox.js';

export class ConfigError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(`The plugin is not set up correctly:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * @typedef {object} Config
 * @property {{ url: string, apiKey: Secret }} fmm
 * @property {{ url: string, username: string, password: Secret,
 *              tls: { fingerprint: string | null, ca: string | null, insecure: boolean } } | null} fritzbox
 *           null when the plugin runs on the Home Hub and the FRITZ!Box is set up on the settings page instead
 * @property {{ token: Secret | null, hubSecret: Secret | null, port: number, host: string, cookieSecure: boolean }} admin
 *           on the Home Hub, hubSecret guards the settings page (the Hub signs the parent in) and there is no token
 * @property {string} dataDir
 * @property {number} failOpenSeconds
 * @property {number} reconcileSeconds
 */

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ readFile?: (path: string) => string }} [io]
 * @returns {Config}
 */
export function loadConfig(env = process.env, { readFile = (p) => readFileSync(p, 'utf8') } = {}) {
  /** @type {string[]} */
  const problems = [];

  /**
   * @param {string} name
   * @param {{ required?: boolean, fallback?: string }} [options]
   */
  const read = (name, { required = false, fallback } = {}) => {
    const direct = clean(env[name]);
    const file = clean(env[`${name}_FILE`]);

    if (direct && file) {
      problems.push(`Set ${name} or ${name}_FILE, not both.`);
      return undefined;
    }

    if (file) {
      try {
        // A secret file usually ends with a newline; a secret does not.
        const value = readFile(file).replace(/\r?\n$/, '');
        if (value) return value;
        problems.push(`${name}_FILE (${file}) is empty.`);
      } catch {
        problems.push(`${name}_FILE points at ${file}, which could not be read.`);
      }
      return undefined;
    }

    if (direct) return direct;
    if (required) problems.push(`${name} is not set.${HINTS[name] ? ` ${HINTS[name]}` : ''}`);
    return fallback;
  };

  // --- Five More Minutes ---------------------------------------------------------------------
  const fmmUrl = read('FMM_URL', { required: true });
  const fmmKey = read('FMM_API_KEY', { required: true });
  if (fmmUrl && fmmKey) {
    try {
      // The client is the judge of what a good address and key look like; it never echoes the key.
      new FiveMoreMinutes({ url: fmmUrl, apiKey: fmmKey });
    } catch (error) {
      problems.push(error instanceof FmmError ? `FMM_URL / FMM_API_KEY: ${error.message}` : 'FMM_URL / FMM_API_KEY are not usable.');
    }
  }

  // --- The Home Hub --------------------------------------------------------------------------
  // On the Home Hub the Hub guards the settings page and passes this secret along with every request it lets through, and
  // the FRITZ!Box can be set up on the page. Run by hand, everything is set here as before.
  const hubSecret = read('FMM_HUB_SECRET');
  if (hubSecret !== undefined && hubSecret.length < 16) problems.push('FMM_HUB_SECRET is too short. The Home Hub sets it; do not set it by hand.');
  const onHub = hubSecret !== undefined;

  // --- The FRITZ!Box -----------------------------------------------------------------------
  // On the Hub the FRITZ!Box may be left to the settings page: all three, or none of them.
  const onPage = onHub && !['FRITZBOX_URL', 'FRITZBOX_USERNAME', 'FRITZBOX_PASSWORD'].some((n) => clean(env[n]) || clean(env[`${n}_FILE`]));
  const fritzUrl = validateFritzUrl(read('FRITZBOX_URL', { required: !onPage }), problems);
  const fritzUser = read('FRITZBOX_USERNAME', { required: !onPage });
  const fritzPass = read('FRITZBOX_PASSWORD', { required: !onPage });

  const fingerprint = parseFingerprint(read('FRITZBOX_TLS_FINGERPRINT'), problems);
  const caFile = read('FRITZBOX_CA_FILE');
  const insecure = parseBool(read('FRITZBOX_INSECURE_TLS'), 'FRITZBOX_INSECURE_TLS', problems);

  const chosen = [fingerprint, caFile, insecure ? 'x' : null].filter(Boolean).length;
  if (chosen > 1) problems.push('Choose one way to trust the FRITZ!Box certificate: FRITZBOX_TLS_FINGERPRINT, FRITZBOX_CA_FILE or FRITZBOX_INSECURE_TLS.');

  /** @type {string | null} */
  let ca = null;
  if (caFile) {
    try {
      ca = readFile(caFile);
      if (!ca.includes('BEGIN CERTIFICATE')) problems.push(`FRITZBOX_CA_FILE (${caFile}) does not look like a PEM certificate.`);
    } catch {
      problems.push(`FRITZBOX_CA_FILE points at ${caFile}, which could not be read.`);
    }
  }

  // --- The admin page ------------------------------------------------------------------------
  const adminToken = read('ADMIN_TOKEN', { required: !onHub });
  if (adminToken !== undefined) {
    if (adminToken.length < 16) problems.push('ADMIN_TOKEN is too short. Use at least 16 characters; 24 random ones is better.');
    else if (new Set(adminToken).size < 6) problems.push('ADMIN_TOKEN is too guessable. Use random characters.');
  }

  const port = parseInteger(read('PORT', { fallback: '8099' }), 'PORT', 1, 65535, problems);
  const host = read('HOST', { fallback: '127.0.0.1' }) ?? '127.0.0.1';
  if (!isIP(host) && host !== 'localhost') problems.push('HOST must be an IP address such as 127.0.0.1 (this computer only) or 0.0.0.0 (the whole network).');
  const cookieSecure = parseBool(read('COOKIE_SECURE'), 'COOKIE_SECURE', problems);

  // --- Behaviour -----------------------------------------------------------------------------
  const failOpenSeconds = parseInteger(read('FAIL_OPEN_SECONDS', { fallback: '300' }), 'FAIL_OPEN_SECONDS', 30, 86_400, problems);
  const reconcileSeconds = parseInteger(read('RECONCILE_SECONDS', { fallback: '60' }), 'RECONCILE_SECONDS', 5, 3_600, problems);
  const dataDir = read('DATA_DIR', { fallback: './data' }) ?? './data';

  if (problems.length > 0) throw new ConfigError(problems);

  return Object.freeze({
    fmm: { url: /** @type {string} */ (fmmUrl), apiKey: new Secret(/** @type {string} */ (fmmKey)) },
    fritzbox: onPage ? null : {
      url: /** @type {string} */ (fritzUrl),
      username: /** @type {string} */ (fritzUser),
      password: new Secret(/** @type {string} */ (fritzPass)),
      tls: { fingerprint, ca, insecure },
    },
    admin: {
      token: adminToken === undefined ? null : new Secret(adminToken),
      hubSecret: hubSecret === undefined ? null : new Secret(hubSecret),
      port, host, cookieSecure,
    },
    dataDir,
    failOpenSeconds,
    reconcileSeconds,
  });
}

const HINTS = /** @type {Record<string, string>} */ ({
  FMM_URL: 'It is where Five More Minutes is reached from here, for example http://192.168.1.10:5072.',
  FMM_API_KEY: 'Make one in the Five More Minutes portal under Plugins.',
  FRITZBOX_URL: 'It is the address of your FRITZ!Box, for example https://192.168.178.1 (the plugin uses its app port, 49443).',
  FRITZBOX_USERNAME: 'Use a FRITZ!Box user made for this, not your own.',
  FRITZBOX_PASSWORD: 'It is the password of that user.',
  ADMIN_TOKEN: 'It is the password for this plugin\'s settings page. Make one with: node -e "console.log(require(\'crypto\').randomBytes(18).toString(\'base64url\'))"',
});

/** @param {string | undefined} value */
function clean(value) {
  const text = value?.trim();
  return text ? text : undefined;
}

/**
 * The FRITZ!Box's address, as the origin the plugin talks to: always https, and on the port apps use (49443) unless another
 * is given. People type "192.168.178.1", "fritz.box" or the address of its web page; all of those mean the same box.
 *
 * @param {string | undefined} value
 * @param {string[]} problems
 */
export function validateFritzUrl(value, problems) {
  if (value === undefined) return undefined;

  const typed = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  let url;
  try {
    url = new URL(typed);
  } catch {
    problems.push(`FRITZBOX_URL "${value.slice(0, 80)}" is not an address. Use something like https://192.168.178.1`);
    return undefined;
  }

  if (url.username || url.password) {
    problems.push('Do not put a user name or password in FRITZBOX_URL. Use FRITZBOX_USERNAME and FRITZBOX_PASSWORD.');
    return undefined;
  }

  // The sign-in goes to this address, so it is https and nothing else (plain http only to this computer, for tests and
  // tunnels). The FRITZ!Box answers apps on https.
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname) && url.port) return url.origin;
  if (url.protocol === 'http:') url = new URL(`https://${url.host}`);
  if (url.protocol !== 'https:') {
    problems.push('FRITZBOX_URL must be the FRITZ!Box\'s address, for example https://192.168.178.1.');
    return undefined;
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search) {
    problems.push('FRITZBOX_URL is only the address, for example https://192.168.178.1, without a page after it.');
    return undefined;
  }

  // Its web page (443, or 80 typed as http) is not where apps go.
  if (url.port === '' || url.port === '443' || url.port === '80') url.port = String(TR064_PORT);
  return url.origin;
}

/**
 * @param {string | undefined} value
 * @param {string[]} problems
 */
function parseFingerprint(value, problems) {
  if (value === undefined) return null;

  const hex = value.replace(/[:\s]/g, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    problems.push('FRITZBOX_TLS_FINGERPRINT must be the certificate\'s SHA-256 fingerprint: 64 hexadecimal characters, with or without colons.');
    return null;
  }

  return /** @type {RegExpMatchArray} */ (hex.toUpperCase().match(/.{2}/g)).join(':');
}

/**
 * @param {string | undefined} value
 * @param {string} name
 * @param {string[]} problems
 */
function parseBool(value, name, problems) {
  if (value === undefined) return false;

  const text = value.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;

  problems.push(`${name} must be true or false.`);
  return false;
}

/**
 * @param {string | undefined} value
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @param {string[]} problems
 */
function parseInteger(value, name, min, max, problems) {
  const number = Number(value);
  if (!/^\d+$/.test(value ?? '') || number < min || number > max) {
    problems.push(`${name} must be a whole number from ${min} to ${max}.`);
    return min;
  }
  return number;
}
