# A Lightning-first Bitcoin wallet in your app

Run the [coffee cart example](lightning-first.js) from this repository with Node.js 24.
It uses the package's own public import. No install, server, keys or funds are needed.

```sh
node examples/lightning-first.js
```

Press Enter to stop at the review. Type `PAY` to simulate a separate outgoing
payment of 1,200 sats plus a 1 sat fee. Available funds fall from 284,650 to
283,449 sats. The 2,500 sat request stays unpaid. Its `beignet-demo:` link
cannot collect money. Each run starts over.

## What you can use today

Chicory's [wallet interface](../src/index.d.ts) already lets an app show one
balance, send to a Lightning invoice or Bitcoin address, issue one receive
request and follow activity. The app supplies the screens. The wallet and
its engine choose the payment path and manage channels with a primary node.
The [client contract](../CONTRACT.md) describes the fields and errors.

| App action | Existing client calls |
| --- | --- |
| Show the home screen | `snapshot()` returns `balance`, `activity`, `primary` and `updatedAt`. Use `availableSats` for spending. |
| Review a payment | `prepareSend({ request, amountSats })` accepts an invoice, address or Bitcoin URI. Omit the amount when the request sets it. |
| Confirm once | Show the destination, route, amount, fee label, fee, total, warnings and expiry. Pass the original review to `send(review)` on confirmation. |
| Request money | `quoteReceive({ amountSats })` shows fees and net proceeds. After approval, call `receive(quote)` and display the returned `uri`. |
| Check a receipt | `getReceiveStatus(request)` distinguishes waiting, partial, pending and completed receipts. |
| Manage connections | Check `getConfig()` for support. Use `listPrimaries()`, `addPrimary()`, `reorderPrimaries()` and `diagnostics()`. |

The demo uses `DemoWalletClient`. Chicory on a phone uses `EmbeddedWalletClient`
with a local engine. A real integration also needs platform storage, networking,
startup and recovery. Both core and portable engine are currently private
packages installed by Git pin. The demo does not exercise real channel setup,
liquidity fees, settlement or recovery.

## Use the public SDK

Try [the same coffee cart with @beignet/sdk](../packages/sdk/examples/coffee.mjs).
After [building from source](../README.md#build-from-source), run `npm run demo:sdk`.
The packaged example imports only the public SDK. Install the generated tarball in
another project to use the same interface with your own screens.

- [SDK quickstart](../packages/sdk/README.md) covers wallet selection, subscriptions, review, confirmation and receipts.
- [Device setup](../packages/sdk-react-native/README.md) covers the React Native adapter, SQLCipher and Keychain.
- [Paired devices](../packages/sdk/PAIRED.md) covers approvals and restricted controller access.
- [Acceptance matrix](../docs/sdk/PARITY.md) tracks the cases required for future Chicory parity.

## First task for a coding assistant

> Build a wallet home screen with the demo client. Show available and pending
> sats and recent activity. Add a receive quote for 2,500 sats and a payment
> review for `demo:coffee`. Wait for confirmation before calling send. Show
> pending and uncertain outcomes separately from success. Use only the public
> types. Do not request a seed, credentials or real funds.

Use the offline example as the expected behavior. A test should verify that
canceling leaves the balance unchanged and confirming updates it once.
