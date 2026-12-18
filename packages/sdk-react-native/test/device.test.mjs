import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

// Use SQLite in memory for SQL semantics. Cipher checks and native modules
// are simulated. The portable engine and SDK come from their built packages.
const dbs = new Map();
const keys = new Map();
const state = new EventEmitter();
const c = globalThis.deviceTest = {
  cipher: true,
  failClose: false,
  random: true,
  app: {
    currentState: 'active',
    addEventListener(event, listener) {
      state.on(event, listener);
      return { remove: () => state.off(event, listener) };
    },
  },
  socket(options) {
    c.connection = Object.assign(new EventEmitter(), { options, destroy() {} });
    return c.connection;
  },
  getRandomBase64: n => c.random ? randomBytes(n).toString('base64') : '',
  keys,
  open({ name, encryptionKey, failOnCreate }) {
    if (name.endsWith('.lease.sqlite')) {
      assert.equal(encryptionKey, undefined);
      const db = new DatabaseSync(':memory:');
      return { executeSync: sql => db.exec(sql), close: () => db.close() };
    }
    assert.match(encryptionKey, /^[0-9a-f]{64}$/);
    if (!dbs.has(name)) {
      if (failOnCreate) throw new Error('Database missing');
      dbs.set(name, { db: new DatabaseSync(':memory:'), encryptionKey });
    }
    const entry = dbs.get(name);
    if (entry.encryptionKey !== encryptionKey) throw new Error('Wrong key');
    if (entry.open) throw new Error('Database still open');
    entry.open = true;
    return {
      close() { entry.open = false; },
      executeSync(sql, values = []) {
        assert.equal(entry.open, true);
        if (sql === 'PRAGMA cipher_version') return { rows: [{ cipher_version: 'fixture' }] };
        const stmt = entry.db.prepare(sql);
        if (stmt.columns().length) return { rows: stmt.all(...values), rowsAffected: 0 };
        const result = stmt.run(...values);
        return { rows: [], rowsAffected: result.changes, insertId: result.lastInsertRowid };
      },
    };
  },
};

const mocks = {
  'react-native': `
    export const AppState = globalThis.deviceTest.app;
    export const TurboModuleRegistry = { getEnforcing() { return globalThis.deviceTest; } };
  `,
  'react-native-url-polyfill': 'export function setupURLPolyfill() {}',
  'react-native-tcp-socket': `
    const createConnection = globalThis.deviceTest.socket;
    export default { createConnection, connectTLS: createConnection };
  `,
  'react-native-keychain': `
    const {keys} = globalThis.deviceTest;
    export const ACCESSIBLE = { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device' };
    export const getGenericPassword = async ({service}) => keys.get(service) || false;
    export const setGenericPassword = async (username, password, {service, accessible}) => {
      if (accessible !== 'device') throw Error('wrong keychain policy');
      keys.set(service, {username, password});
      return {service};
    };
    export const resetGenericPassword = async ({service}) => keys.delete(service);
  `,
  '@op-engineering/op-sqlite': `
    export const open = globalThis.deviceTest.open;
    export const isSQLCipher = () => globalThis.deviceTest.cipher;
  `,
  '@beignet/sdk/portable': `
    import { createPortableRuntime as create } from "${new URL('../../sdk/dist/portable.js', import.meta.url)}";
    export async function createPortableRuntime(options) {
      const runtime = await create(options);
      return { ...runtime, async close() {
        if (globalThis.deviceTest.failClose) throw Error('Still writing');
        await runtime.close();
      }};
    }
  `,
};
registerHooks({
  resolve(name, context, next) {
    if (name === '@beignet/sdk')
      return { shortCircuit: true, url: new URL('../../sdk/dist/index.js', import.meta.url).href };
    if (Object.hasOwn(mocks, name))
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mocks[name]) };
    return next(name, context);
  },
});

const { device, deviceStores, bindAppState } = await import('../dist/index.js');
const { nativeSocketFactory } = await import('../dist/network.js');
const { openVault } = await import('../dist/storage.js');
const { createWalletApp } = await import('@beignet/sdk');
const electrum = { host: '127.0.0.1', port: 60001, tls: false };
const namespace = 'org.example.regtest';

test('list, missing-wallet open and missing native modules cannot provision a wallet', async () => {
  assert.throws(() => device({ namespace: '../wallet', electrum }), /namespace/);
  const adapter = device({ namespace, electrum });
  const app = createWalletApp({ adapter, network: 'regtest' });
  assert.deepEqual(await app.list(), []);
  await assert.rejects(app.open({ id: 'missing' }), /No saved wallet key/);
  c.cipher = false;
  await assert.rejects(adapter.connect('regtest', 'create'), /SQLCipher/);
  c.cipher = true;
  c.random = false;
  await assert.rejects(adapter.connect('regtest', 'create'), /randomness/);
  c.random = true;
  assert.equal(dbs.size, 0);
  assert.equal(keys.size, 0);
});

