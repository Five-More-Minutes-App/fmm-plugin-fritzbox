// A stand-in for a FRITZ!Box, for tests: TR-064 over HTTP or, with `tls`, HTTPS using the throwaway certificate in
// test/fixtures. It answers the way the real one does where the plugin depends on it: the description file, digest
// authentication with a nonce that can go stale, the device list behind a session id, the lookups by MAC and by
// address, the per-device internet block (by address), and SOAP faults with TR-064 error codes.

import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

export const FIXTURE_FINGERPRINT = 'AD:E7:84:03:22:C3:13:5C:14:1A:B5:8D:20:C1:98:86:63:66:EA:4B:CB:84:A0:41:8B:93:51:6C:9C:62:82:94';
export const FIXTURE_CERT = fixture('test-cert.pem').toString('utf8');

export const IPAD = 'aa:bb:cc:00:00:01';
export const PHONE = 'aa:bb:cc:00:00:02';
export const TV = 'aa:bb:cc:00:00:03';

export const defaultClients = () => [
  { mac: IPAD, name: "Elliot's iPad", ip: '192.168.178.21', wired: false },
  { mac: PHONE, name: 'elliots-phone', ip: '192.168.178.22', wired: false },
  { mac: TV, name: 'Living room TV', ip: '192.168.178.23', wired: true },
];

const HOSTS = 'urn:dslforum-org:service:Hosts:1';
const FILTER = 'urn:dslforum-org:service:X_AVM-DE_HostFilter:1';
const REALM = 'F!Box SOAP-Auth';
const md5 = (text) => createHash('md5').update(text).digest('hex');
const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * @param {{ username?: string, password?: string, clients?: any[], tls?: boolean, hostFilter?: boolean }} [options]
 */
