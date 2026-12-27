import assert from "node:assert/strict";
import { appStore, assetWallet, both, HASH, holdsBitcoin, NOW } from "./asset-fixture.js";
import { bech32Encode, convertBits } from "../src/payment-uri.js";

// A wallet whose record does not say `assets: true`, on an engine that has marked the invoice of a request.
both("a wallet without assets keeps its saved request, whatever its engine marks", async (options) => {
  const bolt11 = bech32Encode("lnbc7u", new Array(111).fill(3));
  const address = bech32Encode("bc", [0, ...convertBits(new Array(20).fill(7), 8, 5, true)]);
  const request = {
    id: "request-1", paymentHash: HASH, bolt11, address, uri: `bitcoin:${address}?amount=0.00070000&lightning=${bolt11}`,
    amountSats: 70000, description: "Lunch", createdAt: NOW, expiresAt: NOW + 3600000,
  };
  for (const assets of [undefined, false]) {
    const { client } = assetWallet({
      ...holdsBitcoin, "/receive/requests": { requests: [request] },
      "/receive/onchain": { receivedSats: 0, confirmedSats: 0, pendingSats: 0, txids: [] }, "/direct-funding/received": [], "/channel-send/list": [],
      "/invoices": [{ paymentHash: HASH, bolt11, amountSats: 70000, description: "Lunch", createdAt: NOW, expiry: 3600, status: "PENDING", auxiliary: true }],
    }, { ...options, store: appStore(), assets });
    const { activity } = await client.snapshot();
    const [row] = activity.filter(({ paymentHash }) => paymentHash === HASH);
    assert.deepEqual([row.kind, row.status, row.receiveRequest.address], ["request", "pending", address]);
  }
});
