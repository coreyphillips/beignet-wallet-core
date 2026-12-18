# @beignet/sdk

Build a Lightning-first Bitcoin wallet with one balance, reviewed payments, unified receive requests and a primary node that helps manage channels. The same session API runs against an in-memory demo, a device engine or an existing wallet on a compatible host.

**Local alpha • 0.1.0-alpha.1.** Use simulated funds or disposable regtest wallets. This package has not been published to npm. Physical device recovery and full Chicory parity still need verification. No existing wallet is migrated.

## Try the demo

From an empty app directory with Node.js 24, install the local tarball and run the included example.

```sh
npm install ./beignet-sdk-0.1.0-alpha.1.tgz
node node_modules/@beignet/sdk/examples/coffee.mjs
```

Press Enter to skip or type `PAY` to simulate a single 1,200 sat payment with a 1 sat fee. The separate 2,500 sat request stays unpaid. The demo needs no credentials, server, React or network. Its links cannot collect real money.

```js
import { createWalletApp } from "@beignet/sdk";
import { demo } from "@beignet/sdk/demo";

const app = createWalletApp({ network: "regtest", adapter: demo() });
const wallet = await app.create({ name: "Coffee cart" });

function render(state) {
  if (state.snapshot) console.log(state.phase, state.snapshot.balance.availableSats);
}
render(wallet.getState());
const unsubscribe = wallet.subscribe(render);

const quote = await wallet.quoteReceive({ amountSats: 2500, description: "Two coffees" });
console.log(quote.feeSats, quote.netSats, quote.warnings);
if (wallet.mode === "demo" && quote.feeSats === 0) {
  const request = await wallet.receive(quote);
  console.log(request.uri, (await wallet.getReceiveStatus(request)).phase);
}

const review = await wallet.prepareSend({ request: "demo:coffee", amountSats: 1200 });
console.log(review.destination, review.route, review.totalSats, review.warnings);
// The example in examples/coffee.mjs asks for confirmation before sending.
unsubscribe();
await app.close();
```

## Select a wallet

Always specify the network. The demo keeps one wallet per network per adapter. Create an adapter once and retain it for the life of the app. An adapter never falls back to another mode.

| Where keys live | Integration |
| --- | --- |
| In-memory simulation | Import `demo` from `@beignet/sdk/demo`. No keys or real settlement. |
| iOS or Android | Install the matching `@beignet/sdk-react-native` package. Use `device({ namespace, electrum })`, `...deviceStores(namespace)` and `bindAppState(app)`. Follow its SQLCipher and native dependency instructions before building. |
| Custom embedded runtime | Import `embedded` from `@beignet/sdk`. Supply `openRuntime(network, purpose)` that exclusively opens the matching vault. Import `createPortableRuntime` from `@beignet/sdk/portable` after installing the platform's secure randomness and binary codecs. Supply a durable volume, synchronous transactional SQLite, Electrum and sockets. Close must release the vault only after successful engine shutdown. |
| Existing wallet manager | Use `host({ url, token }, { namespace, store })` with a compatible Beignet wallet manager origin. Use HTTPS for remote servers. Load tokens from secure storage. A standalone daemon lacks the manager routes. Create and restore on the host. |
| Approved phone controller | Import `paired` from `@beignet/sdk/paired`. Provide an authenticated controller transport. See [pairing and permissions](PAIRED.md). |

### Create, reopen and recover

- Use `await app.resume()` on launch. For `opened`, use `result.wallet`. For `locked`, authenticate in the app before `app.open({ id: result.id })`. For `missing`, verify the selected device and network. For `needs-setup`, inspect `app.list()` and let the owner choose to open, create or restore. Never auto-create on an error.
- For a new device wallet call `app.create({ name, primaryUri, trustPrimary: true })` after approval. The primary is a trusted Lightning peer for channel setup and liquidity. Explain that the wallet can use its unconfirmed funding before chain confirmation. Supply the correct network's primary and Electrum server. Keep the wallet ID even if initial synchronization fails. Check `wallet.getState().warnings` and use `wallet.retrySetup()` as appropriate.
- Use `app.restore({ name, primaryUri, trustPrimary: true, mnemonic })` for a deliberate import into an empty device vault. Enter phrases only through a protected local UI. A phrase alone cannot reconstruct live Lightning channel state. Consult `wallet.recovery.status()` before acting on a recovery hold.
- When `wallet.backupPending` is true, use `await wallet.recovery.reveal(authenticate, display)`. The first callback must resolve to `true` after local authentication. The second receives sensitive words only for immediate display. Clear them on inactivity. Call `await wallet.recovery.acknowledgeBackup()` after confirmation. Never log words or store them with app preferences.
- `wallet.lock()` closes the runtime and records a locked selection. `app.close()` closes without changing the selection. Await both and handle storage errors. A failed lock needs a successful retry. The app remains responsible for authentication, including after an interrupted launch. `app.switchNetwork(next)` closes the session before resuming the target selection. A missing or failed target leaves the previous network selected with its session closed.
- Supply a private `sessionStore` with `load(key)` and `save(key, string)` for selection and backup flags across launches. Otherwise they live in memory. Use a unique, stable public namespace per app and profile. Keep the activity store private and scoped to the same vault. A missing selection does not mean an empty vault.

