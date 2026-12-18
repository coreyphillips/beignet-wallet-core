import { AppState } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { Buffer } from 'buffer';
import { setupURLPolyfill } from 'react-native-url-polyfill';
import { embedded, parsePrimaryUri, WalletError } from '@beignet/sdk';
import type {
  ActivityStore, ElectrumServer, EmbeddedRuntime, Network, OfflineDraftStore,
  SessionStore, WalletAdapter, WalletApp,
} from '@beignet/sdk';
import type {
  DurableVolume, PortableRuntime, PortableRuntimeOptions,
} from '@beignet/sdk/portable';
import { assertEndpoint, nativeSocketFactory } from './network.js';
import { installNativeCrypto } from './random.js';
import { checkNamespace, openVault } from './storage.js';

export interface DeviceOptions {
  /** Stable public storage prefix unique to your app and wallet profile. */
  namespace: string;
  electrum: ElectrumServer | ((network: Network) => ElectrumServer);
  /** Supply a transport for onion destinations, or a fixed upstream relay. */
  socketFactory?: PortableRuntimeOptions['socketFactory'];
  preparePrimaryDial?: PortableRuntimeOptions['preparePrimaryDial'];
  iroh?: PortableRuntimeOptions['iroh'];
  /** Defaults to an activity ledger inside this wallet's encrypted volume. */
  store?: ActivityStore;
}

function activityStore(volume: DurableVolume): ActivityStore {
  const filename = (id: string) => '/sdk/activity/' + encodeURIComponent(id);
  return {
    load(id) {
      const bytes = volume.read(filename(id));
      return bytes === null ? null : JSON.parse(Buffer.from(bytes).toString('utf8'));
    },
    save(id, rows) {
      volume.write(filename(id), Buffer.from(JSON.stringify(rows)));
    },
  };
}

/** One encrypted vault and independent seed per namespace and network. */
export function device(options: DeviceOptions): WalletAdapter {
  const { namespace, electrum, socketFactory, preparePrimaryDial, iroh, store } = options;
  checkNamespace(namespace);
  return {
    namespace,
    mode: 'embedded',
    async connect(network, purpose) {
      const endpoint = { ...(typeof electrum === 'function' ? electrum(network) : electrum) };
      assertEndpoint(endpoint, !socketFactory);
      installNativeCrypto();
      setupURLPolyfill();
      const { createPortableRuntime } = await import('@beignet/sdk/portable');
      const vault = await openVault(namespace, network, purpose);
      if (vault === null) {
        // Listing a device with no key must never create a key or a wallet.
        return embedded({ namespace, openRuntime: () => ({
          close() {},
          request({ method, path }) {
            if (method === 'GET' && path === '/api/wallets') return [];
            throw new WalletError('This vault is empty.', 'NO_WALLET');
          },
        }) }).connect(network, purpose);
      }
      let engine: PortableRuntime;
      try {
        engine = await createPortableRuntime({
          databaseFactory: vault.databaseFactory,
          volume: vault.volume,
          electrum: endpoint,
          socketFactory: socketFactory ?? nativeSocketFactory,
          preparePrimaryDial,
          iroh,
        });
      } catch (error) {
        vault.close();
        throw error;
      }
      const runtime: EmbeddedRuntime = {
        request(command) {
          const { path, method } = command;
          const body = command.body as {
            network?: Network;
            electrum?: ElectrumServer;
            lfbw?: { primaryUri?: string; primaryFallbackUri?: string };
            host?: string;
            fallbackUri?: string;
          } | undefined;
          if (method === 'POST' && (path === '/api/wallets' || path === '/api/wallets/import')) {
            if (body?.network !== network) throw new WalletError('Select the vault network first.', 'INVALID_NETWORK');
            const server = body.electrum;
            if (server && (server.host !== endpoint.host || server.port !== endpoint.port || server.tls !== endpoint.tls))
              throw new WalletError('Use the Electrum server configured on the device.', 'INVALID_ELECTRUM');
          }
          if (!socketFactory && body && (body.lfbw || path.endsWith('/primaries/add'))) {
            const host = body.lfbw?.primaryUri ? parsePrimaryUri(body.lfbw.primaryUri).host : body.host;
            if (body.fallbackUri || body.lfbw?.primaryFallbackUri || (host && /\.onion\.*$/i.test(host)))
              throw new WalletError('Supply a Tor-capable socketFactory for this primary.', 'TOR_UNAVAILABLE');
          }
          return engine.request(command);
        },
        setAppBackgrounded: value => engine.setAppBackgrounded(value),
        async close() {
          await engine.close();
          vault.close();
        },
      };
      return embedded({ namespace, store: store ?? activityStore(vault.volume), openRuntime: () => runtime })
        .connect(network, purpose);
    },
  };
}

/** Device-only persistence for selected wallet, backup flags and outstanding offline requests. */
export function deviceStores(namespace: string): { sessionStore: SessionStore; offlineStore: OfflineDraftStore } {
  checkNamespace(namespace);
  const service = (kind: string, key: string) =>
    `beignet.sdk.v1.${namespace}.${kind}.${Buffer.from(key).toString('base64')}`;
  async function load(name: string) {
    const item = await Keychain.getGenericPassword({ service: name });
    return item ? item.password : null;
  }
  async function save(name: string, value: string) {
    const stored = await Keychain.setGenericPassword('wallet', value, {
      service: name, accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    if (!stored) throw new Error('The wallet setting could not be saved.');
  }
  return {
    sessionStore: {
      load: key => load(service('session', key)),
      save: (key, value) => save(service('session', key), value),
    },
    offlineStore: {
      async load(key) {
        const raw = await load(service('offline', key));
        if (raw === null) return null;
        const value = JSON.parse(raw);
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new Error('The saved offline request is invalid.');
        return value;
      },
      save: (key, value) => save(service('offline', key), JSON.stringify(value)),
      async clear(key) {
        if (!await Keychain.resetGenericPassword({ service: service('offline', key) }))
          throw new Error('The saved offline request could not be removed.');
      },
    },
  };
}

/** Call once while the wallet app is mounted. Returns the listener cleanup function. */
export function bindAppState(app: WalletApp) {
  const apply = (state: typeof AppState.currentState) => {
    if (state === 'background' || state === 'active') app.setBackgrounded(state === 'background');
  };
  const subscription = AppState.addEventListener('change', apply);
  apply(AppState.currentState);
  return () => subscription.remove();
}