export async function startFritzBox({ username = 'fmm', password = 'a-good-password', clients = defaultClients(), tls = false, hostFilter = true } = {}) {
  let nonce = randomBytes(8).toString('hex').toUpperCase();
  const sid = randomBytes(8).toString('hex');

  const world = {
    /** @type {Map<string, any>} */
    clients: new Map(clients.map((c) => [c.mac, { blocked: false, online: true, ...c }])),
    /** @type {Array<{ method: string, path: string, action?: string, args?: Record<string, string> }>} */
    calls: [],
    /** Requests that carried a correct sign-in. */
    logins: 0,
    failNext: 0,
    dropNext: 0,
    /** A FRITZ!Box with "FRITZ!Box settings" right taken away answers 606. */
    noRights: false,
    /** Makes the nonce stale, the way the FRITZ!Box does after a while. */
    expire() { nonce = randomBytes(8).toString('hex').toUpperCase(); },
    blockedMacs: () => [...world.clients.values()].filter((c) => c.blocked).map((c) => c.mac).sort(),
  };

  const soap = (response, status, inner) => {
    response.writeHead(status, { 'content-type': 'text/xml; charset="utf-8"' });
    response.end(`<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${inner}</s:Body></s:Envelope>`);
  };
  const ok = (response, service, action, out = {}) => soap(response, 200,
    `<u:${action}Response xmlns:u="${service}">${Object.entries(out).map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('')}</u:${action}Response>`);
  const fault = (response, code) => soap(response, 500,
    `<s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:dslforum-org:control-1-0"><errorCode>${code}</errorCode><errorDescription>x</errorDescription></UPnPError></detail></s:Fault>`);

  const signedIn = (request) => {
    const header = request.headers.authorization ?? '';
    if (!header.startsWith('Digest ')) return false;
    const f = Object.fromEntries([...header.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map(([, k, q, b]) => [k, q ?? b]));
    if (f.username !== username || f.realm !== REALM || f.nonce !== nonce || f.uri !== request.url || f.qop !== 'auth') return false;
    const ha1 = md5(`${username}:${REALM}:${password}`);
    const ha2 = md5(`${request.method}:${request.url}`);
    return f.response === md5(`${ha1}:${nonce}:${f.nc}:${f.cnonce}:auth:${ha2}`);
  };

  // The device holding the address now: a connected one before one that only remembers it.
  const byIp = (ip) => [...world.clients.values()].filter((c) => c.ip === ip).sort((a, b) => Number(b.online) - Number(a.online))[0];

  const handler = async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');

    if (world.dropNext > 0) {
      world.dropNext -= 1;
      return request.socket.destroy();
    }

    if (request.method === 'GET' && url.pathname === '/tr64desc.xml') {
      world.calls.push({ method: 'GET', path: url.pathname });
      response.writeHead(200, { 'content-type': 'text/xml' });
      return response.end(`<?xml version="1.0"?><root xmlns="urn:dslforum-org:device-1-0"><device><serviceList>
        <service><serviceType>urn:dslforum-org:service:DeviceInfo:1</serviceType><controlURL>/upnp/control/deviceinfo</controlURL></service>
        <service><serviceType>${HOSTS}</serviceType><controlURL>/upnp/control/hosts</controlURL></service>
        ${hostFilter ? `<service><serviceType>${FILTER}</serviceType><controlURL>/upnp/control/x_hostfilter</controlURL></service>` : ''}
      </serviceList></device></root>`);
    }

    if (request.method === 'GET' && url.pathname === '/devicehostlist.lua') {
      world.calls.push({ method: 'GET', path: url.pathname });
      if (url.searchParams.get('sid') !== sid) { response.writeHead(403); return response.end(); }
      response.writeHead(200, { 'content-type': 'text/xml' });
      return response.end(`<List>${[...world.clients.values()].map((c, i) => `<Item><Index>${i + 1}</Index><IPAddress>${esc(c.ip ?? '')}</IPAddress>`
        + `<MACAddress>${c.mac.toUpperCase()}</MACAddress><Active>${c.online ? 1 : 0}</Active><HostName>${esc(c.name ?? '')}</HostName>`
        + `<InterfaceType>${c.wired ? 'Ethernet' : '802.11'}</InterfaceType><X_AVM-DE_Disallow>${c.blocked ? 1 : 0}</X_AVM-DE_Disallow>`
        + `<X_AVM-DE_WANAccess>${c.blocked ? 'denied' : 'granted'}</X_AVM-DE_WANAccess></Item>`).join('')}</List>`);
    }

    if (request.method !== 'POST' || !url.pathname.startsWith('/upnp/control/')) {
      response.writeHead(404);
      return response.end();
    }

    const [service, action] = String(request.headers.soapaction ?? '').replace(/"/g, '').split('#');
    const args = Object.fromEntries([...text.matchAll(/<(New[A-Za-z0-9_-]+)>([^<]*)<\/\1>/g)].map(([, k, v]) => [k, v]));
    world.calls.push({ method: 'POST', path: url.pathname, action, args });

    if (!signedIn(request)) {
      response.writeHead(401, { 'www-authenticate': `Digest realm="${REALM}", nonce="${nonce}", algorithm=MD5, qop="auth"` });
      return response.end();
    }
    world.logins += 1;

    if (world.failNext > 0) { world.failNext -= 1; return fault(response, 820); }

    if (url.pathname === '/upnp/control/hosts' && service === HOSTS) {
      if (action === 'X_AVM-DE_GetHostListPath') return ok(response, service, action, { 'NewX_AVM-DE_HostListPath': `/devicehostlist.lua?sid=${sid}` });
      if (action === 'GetSpecificHostEntry') {
        const client = world.clients.get(String(args.NewMACAddress).toLowerCase());
        if (!client) return fault(response, 714);
        return ok(response, service, action, { NewIPAddress: client.ip ?? '', NewActive: client.online ? '1' : '0', NewHostName: client.name ?? '' });
      }
      if (action === 'X_AVM-DE_GetSpecificHostEntryByIP') {
        const client = byIp(args.NewIPAddress);
        if (!client) return fault(response, 714);
        return ok(response, service, action, { NewMACAddress: client.mac.toUpperCase(), NewActive: client.online ? '1' : '0' });
      }
    }

    if (url.pathname === '/upnp/control/x_hostfilter' && service === FILTER && hostFilter) {
      if (world.noRights) return fault(response, 606);
      const client = byIp(args.NewIPv4Address);
      if (action === 'GetWANAccessByIP') {
        if (!client) return fault(response, 714);
        return ok(response, service, action, { NewDisallow: client.blocked ? '1' : '0', NewWANAccess: client.blocked ? 'denied' : 'granted' });
      }
      if (action === 'DisallowWANAccessByIP') {
        if (!client) return fault(response, 714);
        if (args.NewDisallow !== '0' && args.NewDisallow !== '1') return fault(response, 402);
        client.blocked = args.NewDisallow === '1';
        return ok(response, service, action);
      }
    }

    return fault(response, 401);
  };

  const server = tls
    ? createHttps({ key: fixture('test-key.pem'), cert: fixture('test-cert.pem') }, handler)
    : createHttp(handler);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    url: `${tls ? 'https' : 'http'}://127.0.0.1:${port}`,
    username,
    password,
    world,
    close: () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); },
  };
}
