import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FritzBox, FritzError } from '../src/fritzbox.js';
import { FIXTURE_FINGERPRINT, IPAD, PHONE, TV, startFritzBox } from './mock-fritzbox.js';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function setup(options = {}, clientOptions = {}) {
  const box = await startFritzBox(options);
  cleanups.push(() => box.close());
  const fritz = new FritzBox({ url: box.url, username: box.username, password: box.password, timeoutMs: 2000, ...clientOptions });
  return { box, fritz };
}

const actions = (box) => box.world.calls.filter((c) => c.action).map((c) => c.action);

describe('the FRITZ!Box client', () => {
  it('lists the devices the FRITZ!Box knows, with their names and what is blocked', async () => {
    const { box, fritz } = await setup();
    box.world.clients.get(TV).blocked = true;
    box.world.clients.get(PHONE).online = false;

    const clients = await fritz.clients();

    assert.deepEqual(clients.map((c) => [c.mac, c.name, c.ip, c.online, c.blocked, c.wired]), [
      [IPAD, "Elliot's iPad", '192.168.178.21', true, false, false],
      [TV, 'Living room TV', '192.168.178.23', true, true, true],
      [PHONE, 'elliots-phone', '192.168.178.22', false, false, false],
    ]);
  });

  it('reads names the way the FRITZ!Box escapes them, and keeps control characters out', async () => {
    const { fritz } = await setup({ clients: [{ mac: IPAD, name: 'Tom & Jerry <TV>\u0007', ip: '192.168.178.30' }] });
    assert.equal((await fritz.clients())[0].name, 'Tom & Jerry <TV>');
  });

  it('blocks and unblocks a device by asking which address it has, and changes only that', async () => {
    const { box, fritz } = await setup();

    await fritz.block(IPAD);
    assert.deepEqual(box.world.blockedMacs(), [IPAD]);
    assert.deepEqual((await fritz.blocked([IPAD, PHONE])), new Map([[IPAD, true], [PHONE, false]]));

    await fritz.unblock(IPAD);
    assert.deepEqual(box.world.blockedMacs(), []);

    const sent = box.world.calls.filter((c) => c.action === 'DisallowWANAccessByIP').map((c) => c.args);
    assert.deepEqual(sent, [
      { NewIPv4Address: '192.168.178.21', NewDisallow: '1' },
      { NewIPv4Address: '192.168.178.21', NewDisallow: '0' },
    ]);
    // Only the actions it was made for, nothing else.
    for (const action of actions(box)) {
      assert.ok(['X_AVM-DE_GetHostListPath', 'GetSpecificHostEntry', 'X_AVM-DE_GetSpecificHostEntryByIP', 'DisallowWANAccessByIP'].includes(action), action);
    }
  });

  it('does not block an address the FRITZ!Box has since given to another device', async () => {
    const { box, fritz } = await setup();
    // The iPad left; its address went to the phone, and the FRITZ!Box still remembers the iPad's old one.
    box.world.clients.get(IPAD).online = false;
    box.world.clients.get(PHONE).ip = '192.168.178.21';

    await assert.rejects(fritz.block(IPAD), (e) => e instanceof FritzError && e.kind === 'not-possible' && /another device/.test(e.message));
    assert.deepEqual(box.world.blockedMacs(), []);
  });

  it('cannot block a device that has no address yet, and says it will try again', async () => {
    const { box, fritz } = await setup();
    box.world.clients.get(IPAD).ip = '';
    await assert.rejects(fritz.block(IPAD), (e) => e instanceof FritzError && e.kind === 'not-possible' && /tried again/.test(e.message));
  });

  it('has nothing to undo for a device the FRITZ!Box has forgotten, but will not pretend to block one', async () => {
    const { fritz } = await setup();
    const gone = 'aa:bb:cc:00:00:99';
    await fritz.unblock(gone);
    await assert.rejects(fritz.block(gone), (e) => e instanceof FritzError && e.code === '714');
  });

  it('sends nothing for something that is not a device address', async () => {
    const { box, fritz } = await setup();
    for (const bad of ['', 'ff:ff:ff:ff:ff:ff', '01:00:5e:00:00:01', 'aa:bb:cc:dd:ee', '<x/>']) {
      await assert.rejects(fritz.block(bad), TypeError);
    }
    assert.equal(box.world.calls.length, 0);
  });

  it('signs in with digest authentication, and signs in again when the FRITZ!Box changes its nonce', async () => {
    const { box, fritz } = await setup();
    await fritz.clients();
    box.world.expire();
    await fritz.block(PHONE);
    assert.deepEqual(box.world.blockedMacs(), [PHONE]);
  });

  it('says so when the password is wrong, without the password', async () => {
    const { fritz } = await setup({}, { password: 'not-the-password' });
    await assert.rejects(fritz.clients(), (e) => e instanceof FritzError && e.kind === 'auth' && !e.message.includes('not-the-password'));
  });

  it('says which right is missing when the user may not change settings', async () => {
    const { box, fritz } = await setup();
    box.world.noRights = true;
    await assert.rejects(fritz.check(), (e) => e instanceof FritzError && e.kind === 'auth' && /FRITZ!Box settings/.test(e.message));
  });

  it('says when the FRITZ!Box cannot block devices for apps', async () => {
    const { fritz } = await setup({ hostFilter: false });
    await assert.rejects(fritz.clients(), (e) => e instanceof FritzError && e.kind === 'not-possible' && /FRITZ!OS/.test(e.message));
  });

  it('checks the account can block, without blocking anything', async () => {
    const { box, fritz } = await setup();
    await fritz.check();
    assert.deepEqual(box.world.blockedMacs(), []);
    assert.ok(actions(box).includes('GetWANAccessByIP'));
  });

  it('talks to a pinned certificate, and to no other', async () => {
    const pinned = await setup({ tls: true }, { tls: { fingerprint: FIXTURE_FINGERPRINT } });
    assert.equal((await pinned.fritz.clients()).length, 3);

    const other = await setup({ tls: true }, { tls: { fingerprint: FIXTURE_FINGERPRINT.replace(/^AD/, '00') } });
    await assert.rejects(other.fritz.clients(), (e) => e instanceof FritzError && e.kind === 'tls');
    assert.equal(other.box.world.calls.length, 0, 'nothing was sent to the wrong certificate');
  });

  it('refuses a certificate it was not told to trust', async () => {
    const { box, fritz } = await setup({ tls: true });
    await assert.rejects(fritz.clients(), (e) => e instanceof FritzError && e.kind === 'tls');
    assert.equal(box.world.logins, 0);
  });
});
