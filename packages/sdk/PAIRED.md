# Open an approved wallet from a paired device

Use `@beignet/sdk/paired` when a wallet runs on a host with Chicory's controller protocol. The app supplies an authenticated transport for one enrolled device. The SDK only sends scoped status and wallet commands through that transport.

## Enroll the device

Call `parseControllerInvitation(scannedText)` on a pairing QR. It validates the v1 `chicory://pair` fields, endpoints and expiry in Unix milliseconds. Keep payment scans separate. The returned `invite` is a one-use secret. Keep it out of storage, telemetry and logs.

The app must verify the intended host, pin its public key, protect the device key, establish the authenticated channel and claim the invitation. Show the comparison code on both devices and have the owner approve the requested access on the host. Save the public `host`, `network` and `walletId` as the controller profile. Keep any required connection hints with your transport.

## Open the wallet

```ts
import { createWalletApp } from "@beignet/sdk";
import {
  controllerStatus, paired, type ControllerProfile, type ControllerTransport,
} from "@beignet/sdk/paired";

export async function openPaired(profile: ControllerProfile, transport: ControllerTransport) {
  const status = await controllerStatus(profile, transport);
  if (status.state === "pending") return status;

  const app = createWalletApp({
    network: profile.network,
    adapter: paired({ ...profile, transport }),
  });
  const wallet = await app.open({ id: profile.walletId });
  return { state: "opened" as const, app, wallet };
}
```

Check `wallet.getState().phase` before displaying a live balance. Subscribe to `capabilities.canSpend` to update payment controls. Use `wallet.snapshot()` for an immediate read. Call `await app.close()` before shutting down the app-owned transport.

The transport implements `request(command, signal?)`. Send one authenticated command, return its decoded result or reject on error. Apply deadlines and response limits. Never replay a payment after reconnecting. A status request carries `op: "status"`, `network` and `walletId`. Wallet commands use `op: "wallet"` and add `action` and `args`. The transport must verify the remote peer for every connection. The SDK cannot authenticate a peer from a status response.

## Access and failures

- `app.list()` includes only the approved wallet. The adapter checks the grant before each wallet command. The host must independently check the device identity, wallet, network and current permission at dispatch. It owns durable payment history and duplicate prevention.
- With spending disabled, the device can read activity and issue, import and track ordinary receive requests. Spending requires a fresh grant and a one-use review. Show the destination, amount, route and fee to the user before calling `wallet.send(review)`.
- A lost or malformed send response yields `status: "uncertain"`. Check Activity on the host before considering another payment. A rejected preflight sends no wallet command.
- Wallet creation, restoration, backups, primary settings, diagnostics, drains and node operations stay on the host. This adapter disables offline receive and direct-funding sends because the controller status does not advertise their safeguards.
- Closing a session leaves the host grant intact. The app handles revocation, transport teardown and removal of device credentials.