### Show state

`getState()` returns the latest immutable view. Subscribe for subsequent updates, or call `useWalletState(wallet)` from `@beignet/sdk/react` in a React 18+ component. The component does not own the wallet's lifetime.

Use `snapshot.balance.availableSats` for spending and display pending amounts separately. Keep the last known balance visible with its observation time and phase when offline. A null snapshot means the balance is unknown. Use `wallet.snapshot()` to read and `wallet.refresh()` for explicit synchronization where supported. Polling defaults to 12 seconds in the foreground. Set `pollIntervalMs: 0` to disable it. Forward app visibility with `app.setBackgrounded(true | false)`. A view older than 45 seconds requires another read before payment.

### Pay and request money

```ts
import type { WalletSession, SendReview } from "@beignet/sdk";

async function pay(wallet: WalletSession, request: string, confirm: (review: SendReview) => Promise<boolean>) {
  const review = await wallet.prepareSend({ request });
  if (!(await confirm(review))) return;
  return wallet.send(review);
}
```

1. Accept a BOLT 11 invoice, Bitcoin address or supported Bitcoin URI. Pass `amountSats` for an amountless request. Unified requests prefer Lightning where available. The SDK also exposes `parsePayment`, `buildBip21`, `parseSats` and `formatSats`. BOLT 12 submission and LNURL are unavailable.
2. Show the destination, route, method, amount, fee label, fee ceiling or estimate, total, expiry and all warnings. For max, call `quoteMax({ request })` for a preview and `prepareSend({ request, max: true })` to review the current budget. Preserve the exact millisatoshi strings for pay-all. A Bitcoin payout can specify a whole `feeRate` in sat/vB.
3. After approval, pass the **original object** to `send(review)` once. Clones, expired reviews and reviews from another session fail. Treat `completed`, `failed`, `pending` and `uncertain` separately. On a lost result, `ALREADY_SUBMITTED` or `DUPLICATE_PAYMENT`, check Activity. Never automatically retry or switch routes. In-process holds cover wallet switches within one app. Durable submission records depend on the engine or host.
4. For a request, show `quoteReceive` fees, net, expiry, peer and warnings before `receive(quote)`. A returned URI means issuance. Confirm receipt with `getReceiveStatus(request)` or `watchReceive(request, onStatus, onError)`. Call the returned stop function on dismissal. Hide the code if `isShareable(request, status)` becomes false, including at expiry. Use `importReceiveRequest(uri, hash)` to recover an existing request.
5. Offline receive requires engine support, an eligible peer and durable `offlineStore` with `load(scope)`, `save(scope, draft)` and `clear(scope)`. Storage must reject failures. After an interruption call `quoteReceive({ mode: "offline" })`, review the saved terms, then issue with that quote. The SDK reuses the request ID. Do not delete an unresolved draft or silently select another peer.

### Manage the wallet

`wallet.capabilities` describes supported operations. A capability does not guarantee liquidity, connectivity or authorization at dispatch.

- Use `wallet.primaries.list()`, `add({ uri, rank })`, `remove(pubkey)`, `reorder(pubkeys)` and `setThreshold(sats)` for ranked nodes. Use `update(uri, fallbackUri)` to change the primary. Confirm trust decisions before changing peers. `diagnostics()` returns runtime information where available.
- `prepareDrain({ address })` reviews channel close and sweep costs. Pass that review to `send` only after specific approval. Use `getDrain(id)` to follow progress and `cancelDrain(id)` before commitment where supported. A force close requires a separate explicit `forceCloseChannelId` and compatible engine.
- `paymentNotes(wallet, store)` binds private local notes to settled activity. Call `notes.save(item, text)` with a current activity row, `notes.read().get(item.id)` to read, and save an empty string to remove. Supply a synchronous encrypted `PaymentNoteStore` implementing scoped `read`, `save` and atomic `move`.
- `normalizePaymentLink` only prefills a review. `canAutoPay` is a policy predicate and never sends. Default to manual confirmation. Obtain trusted camera or NFC provenance from the device, never URL parameters. Recheck the user's current policy, balance, and review before acting. `parsePubky`, `payableEndpoints` and `reviewAlternatives` handle already resolved public endpoint lists. Alternatives require a new review and are only for pre-dispatch refusals.

Camera, NFC, biometric prompts, notifications, public directory lookup and native pairing transport belong to the integrating app. This alpha does not include device erasure, cross-network seed sharing, a legacy vault importer or early channel funding.
