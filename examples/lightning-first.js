// Run with "node examples/lightning-first.js". No credentials, network or real funds.
import { createInterface } from "node:readline/promises";
import { DemoWalletClient, formatSats } from "@beignet/wallet-core";

const wallet = new DemoWalletClient();
const sats = (amount) => `${formatSats(amount)} ${amount === 1 ? "sat" : "sats"}`;

// Real apps create only on explicit first use and reopen by saved wallet ID.
const { name } = await wallet.createWallet({ name: "Coffee cart", network: "regtest" });
console.log(`\n${name} · offline preview · simulated funds only`);
const { balance, primary } = await wallet.snapshot();
console.log(`Available ${sats(balance.availableSats)} · pending ${sats(balance.pendingSats)}`);
console.log(`Primary ${primary.connected ? "connected" : "disconnected"} (simulated)`);

// Request a payment. The demo only issues non-payable links.
const quote = await wallet.quoteReceive({ amountSats: 2500, description: "Two coffees" });
console.log(`\nRequest ${sats(quote.amountSats)} · fee ${sats(quote.feeSats)} · net ${sats(quote.netSats)}`);
for (const warning of quote.warnings) console.log(warning);
if (!wallet.demo || quote.feeSats !== 0) throw Error("Expected a free preview request.");
const request = await wallet.receive(quote);
const receipt = await wallet.getReceiveStatus(request);
console.log(`${receipt.phase} · ${request.uri}`);

// A separate outgoing payment. Preparing it does not spend anything.
const review = await wallet.prepareSend({ request: "demo:coffee", amountSats: 1200 });
console.log(`\nPay ${review.destination} · ${review.route} · ${sats(review.amountSats)}`);
console.log(`${review.feeLabel} ${sats(review.feeSats)} · total up to ${sats(review.totalSats)}`);
console.log(`Expires ${new Date(review.expiresAt).toLocaleTimeString()}`);
for (const warning of review.warnings) console.log(warning);

console.log("Type PAY to simulate this payment, or press Enter to skip.");
const terminal = createInterface({ input: process.stdin });
let confirmed = false;
for await (const answer of terminal) {
  confirmed = answer === "PAY";
  break;
}
terminal.close();

if (confirmed) {
  const result = await wallet.send(review);
  console.log(result.status, result.message);
  // A pending or uncertain payment may still settle. Check activity and never auto-retry.
} else {
  console.log("Payment skipped.");
}

const after = await wallet.snapshot();
console.log(`\nAvailable ${sats(after.balance.availableSats)}`);
for (const row of after.activity.filter((item) => [review.id, request.id].includes(item.id))) {
  console.log(`${row.kind} · ${sats(row.amountSats)} · ${row.status}`);
}
