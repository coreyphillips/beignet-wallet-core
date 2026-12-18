// Run with Node.js. No network, credentials, funds or private dependencies.
import { createInterface } from "node:readline/promises";
import { createWalletApp, formatSats } from "@beignet/sdk";
import { demo } from "@beignet/sdk/demo";

const app = createWalletApp({ network: "regtest", adapter: demo() });
const wallet = await app.create({ name: "Coffee cart" });
const sats = n => `${formatSats(n)} ${n === 1 ? "sat" : "sats"}`;
try {
  console.log("Coffee cart · demo · simulated funds only");
  console.log("Available", sats(wallet.getState().snapshot.balance.availableSats));

  const quote = await wallet.quoteReceive({ amountSats: 2500, description: "Two coffees" });
  console.log("Request", sats(quote.amountSats), "· fee", sats(quote.feeSats), "· net", sats(quote.netSats));
  for (const warning of quote.warnings) console.log(warning);
  if (wallet.mode !== "demo" || quote.feeSats !== 0) throw Error("Expected a free demo request.");
  const request = await wallet.receive(quote);
  console.log((await wallet.getReceiveStatus(request)).phase, request.uri);

  const review = await wallet.prepareSend({ request: "demo:coffee", amountSats: 1200 });
  console.log("Pay", review.destination, "·", review.route, "·", sats(review.amountSats));
  console.log(review.feeLabel, sats(review.feeSats), "· total up to", sats(review.totalSats));
  console.log("Expires", new Date(review.expiresAt).toLocaleTimeString());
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
    // Never automatically retry or change routes on pending or uncertain results.
  } else {
    console.log("Payment skipped.");
  }

  const after = await wallet.snapshot();
  console.log("Available", sats(after.balance.availableSats));
  for (const item of after.activity.filter(row => [review.id, request.id].includes(row.id)))
    console.log(item.kind, sats(item.amountSats), item.status);
} finally {
  await app.close();
}
