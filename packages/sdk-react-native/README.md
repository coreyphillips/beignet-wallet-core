# @beignet/sdk-react-native

Use `device()` with `@beignet/sdk` to run one Lightning-first Bitcoin wallet on an iOS or Android device. The app supplies an Electrum endpoint and a primary Lightning node. The adapter opens the embedded engine, holds an exclusive SQLite lease, and stores wallet files, channel databases and activity in SQLCipher.

**Local alpha for disposable regtest wallets.** Native bindings, durable storage on a physical device, funded payments and recovery still need device qualification. Keep existing wallets in their original app. This package uses separate storage and has no migration or erase feature.

## Install in a React Native app

Use a native build with autolinking. Set the app's `package.json` field before building the native targets.

```json
{
  "op-sqlite": {
    "sqlcipher": true,
    "sqliteFlags": "-DSQLITE_DEFAULT_SYNCHRONOUS=2"
  }
}
```

Put the matching local tarballs alongside the app's `package.json`. Install both together with the native peers.

```sh
npm install ./beignet-sdk-0.1.0-alpha.1.tgz ./beignet-sdk-react-native-0.1.0-alpha.1.tgz \
  @op-engineering/op-sqlite@18.2.0 react-native-get-random-values@2 \
  react-native-keychain@10 react-native-tcp-socket@6.4.2
```

Install CocoaPods dependencies for iOS and rebuild the native app. The adapter checks the native random generator before importing the portable engine. It installs Buffer, a strict UTF-8 codec, URL support and native `crypto.getRandomValues` for Hermes. An unavailable random generator or a build without SQLCipher stops setup.

## Connect

This example assumes an Electrum server reachable from the device on the configured loopback port. Forward the port or change the address for your simulator or device. Use a primary URI for the same regtest chain, such as a compressed Lightning public key followed by `@host:port`.

```ts
import { createWalletApp } from "@beignet/sdk";
import { bindAppState, device, deviceStores } from "@beignet/sdk-react-native";

const namespace = "org.example.coffee";
const app = createWalletApp({
  network: "regtest",
  adapter: device({
    namespace,
    electrum: { host: "127.0.0.1", port: 60001, tls: false },
  }),
  ...deviceStores(namespace),
});

const unbind = bindAppState(app);
const result = await app.resume();

// Run from an explicit create action after the user accepts the primary.
async function create(primaryUri: string) {
  const wallet = await app.create({ name: "Coffee", primaryUri, trustPrimary: true });
  return wallet.getState();
}

async function shutdown() {
  unbind();
  await app.close();
}
```

- Handle `opened`, `locked`, `missing` and `needs-setup` separately. Use `app.list()` to check for existing wallets before offering creation. After app authentication, use `app.open({ id })` to open a selected wallet.
- Wallet creation can succeed while network setup fails. Keep the returned ID and use `wallet.retrySetup()` when connectivity returns. Show the recovery phrase only through `wallet.recovery.reveal(authenticate, display)` and acknowledge backup only after the user confirms it. The phrase alone cannot reproduce current Lightning channel state.
- `bindAppState` forwards foreground and background transitions to the current session. It does not implement authentication, automatic locking or background execution. Use `wallet.lock()` for an explicit lock. Always await closure before switching runtimes. A failed close keeps the lease held. Retry close before reopening.
- `deviceStores(namespace)` supplies Keychain-backed selection, backup flags and interrupted offline receive drafts. Omit it to keep selection in memory and disable offline requests. Offline receiving also requires a compatible primary and available capacity.
- Every namespace and network pair has a separate vault, key and independently generated seed. Choose a stable lowercase identifier of 1 to 64 characters, starting with a letter or digit. Dots, hyphens and underscores are allowed. Changing it selects different storage. Do not put credentials or private data in this identifier.
- For multiple networks, provide `electrum(network)` returning that network's server. The built-in socket factory uses native TCP or TLS with validity checking enabled. Direct peers and servers see the device's connection. Onion addresses require an injected Tor-capable `socketFactory`. Optional `preparePrimaryDial` and `iroh` use the portable runtime interfaces. Test reconnects on Android before deployment because the reference app uses a local socket cleanup patch.
- Use the SDK's quote and review flows. Present all fees and warnings, request confirmation, and inspect Activity after a pending or uncertain outcome. Never retry an ambiguous payment automatically.

## Verify the source package

Build the sibling SDK first. With the native peers and TypeScript installed, run `npm test` and `npm pack` here. The Node tests use the actual SDK and portable runtime with an in-memory SQLite bridge and simulated native APIs. They cover disconnected regtest creation, lock, reopen, encrypted-storage checks, lease retention, binary file operations, transaction rollback and lifecycle transitions. They do not exercise platform encryption or live network services.
