# Beignet wallet core

## Build an app with the SDK

The [`@beignet/sdk` alpha](packages/sdk/README.md) provides a typed wallet session, payments, activity, recovery and primary management. Try the [public demo](packages/sdk/examples/coffee.mjs), [React Native device adapter](packages/sdk-react-native/README.md) or [paired controller](packages/sdk/PAIRED.md). Install the local tarballs in a separate app. No dependency on this source checkout is needed there.

### Build from source

Use Node.js 24. From this repository root, check out the matching [portable engine](https://github.com/coreyphillips/beignet-portable-engine) into a new sibling directory. If you already have a checkout, point `BEIGNET_PORTABLE_ENGINE_DIR` at a separate copy on the revision in [engine.json](packages/sdk/engine.json). The build checks the bundle and declaration hashes. The engine revision includes the [unified payment guard](https://github.com/coreyphillips/beignet-portable-engine/pull/76).

```sh
git clone https://github.com/coreyphillips/beignet-portable-engine.git ../beignet-portable-engine
git -C ../beignet-portable-engine checkout --detach 231fbc5e94b835b572ae5d9dfffdc0eb815c47b1
npm --prefix ../beignet-portable-engine ci --ignore-scripts
npm --prefix ../beignet-portable-engine run build
npm ci
npm run demo:sdk
npm run test:sdk
npm run verify:sdk
```

`verify:sdk` builds `packages/sdk/beignet-sdk-0.1.0-alpha.1.tgz` and installs it offline in an empty project. It checks the exports, strict TypeScript, both confirmation choices and disconnected regtest recovery. To build the tarball alone run `npm run pack:sdk`. Run `npm test` and `npm run typecheck` for the core client.

For a funded integration test, run `npm --prefix packages/sdk run test:regtest` with sibling builds in `../beignet` and `../beignet-portable-engine`. It needs local Docker over a Unix socket and cached `btcpayserver/bitcoin:31.0` and `getumbrel/electrs:v0.10.10` images. It starts a fresh isolated regtest chain, mines test coins, opens a channel from a disposable primary, exercises both directions of Lightning, reopens the wallet and checks that the invoice stays paid. It then verifies an address payment against the confirmed Bitcoin output. It cleans up the containers and test vault at exit. It never selects a running wallet.

To build the optional React Native package from source, first build the SDK tarball. From `packages/sdk-react-native` run the following, using installed peers that match your app.

```sh
npm install --no-save --package-lock=false ../sdk/beignet-sdk-0.1.0-alpha.1.tgz
npm test
npm pack
```

See the [design and future migration plan](docs/sdk/README.md) and [acceptance matrix](docs/sdk/PARITY.md) for the remaining qualification work. The SDK is a separate alpha. Chicory still uses its existing packages.

## Existing wallet-core interface

Try the [Lightning-first wallet example](examples/README.md) with `node examples/lightning-first.js`. It runs entirely in memory and needs no install, credentials or funds.

Dependency-free ES modules shared by the native and web apps (the package is `private`; Chicory and the web app pin it by git commit, `github:coreyphillips/beignet-wallet-core#<commit>`, not by an npm name). In host mode, the host holds keys and runs Beignet. In embedded mode, the local portable engine owns keys and runs inside the device or browser worker. This package supplies the same wallet interface for both modes; it never changes an embedded request into a host request. See [CONTRACT.md](CONTRACT.md) for the UI contract.

```js
import { WalletClient } from '@beignet/wallet-core';

const wallet = new WalletClient({ url: 'https://your-wallet-host.example', token });
const wallets = await wallet.listWallets();
wallet.selectWallet(wallets[0].id);
const snapshot = await wallet.snapshot();
const review = await wallet.prepareSend({ request: recipientRequest });
// Show amount, fee, recipient, expiry and warnings. Send only after confirmation.
const result = await wallet.send(review);
```

`DemoWalletClient` is an explicitly selected, isolated in-memory preview. It never calls `fetch`, and its receive QR is deliberately non-payable. `demo` and `demo:coffee` are sample send inputs in preview only.

`quoteMax({ request })` returns the amount for a max chip and the channel balance kept, with its reason. It holds no review. `prepareSend({ request, max: true })` obtains a fresh quote and binds it to a single send. Fixed-amount requests refuse with `MAX_FIXED_AMOUNT`.

An address max uses its destination's splice quote. An amountless invoice uses pay-all and reviews three independent bounds: `minRecipientSats`, `maxFeeSats`, and `debitSats`. The fee cap uses the daemon's 1% policy with a 50 sat floor, limited to leave at least one sat for the recipient. Displayed recipient amounts round down; fee and debit bounds round up. `debitMsat` and `maxFeeMsat` remain exact decimal strings through dispatch. New receipts never increase that reviewed budget. A smaller budget or a more expensive address quote refuses with `QUOTE_EXPIRED`, so the app must obtain a new review.

Pay-all results and completed activity carry `payAll`, containing the exact `deliveredMsat`, `feeMsat`, `debitMsat`, `maxFeeMsat`, and `remainderMsat`. The result is saved to the activity store before `send` returns when storage is available. A later read without these fields cannot erase them. The channel remains open; `keptReason` distinguishes its reserve, commitment cost, unavailable funds, or no whole sats kept.

## Payment behavior

- A usable home channel can send to a Bitcoin address before funding confirms on Beignet 0.27.0 or later, including the portable build. Ordinary amounts and max share this rule. The review explains the unconfirmed funding, and the payout stays pending until the host verifies its transaction confirms. Older or unidentified engines keep the confirmation requirement because older releases did not retain adopted zero-conf splice transactions for rebroadcast.
- Parse integer sats and decimal Bitcoin amounts without floating-point rounding. The whole-sat UI refuses fractional-sat invoices. Validate request checksums, network, conflicting amounts, required BIP21 parameters and invisible directional controls before requesting a quote.
- Prefer a valid embedded Lightning invoice in BIP21. Lightning quotes set a `maxFeeSats` cap on `/invoice/pay-safe`. A Bitcoin address uses the primary channel's quoted `/channel/splice-out` path (with ranked primaries, the usable channel holding the most); when no one channel covers the amount and the engine advertises `channelSendAvailable`, its channel-send plan pays out of several channels in one transaction (`POST /channel-send/quote` then `/channel-send/execute`, coreyphillips/beignet#1922). Fee quotes expire after at most 60 seconds and are bound to the selected wallet and original payment details. The splice is priced at the engine's normal estimate, or at a fee rate the app gives (`feeRate`, whole sat/vB up to 400), and the review reports that rate with the engine's estimates so the app can offer others.
- Send is single-use. Pending is not success. Transport loss or an unrecognized result means **uncertain**; no retry or alternative payment route is attempted. The host durably journals Bitcoin address sends before forwarding them, using a unique request ID to prevent replay. Reconnecting restores these submissions through `/api/wallets/:id/activity`. Matching verified transaction records replace local placeholders. Unknown results remain uncertain until the host obtains payment evidence; no completion is inferred from a balance change.
- Receive quotes disclose capacity fees before minting an invoice. Exact integer fee calculation rounds up, matching Beignet. The quoted flat fee and proportional fee become ceilings on JIT creation. An existing channel's capacity is reused first. One BIP21 request carries address, invoice and direct-funding `bgnq` where available. Signed invoice expiry is read from the daemon, so a delayed response does not extend its lifetime.
- BOLT12 offers are recognized but cannot be submitted in this version: Beignet's offer payment API does not provide a bounded-fee review contract. Ask for a one-time Lightning invoice instead. LNURL and Lightning addresses are not supported.

## Balances and activity

A failed snapshot read throws instead of displaying zero. Total includes the daemon's distinct Lightning, Bitcoin, splice, pending-close and errored buckets. Opening-channel balances are added only after their funding transaction is observed, avoiding double counting funds still held as UTXOs. Disconnected and restore-held channel balances are already included in the daemon's Lightning balance. Available uses its spendable liquidity figure, which excludes reserves. `balance.pending` breaks the pending figure into its parts (unconfirmed, confirmed on-chain, opening, splicing, closing, errored) so an app can say which kind of money is waiting.

A wallet never shows less than it already knew: each read is folded into a per-wallet ledger of completed rows, so an engine that lists fewer payments, a failed lookup or a relaunch never shortens the history or moves a completed row back to pending, expired or failed. Payments and invoices share their payment hash, so a paid request becomes one received item. Matching channel funding transactions display as internal transfers. Explicit submitted Bitcoin sends retain their sent label. General activity exposes no payment preimage, seed, payment secret or unrestricted metadata. `feeKnown:false` means the daemon did not disclose a fee; `feeEstimated:true` means the value is a reviewed quote rather than an actual charge. Missing fees are never labeled as a known zero. Some recovery actions and transfers away from a previous primary still need advanced management tools. In host mode these are available through the host; embedded mode does not yet expose them. The journal reports its verified status; a pending initiation is not a confirmed transaction.

## Startup and synchronization

`startWallet()` starts the selected host wallet only when the UI explicitly invokes it, such as selecting a stopped wallet. `refreshWallet()` performs the daemon's safe wallet refresh; use it before a manual refresh or pull-to-refresh snapshot. Snapshots themselves only read. The daemon already launches a bounded background startup sync, so the client does not duplicate it on every poll. A failed refresh remains an error rather than a zero balance.

## Connection and recovery

Bearer tokens remain in memory in this package. The completed-activity ledger also lives in memory unless the app passes a `store` (`{ load(walletId), save(walletId, rows) }`) when constructing the client; the package never persists anything on its own. The caller chooses secure storage, and must never serialize the creation response because it may contain a mnemonic. HTTP is accepted only for loopback and Android emulator host `10.0.2.2`; remote hosts require HTTPS. URLs containing embedded credentials, query strings or paths are rejected. Fetches omit cookies, request no-store caching, and refuse redirects.

New wallets enable peer-storage channel recovery. Seed words alone do not contain the latest Lightning channel state; the host data and peer recovery capabilities still matter. Creation returns the manager's mnemonic to the deliberate backup view once. `getRecoveryPhrase()` is an explicit authenticated read for that same view, and the phrase must be cleared when it closes. No real recovery phrases are used in tests.

## Verification

```sh
npm ci
npm test
npm run typecheck
```

Node tests cover the real manager response wrappers and daemon request bodies with an injected transport, including fee ceilings, JIT creation, unified receive parsing, expiry, duplicate prevention, uncertain/pending outcomes, privacy, balance accounting and demo isolation. The type check verifies the public declarations and native/web consumer contract. A fixture invoice is not a cryptographically signed real invoice; daemon signature verification remains authoritative in a connected wallet.

The payment URI, funding envelope and LFBW reference logic were adapted from the sibling `beignet-umbrel/manager/ui/src/lib` implementation. This package changes no files in that source project. The funding codec is platform-independent and needs no browser `atob`/`btoa` globals; the serializer's test-only envelope encoder is not used for real funding requests.

## Embedded integration

```js
import { EmbeddedWalletClient } from '@beignet/wallet-core';

// runtime is a real createPortableRuntime(...) instance or its worker RPC.
const wallet = new EmbeddedWalletClient({ runtime, store }); // store is optional
const wallets = await wallet.listWallets();
if (wallets.length) wallet.selectWallet(wallets[0].id);
```

The runtime accepts `request({method,path,body})` and returns raw command results. It owns wallet creation, local seed/database storage, networking and the durable payment journal. `EmbeddedWalletClient` performs no HTTP calls and supplies no fake engine or silent host fallback. It reuses the same amount parsing, review binding, fee limits, single-use dispatch, uncertain-result handling and activity normalization as host mode.

## Ranked primaries

An engine that ranks several primaries (Beignet 0.37.0 and later, the portable engine from its 2026-11-07 runtime) advertises `primariesAvailable`, and its wallet record lists `lfbw.primaries` in rank order with the rank-1 entry under the old scalar names. `listPrimaries()`, `addPrimary({uri, fallbackUri?, rank?})`, `removePrimary(pubkey)`, `reorderPrimaries(pubkeys)` and `setPrimariesThreshold(sats|null)` read and edit that policy through the engine's `/primaries` routes; `snapshot.primaries` carries the same list with each primary's connection, balance and place in the receive order, and `snapshot.primary` stays rank 1. A JIT or offline receive quote that names no `peer` is steered by the engine through the list and reports the primary that took it and the ones it passed over; `updatePrimary` replaces rank 1 and keeps the rest. Removing a primary leaves its channels (`lfbw.retainedPeers`); Lightning sends refuse `PRIMARY_DOWN` only when no primary is connected. A one-primary engine, which lists no `primaries`, is driven exactly as before.

## Iroh primary addresses

`validatePrimaryUri` and `parsePrimaryUri` accept Iroh pairing URIs, including canonical base32 or hex endpoint IDs and an optional HTTP(S) relay hint. `updatePrimary(uri, fallbackUri)` optionally configures a v3 onion address for the same Lightning public key. Omitting or clearing the fallback removes it. Snapshots expose `primary.fallbackUri`; diagnostics report `iroh-direct`, `iroh-relay`, `iroh-unknown`, or `tor` for a selected fallback, with an optional RTT. The runtime must provide an Iroh endpoint factory to use this transport.

## Porch links

`validatePrimaryUri` and `parsePrimaryUri` accept a Porch link, `pubkey@wss://relay[:port]/v1/p/<route id>`: the node waits at a blind relay and the link names the relay, not the node (Beignet 0.39.0 hosts them; `docs/PORCH.md` there). It is the one shape of WebSocket address accepted. `ws://` is taken only for a relay on this device or its own network, an onion relay is refused, and so is anything after the route id. The parsed result carries `transport: { type: "ws", url }`, the relay's `host` and `port` 0, since the relay's address is never a TCP address for the node. `addPrimary` sends such a primary as its `uri`, so the route is kept. A Porch primary takes no onion fallback. The relay sees the address of whoever dials it; the node does not. Diagnostics report `ws` for a connected one.

## License

MIT. See [LICENSE](LICENSE).

### Emptying a wallet to an address

`prepareDrain({ address })` accepts a network-correct address or an amountless Bitcoin URI when the host advertises `drainAvailable`. It returns a single-use `SendReview` with `method: "drain"`. The `drain` field separates the cooperative-close output and fee from the loose-coin sweep output and fee. The review itself does not pause receiving or close the channel. An address URI with a requested amount is refused.

Offer a separate manual choice only when `snapshot().forceCloseChannelId` is present. For an explicit opt-in, call `prepareDrain({ address, forceCloseChannelId })` and show the estimated fees, the irreversible close and the delay in `review.drain.forceClose.delayBlocks` before confirmation. The delay starts at the commitment's first confirmation. An ordinary drain never opts in. If the primary reconnects, start a new cooperative review.

The saved review binds the channel and delay. Progress reports the commitment's `confirmationHeight` and whether the wallet has recovered a confirmed claim in `claimConfirmed`. Keep the wallet running or reopen it to finish forwarding the recovered coin to the reviewed address. The same Activity entry can contain four transaction IDs for the commitment, claim, payment and separate loose-coin sweep.

`send(review)` submits only the saved drain identity. The portable coordinator owns the durable hold, close, exact-input sweep and recovery. Closing fees are estimates until agreement. Later receipts remain in the wallet. A lost reply is resolved by reading that same identity, never by submitting another request. `getDrain(requestId)` reports current progress; `cancelDrain(requestId)` succeeds only while the coordinator can prove the close has not started.

A drain is one durable Activity row, including while pending or uncertain, with all transaction IDs in `activity.drain.txids`. Component transaction rows are folded into it. Authoritative shallow-reorg progress can move that row back to pending without deleting its history. Balance continues to come from the engine. Supply the app's `ActivityStore` to retain this row across client restarts.