test('SQLite volume rename, binary reads, nested rollback and separate vaults', async () => {
  const vault = await openVault(namespace, 'testnet', 'create');
  const { volume } = vault;
  volume.write('one', Uint8Array.of(2, 3, 5));
  volume.rename('one', 'two');
  assert.equal(volume.read('one'), null);
  assert.deepEqual([...volume.read('two')], [2, 3, 5]);
  assert.deepEqual(volume.list('tw'), ['two']);
  const db = vault.databaseFactory('/wallet/testnet.db');
  db.exec('CREATE TABLE entries (x INTEGER)');
  db.transaction(() => {
    db.prepare('INSERT INTO entries VALUES (?)').run(1);
    assert.throws(db.transaction(() => {
      db.prepare('INSERT INTO entries VALUES (?)').run(2);
      throw new Error('rollback inner');
    }), /rollback inner/);
  })();
  assert.deepEqual(db.prepare('SELECT x FROM entries').all().map(r => r.x), [1]);
  assert.throws(() => db.pragma('synchronous = OFF'), /FULL/);
  volume.write('/wallet/registry.json', Uint8Array.of(1));
  vault.close();
  const reopened = await openVault(namespace, 'testnet', 'open');
  assert.deepEqual([...reopened.volume.read('two')], [2, 3, 5]);
  reopened.close();
  assert.equal(await openVault(namespace, 'regtest', 'list'), null);
  assert.equal(await openVault('org.example.other', 'testnet', 'list'), null);
  const channelDb = [...dbs.keys()].find(k => k.endsWith(Buffer.from('/wallet/testnet.db').toString('hex') + '.sqlite'));
  dbs.delete(channelDb);
  const missing = await openVault(namespace, 'testnet', 'open');
  assert.throws(() => missing.databaseFactory('/wallet/testnet.db'), /Database missing/);
  missing.close();
});

test('the real portable runtime retains its lease across a failed close and rejects network mismatch', async () => {
  const adapter = device({ namespace, electrum });
  const connection = await adapter.connect('regtest', 'create');
  const { client } = connection;
  assert.equal((await client.getConfig()).lfbwAvailable, true);
  assert.deepEqual(await client.listWallets(), []);
  await assert.rejects(client.createWallet({ network: 'mainnet' }), { code: 'INVALID_NETWORK' });
  await assert.rejects(client.createWallet({ network: 'regtest', primaryUri: '02' + 'a'.repeat(64) + '@' + 'b'.repeat(56) + '.onion:9735' }), { code: 'TOR_UNAVAILABLE' });
  assert.deepEqual(await client.listWallets(), []);
  c.failClose = true;
  await assert.rejects(connection.close(), /Still writing/);
  await assert.rejects(adapter.connect('regtest', 'list'), /already open/);
  c.failClose = false;
  await connection.close();
  const listed = await adapter.connect('regtest', 'list');
  assert.deepEqual(await listed.client.listWallets(), []);
  await listed.close();
});

test('the native transport waits for TLS verification and refuses onion names', () => {
  assert.throws(() => nativeSocketFactory({ ...electrum, host: 'node.onion.' }), /Tor-capable/);
  const socket = nativeSocketFactory({ ...electrum, tls: true });
  assert.equal(c.connection.options.tlsCheckValidity, true);
  let connected = 0;
  socket.on('connect', () => connected++);
  c.connection.emit('connect');
  assert.equal(connected, 0);
  c.connection.emit('secureConnect');
  assert.equal(connected, 1);
  socket.destroy();
});

test('an unfunded regtest wallet remains recoverable after startup without a network', async () => {
  const profile = 'org.example.disconnected';
  const app = createWalletApp({
    adapter: device({
      namespace: profile, electrum,
      socketFactory: () => { throw new Error('Offline test'); },
    }),
    network: 'regtest', pollIntervalMs: 0, ...deviceStores(profile),
  });
  const wallet = await app.create({
    name: 'Disconnected regtest',
    primaryUri: '025501f56b72e7b999443b836ae1bff4c6fff514943d3f6677302a9189949bd99c@127.0.0.1:9735',
    trustPrimary: true,
  });
  try {
    assert.equal(wallet.backupPending, true);
    assert.equal(wallet.getState().network, 'regtest');
    assert.equal('mnemonic' in wallet.getState(), false);
    assert.equal(wallet.getState().phase, 'offline');
    await wallet.lock();
    assert.deepEqual(await app.resume(), { status: 'locked', id: wallet.id });
    const wallets = await app.list();
    assert.equal(wallets.length, 1);
    assert.equal(wallets[0].id, wallet.id);
    assert.equal('mnemonic' in wallets[0], false);
    const reopened = await app.open({ id: wallet.id });
    assert.equal(reopened.id, wallet.id);
    assert.equal(reopened.backupPending, true);
  } finally {
    await app.close();
  }
});

test('device stores preserve offline identity, separate scopes and forward app transitions', async () => {
  const { sessionStore, offlineStore } = deviceStores(namespace);
  await sessionStore.save('key', 'saved');
  assert.equal(await sessionStore.load('key'), 'saved');
  const draft = { id: 'a'.repeat(32), mode: 'offline', amountSats: 5000, description: 'note' };
  await offlineStore.save('key', draft);
  assert.deepEqual(await deviceStores(namespace).offlineStore.load('key'), draft);
  assert.equal(await deviceStores('other').offlineStore.load('key'), null);
  assert.equal(await offlineStore.load('other'), null);
  await offlineStore.clear('key');
  assert.equal(await offlineStore.load('key'), null);
  const seen = [];
  const off = bindAppState({ setBackgrounded: v => seen.push(v) });
  state.emit('change', 'background');
  state.emit('change', 'active');
  off();
  state.emit('change', 'background');
  assert.deepEqual(seen, [false, true, false]);
});
