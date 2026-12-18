import { isSQLCipher, open } from '@op-engineering/op-sqlite';
import * as Keychain from 'react-native-keychain';
import { Buffer } from 'buffer';
import type { Network, Purpose } from '@beignet/sdk';
import type { DurableVolume } from '@beignet/sdk/portable';
import { secureRandomBytes } from './random.js';
import { NativeSqliteDatabase } from './sqlite.js';

const active = new Set<string>();

export function checkNamespace(namespace: string) {
  if (typeof namespace !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(namespace))
    throw new Error('Use a stable lowercase device namespace of 1 to 64 letters, numbers, dots, underscores or hyphens.');
}

function vaultName(namespace: string, network: Network) {
  checkNamespace(namespace);
  if (!['mainnet', 'testnet', 'regtest'].includes(network))
    throw new Error('Unknown Bitcoin network.');
  return `beignet.sdk.v1.${namespace}.${network}`;
}

function fileName(vault: string, path: string) {
  if (!path || path === ':memory:' || path.includes('\0'))
    throw new Error('A persistent database path is required.');
  const name = `${vault}.${Buffer.from(path).toString('hex')}.sqlite`;
  if (name.length > 240) throw new Error('Wallet database path is too long.');
  return name;
}

function encryptedDatabase(name: string, encryptionKey: string, failOnCreate: boolean) {
  const db = open({ name, encryptionKey, failOnCreate });
  try {
    const version = db.executeSync('PRAGMA cipher_version').rows[0];
    if (!version || !Object.values(version)[0])
      throw new Error('SQLCipher is unavailable.');
    // Force key verification before performing any writes.
    db.executeSync('SELECT count(*) FROM sqlite_master');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function encryptedVolume(files: NativeSqliteDatabase): DurableVolume {
  const get = files.prepare('SELECT content FROM files WHERE path = ?');
  const put = files.prepare(
    'INSERT INTO files(path, content) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET content = excluded.content',
  );
  const remove = files.prepare('DELETE FROM files WHERE path = ?');
  return {
    read(path) {
      const row = get.get(path);
      if (!row) return null;
      const value = row.content;
      if (value instanceof ArrayBuffer) return new Uint8Array(value).slice();
      if (ArrayBuffer.isView(value))
        return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
      throw new Error('Wallet storage returned invalid binary data.');
    },
    write(path, bytes) { put.run(path, bytes); },
    remove(path) { remove.run(path); },
    rename(from, to) {
      if (from === to) return;
      files.transaction(() => {
        const row = get.get(from);
        if (!row) throw new Error('The wallet file to rename does not exist.');
        put.run(to, row.content);
        remove.run(from);
      })();
    },
    list(prefix = '') {
      return files.prepare('SELECT path FROM files ORDER BY path').all()
        .map(row => String(row.path)).filter(path => path.startsWith(prefix));
    },
  };
}

/** Lock the vault across JS realms before looking up or provisioning its key. */
export async function openVault(namespace: string, network: Network, purpose: Purpose) {
  const vault = vaultName(namespace, network);
  if (!isSQLCipher()) throw new Error('Enable SQLCipher in the native build first.');
  if (active.has(vault)) throw new Error('The wallet is already open.');
  const lease = open({ name: vault + '.lease.sqlite' });
  try {
    lease.executeSync('PRAGMA busy_timeout = 0');
    lease.executeSync('BEGIN EXCLUSIVE');
  } catch {
    lease.close();
    throw new Error('The wallet is already open in another runtime.');
  }
  active.add(vault);
  const databases = new Map<string, NativeSqliteDatabase>();
  let closed = false;
  const close = () => {
    if (closed) return;
    // Keep ownership if any close fails. The caller can retry shutdown.
    for (const db of [...databases.values()]) db.close();
    lease.close(); // Releases the uncommitted exclusive transaction.
    active.delete(vault);
    closed = true;
  };

  try {
    const service = vault + '.key';
    const credential = await Keychain.getGenericPassword({ service });
    if (!credential && purpose === 'list') {
      close();
      return null;
    }
    if (!credential && purpose !== 'create' && purpose !== 'restore')
      throw new Error('No saved wallet key is available for this network.');
    const key = credential ? credential.password : Buffer.from(secureRandomBytes(32)).toString('hex');
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('The device wallet key is invalid.');

    function openDatabase(path: string, existing: boolean, verified?: ReturnType<typeof open>) {
      if (closed) throw new Error('The wallet vault is closed.');
      const name = fileName(vault, path);
      if (databases.has(name)) throw new Error('The wallet database is already open.');
      const native = verified ?? encryptedDatabase(name, key, existing);
      let db: NativeSqliteDatabase;
      try {
        db = new NativeSqliteDatabase(native);
      } catch (error) {
        native.close();
        throw error;
      }
      const closeDb = db.close.bind(db);
      db.close = () => {
        closeDb();
        if (databases.get(name) === db) databases.delete(name);
      };
      databases.set(name, db);
      return db;
    }

    const verified = encryptedDatabase(fileName(vault, 'device-volume'), key, !!credential);
    if (!credential) {
      // Save the key before initializing the encrypted schema. A rejected
      // Keychain write must leave the unused database empty and retryable.
      try {
        const stored = await Keychain.setGenericPassword('wallet', key, {
          service,
          accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        });
        if (!stored) throw new Error('The device could not protect the wallet key.');
      } catch (error) {
        verified.close();
        throw error;
      }
    }
    const files = openDatabase('device-volume', !!credential, verified);
    if (!files.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get()
        && (purpose === 'create' || purpose === 'restore'))
      files.transaction(() => {
        files.exec('CREATE TABLE files (path TEXT PRIMARY KEY, content BLOB NOT NULL)');
        files.exec('CREATE TABLE databases (path TEXT PRIMARY KEY)');
      })();
    const volume = encryptedVolume(files);
    const registry = files.prepare("SELECT 1 FROM files WHERE path = '/wallet/registry.json'").get();
    if (!registry && (purpose === 'open' || files.prepare('SELECT 1 FROM databases LIMIT 1').get()))
      throw new Error('The wallet registry is missing. No replacement was created.');

    return {
      volume,
      databaseFactory(path: string) {
        // Refuse to recreate missing channel state after a successful first open.
        const exists = files.prepare('SELECT 1 FROM databases WHERE path = ?').get(path);
        const db = openDatabase(path, !!exists);
        if (!exists) files.prepare('INSERT INTO databases(path) VALUES (?)').run(path);
        return db;
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
