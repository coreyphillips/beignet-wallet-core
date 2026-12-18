# Chicory and @beignet/sdk acceptance matrix

[Implementation plan](README.md) • [Today's client API](../../CONTRACT.md)

These 49 scenarios define the proposed release criteria. The last column gives starting fixtures, tests or source to port. Many existing tests use doubles. Re-run the behavior through **both** the packed SDK in an independent app and the migrated Chicory build. Keep the original expectations independent of the new implementation.

## How to run the comparison

Use the ID as the scenario key in test names, issue titles and release evidence. Record reference revision, package digests, platform, capabilities, input, expected and observed effects, and pass, fail or unsupported with a reason. No required case may be skipped. For every optional integration, also run with it missing or permission denied. Its command should refuse explicitly and leave state intact.

- **Embedded phone** requires B, L, F, P, R, M and N on Android and iOS with their supported peripherals. F02 and F03 target the early-funding branch. Test its absence on the prior release.
- **Paired phone** requires C plus applicable review, payment, receipt, activity, lock and device cases. Assert rejection of every host-only operation. It never provisions a local wallet on behalf of the host.
- **Desktop and hosted web** require H and each claimed wallet feature against their own manager. Match their declared recovery and authentication model.
- **Demo** requires B02 and the non-funded portions of B03. Expose its simulation status on every screen and refuse real imports.

Paths below use `chicory` unless prefixed with `core/` for `beignet-wallet-core`, `portable/` for `beignet-portable-engine`, `desktop/` for `chicory-desktop` or `host/` for `chicory-umbrel`. Extend these tests where the required observation goes beyond their coverage.

## B • Packaging and migration

| ID | Required observation | Starting evidence or new test |
| --- | --- | --- |
| B01 | Reproduce the tag and branch separately. Capture patch diffs, feature flags and one ordered record of calls per fake scenario. A deliberate changed amount, second send or late old-wallet update fails comparison. | `__tests__/EngineVersion.test.ts` and both `patches/@beignet+*.patch` files. Add comparison tests. |
| B02 | A fresh JS and TypeScript consumer can run the demo without React Native, a node or fetch. A 2,500 sat request stays unpaid. Canceling spends zero. Confirming the 1,200 sat preview exactly once costs 1,201. | `core/test/example.test.js`, `core/test/contract.ts`. Add packed consumer tests. |
| B03 | Package exports resolve in supported bundlers, typings match runtime capabilities, no deep import, source checkout, secret or post-install patch is required. Reject an incompatible engine or missing module before setup writes. | `jest.config.js`, `metro.config.js`, `__tests__/EngineVersion.test.ts`. Add blank-project builds. |
| B04 | Upgrade a populated disposable install in place. Same wallet, channels, activity, drafts, backup flags, lock, pairings and notes survive. Simulate failed close and interruption. Prove safe rollback or demonstrate the forward fix. | `__tests__/StorageContract.test.tsx`, `test-support/storage-contract.json`. Add device upgrade rehearsal. |
| B05 | Compare cold start, first cached and live views, SQLite work, overlapping reads and reconnects under the same conditions. Agree budgets from the baseline before migration. Verify no leaked listeners, duplicate engines or cumulative socket/thread growth. | `__tests__/BootPerf.test.tsx`, `src/services/perf.ts`. Add repeated device cycles. |

## L • Lifecycle, storage and recovery

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| L01 | First install with a configured primary creates once under Chicory's first-run policy. A missing primary shows setup. An interrupted setup preserves identity and backup prompt through restart. Manual restore suppresses auto-create. | `__tests__/AppRestore.test.tsx` |
| L02 | Reopen only the saved wallet and network. Missing key, corrupt registry, wrong network, unavailable server or wrong ID cannot create a replacement or show another balance. Offline setup offers recovery and retry. | `__tests__/StorageRestore.test.ts`, `__tests__/AppRestore.test.tsx` |
| L03 | Detect the original unnamespaced vault once. New networks reuse the intended seed source by reference. Explicit import wins. Existing different seeds and channels remain untouched. An unreadable source never generates a replacement. | `__tests__/DeviceMigration.test.ts`, `__tests__/DeviceSeed.test.ts` |
| L04 | Backup reveal is deliberate and separately authenticated when enabled. Clear it on inactivity. No words in cache, events, diagnostics, clipboard action or ordinary session results. Persist acknowledgement. Refuse mutations during supported recovery holds. | `src/components/__tests__/RecoveryPhrase.test.tsx`, `__tests__/Backup.test.tsx`, `portable/portable-tests/recovery.test.cjs` |
| L05 | Preserve the last observation and its age. A cached launch cannot authorize spending. Foreground reads run every 12 seconds. Manual refresh requests resync. At 45 seconds stale, even an open review is blocked. Failed reads never imply zero. | `__tests__/SessionReads.test.tsx`, `__tests__/SnapshotCache.test.ts`, `src/stage/Stage.tsx` |
| L06 | Lock, switch or disconnect during a slow start, read or reconnect. A stale generation cannot write state. On a failed switch the old network remains selected. Two open requests cannot own the same vault. | `__tests__/AppRestore.test.tsx`, `__tests__/Networks.test.ts` |
| L07 | Native randomness, encrypted volume, durable synchronous SQL commits, BLOB round trips and exclusive lease work on both platforms. Failed or timed-out close cannot permit a second writer. Restart observes committed state. | `__tests__/NativeRandom.test.ts`, `__tests__/NativeSqlite.test.ts`, `native-tests/Smoke.tsx` |
| L08 | App lock gates the initial open, including pairing. Reauthenticate after the configured absence. Explicit wallet lock closes the engine. Erase requires separate confirmation, clears the intended device stores and cannot act on the remote host. | `__tests__/AppLock.test.ts`, `__tests__/AppLaunch.test.tsx`, `__tests__/EraseDevice.test.ts` |

## F • Funding and liquidity

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| F01 | From zero channels, a fixed receive shows the primary's just-in-time liquidity fee and net amount. Confirming and paying opens the channel. A later request reuses sufficient inbound capacity. Count funds once across each transition. | `portable/scripts/regtest.cjs`, `core/test/wallet.test.js` |
| F02 | Below 25,000 eligible sats, report waiting. With the branch capability, mixed confirmed and pending deposits can fund a first open at the floor, subject to fees. It stays unusable until confirmed. An existing channel waits for confirmed deposits before splice-in. | `portable/scripts/regtest-early-funding.cjs`, `portable/portable-tests/early-funding.test.cjs` |
| F03 | Drop or replace an input while opening. Release only verified unspent reservations, keep watching the signed funding, recognize a replacement and avoid double counting or duplicate funding across restart. | `portable/scripts/regtest-early-funding.cjs`, `portable/portable-tests/channelize.test.cjs` |

## P • Outgoing payments

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| P01 | Accept addresses, BOLT 11 and supported Bitcoin URIs. Prefer usable Lightning on unified requests. Reject mismatched amounts, fractional sats, malformed or expired invoices, wrong networks and unsupported required parameters. Recognize unsupported BOLT 12 without submitting it. | `core/test/wallet.test.js`, `__tests__/Payments.test.tsx` |
| P02 | Match recipient, method, amount, fee type, estimate, ceiling, total, expiry and warnings. Reject expired, altered, reused and wrong-wallet reviews. Quote and cancel have no spend effect. Double confirmation produces one dispatch. | `src/scenes/send/__tests__/safety.test.tsx` |
| P03 | Review an address splice at the chosen fee rate. A capable engine can spend from an already usable zero-conf channel with a warning. Legacy engines refuse it. Wait for chain evidence. Distinguish this from the unready first open in F02. | `src/scenes/send/__tests__/fee-rate.test.tsx`, `src/scenes/send/__tests__/send-max.test.tsx`, `portable/portable-tests/splice-status.test.cjs` |
| P04 | Address max uses the destination and fee rate. Lightning pay-all keeps exact debit and fee bounds independent of rounded amounts. New receipts cannot increase the reviewed debit. Reject a fixed-amount max or stale budget. | `native-tests/SendMax.js`, `portable/scripts/regtest-send-max.cjs` |
| P05 | Bare invoice and its URI stay linked across input sources and wallet switches. A pending, uncertain or paid single-use request stays held. A proven failure or completed reusable address can be reviewed again. Lost replies never trigger automatic fallback. | `src/scenes/send/__tests__/heldRequests.test.ts`, `src/scenes/send/__tests__/safety.test.tsx` |
| P06 | On a valid `bgnq` with a covering coin, an outstanding Lightning attempt must prevent a second payment by funding. Race the two commands at engine admission. Check an HTLC that can still settle after a reported failure. | `__tests__/DirectFundingInFlight.test.ts`. Add a real runtime race. |
| P07 | A known refusal before signing can offer a fresh address review. An ambiguous response or lost save after signing stays uncertain. Recover the original request identity across restart without another submission. | `__tests__/DirectFundingUnsaved.test.ts`. Add real persistence failure and restart. |
| P08 | A multi-channel payout has one stable record through restart, transaction discovery and pruning. A dropped transaction overrides a stale locked record. Failed or completed submissions never reappear as phantom pending rows. | `__tests__/CompositeSendDropped.test.ts`, `__tests__/CompositeSendRecovery.test.ts` |
| P09 | Drain shows close and sweep amounts and fees separately. Lock reviewed inputs, leave later funds alone, allow cancellation only where authorized, recover ambiguous progress by ID and honor newer reorg revisions. | `src/scenes/settings/__tests__/EmptyWallet.test.tsx`, `portable/portable-tests/drain.test.cjs` |
| P10 | Auto-pay starts off. Only a trusted camera scan or separately enabled terminal tap may qualify. Require a fixed Lightning amount, allowed warnings and total including maximum fee within the user's limit. Recheck at dispatch. | `src/scenes/send/__tests__/auto-pay.test.tsx`, `src/scenes/send/__tests__/autoPay.test.ts` |

## R • Incoming payments

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| R01 | Show fees, net, expiry and warnings. Respect approved ceilings and reject stale quotes. Issue a single request with invoice, address and direct-funding data where supported. Preserve its actual expiry. | `__tests__/ReceiveParity.test.tsx`, `portable/portable-tests/receive-requests.test.cjs` |
| R02 | Observe waiting, partial, pending and completed across Lightning, chain and direct funding. Match exact evidence and deduplicate transaction IDs. A balance change alone proves nothing. Handle expired, ambiguous and legacy requests explicitly. | `portable/portable-tests/receipts.test.cjs`, `core/test/wallet.test.js` |
| R03 | Require explicit offline choice, fixed amount, capable primary and existing capacity. Never silently change modes. Test concurrent reservations, limits and settlement with the phone closed. | `native-tests/OfflineReceive.tsx`, `portable/portable-tests/concurrent-receive.test.cjs` |
| R04 | Save offline request ID, amount, peer, mode and description before issuance. On lost acknowledgement resume the same operation. Failure to persist or removal of that peer blocks a new reservation. | `__tests__/OfflineReceiveDraft.test.ts`, `__tests__/ReceiveParity.test.tsx` |
| R05 | Watch only the visible request every two seconds in foreground. Ignore late replies after change. Reopen saved requests and stop QR, copy, share and NFC presentation when unsafe. | `src/services/useReceiveStatus.ts`, `src/scenes/receive/__tests__/presenting.test.tsx` |

## M • Management and history

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| M01 | Compare total, available, pending breakdown and receivable through deposits, splices and closes. Retain settled rows through shorter reads. Merge paid requests once and respect authoritative dropped and drain updates. Distinguish unknown fees from zero. | `__tests__/ActivityMerge.test.ts`, `core/test/wallet.test.js` |
| M02 | Allow notes on eligible settled activity only. Keep notes in their own encrypted store per wallet, network or pairing. Reject stale edits. Reassign a note only on a unique match. Check search and Requests filtering after settlement. | `src/scenes/activity/__tests__/privateNotes.test.ts`, `src/scenes/activity/__tests__/model.test.ts` |
| M03 | Add, reorder and remove primaries. Preserve retained channels, selected receive target, skipped peers and any-connected sending. In Chicory's profile apply the 1,000,000 sat fill default on the second primary when unset. | `src/scenes/settings/__tests__/PrimariesPanel.test.tsx`, `portable/scripts/regtest-primaries.cjs` |
| M04 | Distinguish refusal, saved but disconnected and reconnected. Retry setup without replacing the wallet. Show primary, channel, last funding decision and transport diagnostics without disclosing private material. | `__tests__/SettingsOutcome.test.tsx`, `__tests__/DiagnosticLog.test.ts` |

## N • Native integration and presentation

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| N01 | Native TCP and TLS, lazy Tor for onion, and fixed-target relay follow the saved profile. Reject incompatible primary choices. Network failure never changes custody mode. Test long reconnect cycles. | `__tests__/Tor.test.ts`, `portable/portable-tests/relay.test.cjs` |
| N02 | Iroh preserves endpoint identity and handles suspension, direct and relay-only connections and same-key Tor fallback. Test Porch links separately, including invalid routes. Report actual supported transports. | `native-tests/Iroh.tsx`, `portable/scripts/regtest-porch-primary.cjs` |
| N03 | Independent builds on Android and iOS provision permissions, storage and backup exclusions, verify SQLCipher and boot on Hermes. Document native prerequisites including iOS 17.5 for the current Iroh binding. | `__tests__/NativePlatform.test.ts`, `native-tests/ColdStartSeed.tsx`, `docs/DEVELOPMENT.md` |
| N04 | Camera, image, paste, keyboard and payment links preserve source and cancel behavior. Ordinary links only prefill. Drop early or replayed intents. No app-controlled string can upgrade an ordinary link into approved auto-pay. | `__tests__/Links.test.ts`, `__tests__/guards/scan.test.tsx` |
| N05 | Read supported terminal taps, suppress duplicates and respect platform restrictions. Android presents only an eligible foreground receive request. Verify stop on background or expiry. Include real hardware. | `__tests__/TapReader.test.ts`, `__tests__/TapPresenter.test.ts`, `docs/TAP-TO-PAY.md` |
| N06 | Pay a pubky via optional discovery. Prefer compatible unexpired Lightning endpoints, disclose lookup and trust, preserve amount across eligible pre-review alternatives and require review. No auto-pay or post-dispatch fallback. | `src/scenes/send/__tests__/pubky-send.test.tsx`, `native/paykit-lookup` |
| N07 | Keep accessible confirmation, masked amounts, units, privacy cover, screen-reader warnings and reduced motion in Chicory. Expose sufficient state for equivalent independent controls without prescribing graphics or gestures. | `__tests__/A11yCoverage.test.tsx`, `__tests__/NativePrivacyCover.test.ts`, `__tests__/WalletSurface.test.tsx` |

## C • Paired phone

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| C01 | Claim an unexpired invitation, compare six digits and require host approval. Reconnect with the same enrollment. Bind wallet ID, host, network and device. Return to the existing phone wallet without changing its funds. | `__tests__/ControllerSession.test.tsx`, `host/server/phone-pairing.test.js` |
| C02 | Allow snapshots, ordinary receive, status and request import. Require an active spend grant for max, review and dispatch. Revoke between review and send. Reject management, seed access, drain and cross-wallet responses on both sides. | `src/services/controllerWallet.ts`, `host/server/controller-wallet.js` |
| C03 | A disconnected cached view is read-only, per enrollment, sanitized and bounded to 50 rows and 64 KiB. Check live status on resume, clear on revocation and surface ambiguous sends without replay. | `__tests__/ControllerSnapshot.test.tsx`, `__tests__/ControllerTransport.test.ts` |
| C04 | Alerts require explicit opt-in and provider support. Verify permission denial, disabling and reconnect. Check Android receipt detail preference separately. A push never constitutes payment proof. | `__tests__/ControllerReceiptAlerts.test.tsx`, `host/scripts/regtest/phone-payments.cjs` |

## H • Additional host qualification

| ID | Required observation | Starting evidence |
| --- | --- | --- |
| H01 | Test manager-specific create versus import, explicit recovery reveal, first-open backup, amount semantics, receipt registration and durable address sends. Reject unsupported combinations before mutation. Verify cross-route protection end to end. | `desktop/web/platform/walletClient.ts`, `host/server/browser-wallet.js` |
| H02 | Packaged desktop keeps Electron isolation, local authentication, encrypted storage, one-shot permissions and its own backup model. Load SDK exports without a physical core source tree. Record version plus integrity in qualification evidence. | `desktop/docs/desktop-qualification.md`, `desktop/scripts/qualification/evidence.mjs` |
| H03 | Hosted web and phone RPC use compatible builds in the final container. Preserve the server's permission allowlist, per-request grants and origin rules. Verify the host's actual recovery scope independently. | `host/docker/Dockerfile`, `host/docs/regtest.md`, `host/server/phone-pairing.test.js` |
