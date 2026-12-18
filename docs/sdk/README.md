# @beignet/sdk implementation plan

This document records the original design and release targets. The [working SDK alpha](../../packages/sdk/README.md) and [React Native adapter](../../packages/sdk-react-native/README.md) describe the implemented API. Chicory migration is deferred. The acceptance matrix includes outstanding work and does not certify the alpha.

Proposed on 2026-12-18 • [Parity and acceptance tests](PARITY.md) • [Working offline example](../../examples/lightning-first.js) • [Current client contract](../../CONTRACT.md)

[Developer API](#proposed-developer-contract) · [Work breakdown](#implementation-sequence) · [Chicory migration](#migrate-chicory-without-moving-anyones-wallet) · [Verification](#qualify-the-package-developers-actually-receive) · [Rollout](#release-and-adoption)

## Goal and release decision

A developer should be able to build a Lightning-first Bitcoin wallet (LFBW) by choosing a platform, configuring a primary node and connecting their screens to a typed session. The SDK should handle the first receipt, automatic channel management, payments to either network, persistence and recovery prompts. A new contributor should be able to build and test that flow without a seed, a funded node or a checkout of Chicory.

**Make Chicory the first SDK consumer.** Chicory and a small independent app install the same SDK and platform packages. Given the same supported device, configuration, wallet state, permissions and request, both must offer the same actions, quote the same bounds, submit the same intent and report the same outcome. The app chooses its layout, branding and gestures. The SDK supplies the policy behind them.

The first full target is **Chicory on iOS and Android**, including its paired phone mode. Ship the demo first and qualify the embedded phone before enabling real payments in the starter. Qualify Desktop and the hosted web wallet separately. Neither a demo nor a subset of the mobile tests qualifies a platform for a parity claim.

## Establish the reference before changing code

| Reference | Observed behavior and decision |
| --- | --- |
| `chicory` tag `v0.7.28` at `3f5e1d7` | Freeze the release, lockfile, applied patches, native build settings and test fixtures as the minimum behavior to retain. |
| Mobile checkout `321b97e` and portable checkout `5ce22e4` | These are early-funding branch revisions. Require the additional first-channel and dropped-deposit cases for this plan. Keep results distinct from the tagged release. Reconcile any later release before cutover. |
| `beignet-wallet-core` at `190854c` | Private Git dependency with a working `WalletClientInterface`, host, embedded and demo clients. Chicory patches the installed copy. Compare both the original and effective sources. |
| `beignet-portable-engine` pin `5f0ae22` | Private fork based on Beignet `0.41.0`. Chicory patches runtime source and built modules. The engine version string alone misses these changes. |
| `beignet` at `e9491d6a` | The local upstream is `0.47.3`. Keep the fork upgrade separate from extraction. Test each engine and manager combination actually shipped. |
| `chicory-umbrel` at `17390f3` and `chicory-desktop` at `9c9b144` | Separate hosted implementations with vendored UI and manager code. The paired phone communicates with Chicory for Umbrel. The standalone `beignet-umbrel` manager and a bare daemon have different APIs. |

At kickoff, record the exact source and built artifact digests for each candidate, including the native dependencies. Classify a difference as a regression, an intentional change requiring a separate decision, or an unsupported platform feature. Keep a failing case if the reference itself is wrong. Do not copy a known incorrect outcome into the SDK to make a comparison pass.

**Planning baseline.** On 2026-12-18 the working tree for wallet core passed 213 tests including the local demo tests. The mobile branch passed 4,450 Jest tests across 157 suites with local worktree copies excluded. Both TypeScript checks passed. These runs used the installed dependencies. Reproduction of the tagged release, SDK comparisons, funded regtest and device testing remain future work.

## Package and ownership decisions

Start in `beignet-wallet-core`. Keep its current root entry point and Git consumers working. Add independent package directories and build them into clean staging directories. This avoids moving repositories while the behavior is changing. Package names beyond `@beignet/sdk` are proposals.

| Deliverable | Owner and boundary |
| --- | --- |
| `@beignet/sdk` in `packages/sdk` | Framework-independent TypeScript session, commands, read-only state, subscriptions, normalized capabilities, payment policy and public types. Root import has no native initialization, network access or React dependency. |
| `@beignet/sdk/demo` and `@beignet/sdk/react` | Explicit isolated demo adapter and optional hooks over the same external store. React is an optional peer. A hook mounting twice cannot start a second engine or poller. |
| `@beignet/sdk-react-native` in `packages/sdk-react-native` | Device runtime, secure storage, native networking and lifecycle. Separate imports for pairing, scan, NFC, Paykit and notifications. Optional modules are lazy and declare build requirements. Provide the complete installation used in Chicory. |
| `@beignet/wallet-core` | Keep the parser, balance accounting, engine command mapping, review binding, fee math, typed results and ledger here. Publish a narrowly packaged version from this repo for the SDK. Preserve the current API for existing clients. |
| `@beignet/portable-engine` | Keep signing, durable channel and payment state, admission checks, reconciliation, and engine commands in the portable repo. Publish the tested build for the device adapter, with no application install patches. |
| App, starter and hosted adapters | Chicory owns its UI, consent interactions, theme and defaults. A small independent starter uses public exports only. Keep platform authentication, transport and setup specific to each backend. |

The intended dependency direction is app → SDK and chosen adapter → wallet core and chosen runtime. The adapter uses the SDK's public adapter contract through a peer dependency. The SDK never imports its adapters at startup. Enforce one compatible copy of core, one runtime per active vault and no dependencies on app files. Keep the server and CLI out of the phone bundle.

## Proposed developer contract

The following code is a design target. The [current example](../../examples/README.md) runs today.

```ts
import { createWalletApp } from '@beignet/sdk'
import { demo } from '@beignet/sdk/demo'

const app = createWalletApp({ adapter: demo(), network: 'regtest' })
const wallet = await app.create({ name: 'Coffee cart' }) // first run only
const unsubscribe = wallet.subscribe(renderHome)

const quote = await wallet.quoteReceive({ amountSats: 2500 })
if (await approveReceive(quote)) {
  const request = await wallet.receive(quote)
  showRequest(request.uri)
}

const review = await wallet.prepareSend({ request: 'demo:coffee' })
if (await confirmPayment(review)) {
  showOutcome(await wallet.send(review))
}

unsubscribe()
await wallet.close()
```

The app supplies the rendering and approval callbacks. `showOutcome` handles completed, pending, uncertain and failed results separately. A successful call to `receive` creates a request. Only receipt evidence confirms payment.

For a device, change the adapter and use the appropriate network profile. The profile contains the Electrum endpoint, primary URI, trust choice and transport. Use a developer-provided regtest configuration in the starter. Ship Chicory's saved profiles and current defaults through an explicit Chicory preset. Preserve the Iroh mainnet default for new Chicory installs and saved onion configurations for returning users. Never silently inherit the core's onion default, a contributor's LAN address or a trusted third-party primary in an unrelated app.

Today `WalletClient.createWallet` sets `trusted: true`. Require explicit selection of the trusted-primary policy when configuring a live profile. Until an alternative is supported through the entire stack, reject an incompatible choice before creation. Explain the consequences for zero-confirmation funding and just-in-time liquidity in the setup guide.

```ts
import { device } from '@beignet/sdk-react-native'

const app = createWalletApp({
  adapter: device({ namespace: appId, profile }),
  network: profile.network
})
const wallet = await app.open({ id: savedWalletId })
```

| Public surface | Required behavior |
| --- | --- |
| `app.list()`, `create`, `open`, `restore`, `resume`, `switchNetwork` | Separate creation, existing-only open and explicit recovery. Resume returns a discriminated result such as locked, needs setup, missing, or a session. Only a configured first-run policy may create on an empty install. A paired adapter opens its enrollment directly. |
| `wallet.getState()`, `subscribe`, `snapshot`, `refresh`, `retrySetup` | Synchronous immutable state, unsubscribe function, explicit read and explicit resync. Include wallet identity, network, mode, phase, backup state, capabilities, source, observation time, activity, balances and last safe error. Preserve the last known figures through a failed read. |
| `quoteMax`, `prepareSend`, `send`, `prepareDrain`, `getDrain`, `cancelDrain` | Reuse core types and return a single-use review with its exact authorization bounds. Validate again on dispatch. Never expose a generic unreviewed pay method. |
| `quoteReceive`, `receive`, `getReceiveStatus`, `watchReceive`, `importReceiveRequest` | Preserve the approved quote, original request identity, expiry and selected primary. Return a cancellable watcher for active requests and a shareability decision for the UI. |
| `wallet.primaries`, `notes`, `diagnostics`, `recovery`, `lock`, `close` | Typed operations for supported features. Keep recovery words out of session state, events, logs and ordinary creation results. Use an authenticated reveal callback and separate backup acknowledgement. Provide a distinct, confirmed erase operation limited to the selected device storage scope. |

Define support independently from current availability. For example, offline receive can be implemented but lack inbound capacity. Derive each decision from installed adapter support, engine and peer capabilities, live permission and current state. Return an actionable reason such as missing integration, unsupported engine, no capacity, locked, stale or permission denied. Check again inside each command. Unknown support cannot authorize a sensitive operation.

Preserve stable `WalletError.code` values, model user-correctable refusals separately from unknown submission outcomes, and document which reads can be retried. Keep fees in integer sats and exact pay-all amounts in decimal millisatoshi strings. Provide explicit adapters for cancellation of reads. Cancellation of a dispatched payment only stops observing it.

## Implementation sequence

Each row is a reviewable change or a short series across the named repositories. The dependencies are merge prerequisites. Start the demo and test harness while the engine work proceeds. Advance mobile integrations and pairing in parallel once the session and adapter contracts are stable. The case IDs refer to the [acceptance matrix](PARITY.md).

| Step | Requires | Work and exit condition |
| --- | --- | --- |
| 01 • Baseline | None | In wallet core, check in a version manifest, sanitized inputs, controllable clock and a recording adapter for fake clients. In Chicory, capture expected state transitions and command counts from the pinned build. Prove the comparison detects a changed fee, stale write and duplicate dispatch. B01 |
| 02 • Core fixes | 01 | Port the mobile and hosted wallet-core patches into source. Cover stable composite IDs, dropped, aborted and pruned sends, invoice checks before direct funding, uncertain outcomes and typed hosted backup metadata. Extend `HostConfig` for early funding, Porch and Iroh. Test unchanged clients and rebuilt, packed exports. P05–P08, M01 |
| 03 • Engine fixes | 01 | In portable, reconcile the existing early-funding branch before importing any patch. Port the missing atomic admission and durable outcome logic from Chicory's runtime patch. Exercise post-signature write failure, envelope reconciliation on restart and engine-side duplicate rejection. Rebuild CJS and ESM from source. F01–F03, P05–P07 |
| 04 • First SDK | 01 | Create package boundaries, typed adapter contract, explicit demo, declaration tests, public API snapshot and clean consumer fixture. Make the coffee cart use the proposed API through a packed dependency. No native modules loaded. B02 |
| 05 • Session | 02, 04 | Move session coordination, refresh, freshness, activity reconciliation and capabilities into the SDK. Test using a deterministic clock, delayed reads and alternate wallet selections. Add React bindings. L01–L06, M01 |
| 06 • Send and drain | 05 | Extract review policy, request identity, process-wide holds, authoritative reconciliation, max, fee updates, drain and opt-in auto-pay. Keep irreversible admission in the engine. Test with mock clients before connecting to the candidate runtime. P01–P10 |
| 07 • Receive and management | 05 | Move quote, issuance, durable offline drafts, receipt watching, request sharing, primary changes, notes and diagnostics into session services. R01–R05, M01–M04 |
| 08 • Install candidates in Chicory | 02, 03, 05 | Run unmodified screens against the fixed lower layers first. Install immutable candidates in a clean checkout, compare effective behavior and remove the two `@beignet` patches only after their replacements pass. Validate installed feature flags and both bundle formats. B01–B03 |
| 09 • Phone runtime | 03, 05 | Extract the native adapter behind the current `openDeviceWallet` boundary. Exercise real storage, encryption, lifecycle and transport bindings in a second app with its own identifiers. L03–L08, N01–N03 |
| 10 • Migrate embedded Chicory | 06–09 | Follow the cutover order below. Replace each owner once. Pass existing screen tests, failure injection, funded regtest and in-place upgrade scenarios. L, F, P, R, M groups |
| 11 • Native features | 06, 07, 09 | Package the optional physical input, lock, Paykit, privacy and alert integrations. Wire their public APIs into Chicory and the reference app. N01–N07 |
| 12 • Phone pairing | 05–07, 09 | Add the scoped controller adapter and enrollment UI hooks. Update the host to consume supported exports. Test spending grants, revocation, read-only operation, cache, notification settings and uncertain send. C01–C04 |
| 13 • Public beta | 10–12 | Install signed-off candidate tarballs in an empty project, run the parity suite on both mobile platforms, verify docs and starter, rehearse rollback. Publish only after an explicit release decision. B02–B05 and all mobile cases |
| 14 • Stable mobile release | 13 | Ship a release candidate of Chicory on the same artifacts, complete staged upgrade checks and a second review of storage, payment and recovery behavior. Remove migration scaffolding, freeze the supported matrix and tag a compatible stable set. |
| 15 • Additional hosts | 05–07 | In parallel with mobile, migrate each hosted client through its own adapter. Run H01–H03 before claiming support for that host. Step 12 can use the pairing service ahead of the hosted UI migration. |

**First milestone to demonstrate.** From a clean directory, a developer can install the local SDK candidate, create a demo wallet, render activity, issue a non-payable request, cancel or confirm a reviewed send, and rerun the tests with no sibling checkouts. In parallel, the reference tests reproduce the behavioral differences between patched Chicory and the original dependencies. This is a useful alpha while real-wallet support remains in qualification.

## Migrate Chicory without moving anyone's wallet

Paths in this section are relative to `chicory`. Keep the current app identity, signing setup, native entry points, databases and on-disk formats during the SDK switch. Make any future format change a separate migration with its own compatibility decision.

1. **Introduce a bridge.** In `src/services/wallet.ts` satisfy the existing `WalletAdapter` contract with an SDK-backed object. Preserve `controllerScope` and local notes. First pass the existing client into the SDK. Replace the Jest mapping to `node_modules/@beignet/wallet-core/src/index.js` with a tested package export, update Metro, TypeScript and the lockfile, and verify an isolated build with no sibling watch folders. Restrict direct core and runtime imports to the bridge and adapter during migration.
2. **Move reads and lifecycle together.** Convert `src/services/useWalletSession.ts` to subscribe to SDK state. Keep tabs, sheets, animation and prompts in React. Move `session.ts`, `snapshotCache.ts` and `activityMerge.ts` policy behind storage ports. Use one scheduler, one live selection and a monotonically increasing session generation. Cancel stale UI writes, including prior network reads. Preserve startup with cached figures, foreground recovery and explicit refresh. Remove overlapping timers in the same change.
3. **Replace payment flows by whole operation.** Move `src/stage/heldRequests.ts` and `src/screens/Send.tsx` policy first, then `src/screens/Receive.tsx`, `src/services/offlineReceiveDraft.ts` and `useReceiveStatus.ts`, then Settings, notes and drain. A review must be prepared and consumed by the same implementation. Preserve the active screen's hold, accessibility and confirmation semantics. Extract pure comparisons against fixture data only. Never shadow a live quote, reservation, creation, send, cancellation or close.
4. **Switch the device adapter.** Replace `src/embedded/client.ts` internals with the SDK adapter. Preserve `random.ts` before engine evaluation, the SQLite and volume contracts, `seed.ts`, native socket routing and app lifecycle callbacks. Inject the existing Keychain services, including `com.beignet.wallet.last-session`, profile and seed-source records, per-network keys, last snapshots and outstanding drafts. Keep the legacy namespace on its recorded network. New apps must use their own namespace. Use `test-support/storage-contract.json` as an unchanged baseline.
5. **Switch optional features and pairing.** Move policy from the camera, NFC, pubky and auto-pay flows behind typed source-specific inputs. Keep permission prompts and presentation in the app. Replace `src/services/controllerWallet.ts`, enrollment and `src/screens/ControllerWallet.tsx` coordination with the paired adapter. Preserve `com.chicory.wallet.location` and device-only credentials. Switching mode closes or detaches the previous session before the next owns the UI. It never transfers funds or channel data.
6. **Remove the bridge.** Replace all remaining direct wallet-core and engine imports with public SDK exports, including tests and starter code. Enforce this with an import check. Remove the old session scheduler, policy copies and temporary switches. Keep the existing UI and regression suites running against installed artifacts.

### Ownership and recovery rules

- Open storage only after the applicable unlock check. Require native secure randomness, encrypted volume and SQLCipher, synchronous durable writes and an exclusive vault lease. Preserve the native backup exclusions. No replacement wallet on missing, corrupt, inaccessible or mismatched storage.
- Distinguish closing the UI from releasing ownership. Mobile has a 20-second close deadline, while the portable contract ties release to shutdown. Specify one tested protocol before cutover. On timeout invalidate the session, fence old writes, settle or retry shutdown and wait for exclusive ownership before reopening. If ownership cannot be proven, report a recoverable close error and block open or erase. Test both a hung and a failed shutdown.
- Persist the wallet ID and backup-needed state even if network setup fails after creation. A retry attaches to that wallet. Keep creation secrets inside the adapter. Preserve any one-time backup flow before acknowledging setup. Explain that a recovery phrase alone cannot reconstruct current Lightning channels. Expose peer recovery only where the engine supports it and preserve recovery holds.
- An operation already submitted can finish after a screen closes. Reconcile against durable payment records, transaction evidence and activity under the original identity. Never label a balance change as payment proof. Keep the current process-wide equivalent-request guard across wallet switches. Test durable replay protection separately from that in-memory guard.

### Paired and hosted adapters

For paired phones retain the existing `chicory/wallet-control/1` contract and enforce grants in both client and server. Use its live status and snapshot operations instead of assuming the phone can list, start or administer host wallets. Update the host container to ship the tested SDK dependency and controller adapter. Prove that existing enrollments can reconnect across an app-only upgrade and a host-only upgrade.

For Desktop and the hosted UI, extract the routing in `web/platform/walletClient.ts` behind a supported transport. Preserve separate import and recovery endpoints, same-origin authorization, first-open acknowledgement and hosted seed references. Check compatibility before enabling each payment method. In particular, the inspected Beignet daemon's `/direct-funding/send` route does not forward the invoice hash used in Chicory's embedded admission check. Verify equivalent protection in the target manager and engine or withhold that capability.

Replace private imports in the host's `server/browser-wallet.js` and Desktop's `scripts/desktop/smoke.mjs` with supported exports or test fixtures. Update the vendored UI snapshots, `sources.json`, packaging rules and qualification evidence together. Retain Electron isolation and platform-specific backup semantics. Repeat testing against the packaged desktop runtime and final host image.

## Qualify the package developers actually receive

1. **Fixture comparisons on every change.** Run the old policy on sanitized fixtures, the packed SDK on the same inputs, and both UI clients against deterministic adapters. Compare structured outputs and command order, count, parameters, fee bounds and side effects. Normalize generated IDs and timestamps by mapping them consistently. Preserve identity relationships, deadlines and amounts. Record the first divergence. Run the original tests too, since both consumers using the same SDK can share a defect.
2. **Disposable funded regtest.** Run equivalent scenarios on isolated wallets, nodes and chain fixtures. Compare outcome constraints and settlement evidence across independent runs. Never replay a real payment for comparison or copy an active channel database. Test crash points before and after dispatch, receipt registration and persistence. Restart the same test wallet in place and check for a single final activity item.
3. **Device qualification.** Install the released app on a disposable test device, create a regtest wallet, populate pending and completed history, then upgrade in place to the candidate under the same test identity. Verify channel continuity, seed source, notes, backup prompt, offline draft, grants and lock. Build an independent app with clean credentials and a different namespace. Test native paths on both operating systems. Require physical-device evidence for the hardware features advertised.
4. **Release evidence.** Store package versions, integrity hashes, app revision, device and OS, engine flags, scenario ID, result, redacted evidence and reviewer. A missing result, unexplained difference or unverified required capability blocks the matching claim. Document unsupported combinations. Never put seeds, credentials, payment preimages or real wallet data into a test artifact.

### Existing checks to extend

Run commands in the named repository after its normal setup. These are inputs to the planned release gate. They do not yet exercise a published SDK.

| Repository | Starting commands and changes |
| --- | --- |
| `beignet-wallet-core` | `npm test` and `npm run typecheck`. Add public API snapshots, packed-consumer JS and TypeScript checks, and the shared case runner. |
| `beignet-portable-engine` | `npm test` and `npm run check:types`. Extend `npm run test:regtest` and its `:channelize`, `:send-max`, `:primaries`, `:porch`, `:ffor` and `:ffor:native` variants to take the packaged SDK adapter in addition to the current raw client. |
| `chicory` | `npm run typecheck`, `npm test -- --runInBand` and `npm run lint` in a clean checkout. Run `native-tests/Smoke.tsx`, `ColdStartSeed.tsx`, `OfflineReceive.tsx`, `SendMax.js` and `Iroh.tsx` with their dedicated test identities and platform harnesses. Smoke alone does not test funded JIT. |
| `beignet` | For changes to the underlying daemon, run `npm test`, `npm run test:api`, `npm run test:direct-funding` and the relevant regtest and interop suites. Verify the host actually implements each required route. |
| `chicory-umbrel` | `npm run check`, `npm run test:server`, `npm run test:browser-parity` and the isolated browser and paired-phone flows in `docs/regtest.md`. |
| `chicory-desktop` | `npm run check`, `npm run test:smoke` and packaged `npm run qualify:regtest` per `docs/desktop-qualification.md`. |

First fix harness portability. `scripts/regtest.cjs` and `scripts/smoke-regtest.cjs` in the portable repo assume legacy sibling paths. Share the configurable setup from `scripts/regtest-harness.cjs`, including `BEIGNET_SOURCE_DIR`, `BEIGNET_WALLET_CORE_DIR` and `BEIGNET_RELAY_DIR`. Supply a pinned relay fixture where required, Bitcoin regtest, Electrum, a Beignet liquidity provider and a plain CLN peer. Validate network identity before funding and fail clearly on missing prerequisites. Record which implementation each run loads.

## Release and adoption

**Distribution.** Verify npm scope ownership and proposed package names before publishing. Both lower packages are currently private. Stage explicit publish manifests with allowlisted runtime files, declarations, licenses and docs. Exclude development artifacts and test bundles. Build once and run `npm pack` in staging. Install only those tarballs into clean projects with no symlinks, local Git dependencies, application patches or access to internal source paths. Test Node ESM, TypeScript, a browser bundle for the portable API, Metro and Hermes. Verify that the demo loads without native dependencies. Test CJS only where exported. Require a supported replacement for each native dependency patch or ship that fix in a maintained dependency.

**Versioning.** Release a tested set in dependency order, starting with core and engine, then SDK, native adapter and starter. Pin the runtime combination in the release manifest and test supported peer ranges. Verify tarball integrity after distribution. Keep the existing Git installs viable during migration. Document support by platform, OS, engine flags, primary and host version. Add a case and changelog entry for every new Chicory wallet behavior before it ships. Keep new native features behind a typed capability until both consumers pass.

**Developer experience.** Provide `npm create beignet-app` as a proposed starter with demo and React Native regtest choices. Include a clean app with independent screens, one setup guide per platform, a native configuration check, runnable recipes, a stable error table and a concise `INTEGRATION.md` built from the tested examples. Test with a new developer given only the public package and guide. Measure time to the first simulated payment, targeting five minutes after prerequisites. Require explicit user approval for sends in the sample. Never ask a coding assistant for wallet credentials or recovery words.

**Rollout.** Start with internal builds, then opted-in test devices, then a staged Chicory release. Select a single implementation at cold start and keep it for the session. Halt expansion on duplicate or missing payments, incorrect fees or balances, failed reopen, lost state, permission mismatch or a material startup regression. Compare cold-start time, stalls, reads, memory and reconnections with the recorded device baseline. Use local redacted diagnostics and test evidence. Preserve Chicory's no-analytics behavior.

**Rollback.** Stop distributing the affected version. Disable the candidate in a replacement build only when the previous code has passed a reopen test against the current state and still enforces the necessary payment protections. Otherwise ship a forward fix and keep unsafe actions unavailable. Do not downgrade a database, restore old channel files, regenerate keys or resend a transaction to roll back code. Reconcile unresolved operations against authoritative records before re-enabling them.

**Done.** A clean third-party app and the shipped Chicory build use the identical tested artifacts for every claimed wallet feature. All applicable [acceptance cases](PARITY.md) have evidence. No Chicory-only patches, private imports, undocumented device setup or duplicate wallet policy are required. Publish a per-platform feature table and leave unqualified features explicitly marked.
