import { readAsset, readConversion, switchRow } from "./assets.js";

const DAY = 86400000;
/** The preview's assets. They are made up, and the second names no decimals, as a real one may not. */
export const DEMO_ASSETS = [
  { assetId: "de0d011a".repeat(8), name: "Demo Dollar", ticker: "DEMO", decimals: 2, source: "preview" },
  { assetId: "901d7e57".repeat(8), name: "Loyalty points", ticker: "POINTS", source: "preview" },
].map((asset) => readAsset(asset));

/** What the preview holds of an asset, and the rows that say how it got there. */
export function demoHolding(unit, now) {
  const [bought, received, sent] = unit.decimals ? ["150000", "25000", "420"] : ["1500", "250", "42"];
  const boughtFor = 250000;
  const totalUnits = String(BigInt(bought) + BigInt(received) - BigInt(sent));
  const payment = (number, kind, description, units, timestamp) => ({
    id: `demo-asset-${number}`,
    kind,
    title: kind === "sent" ? "Payment sent" : "Payment received",
    description,
    amountSats: Number((BigInt(units) * BigInt(boughtFor)) / BigInt(bought)),
    feeSats: 0,
    feeKnown: false,
    status: "completed",
    timestamp,
    reference: `demo-asset-${number}`,
    asset: { unit, units },
  });
  return {
    balance: {
      totalUnits,
      availableUnits: totalUnits,
      receivableUnits: String(BigInt(totalUnits) * 2n),
      sendablePayments: 40,
      onChainUnits: "0",
    },
    rows: [
      payment(1, "received", "Friday funds", received, now - DAY / 24),
      payment(2, "sent", "Morning coffee", sent, now - DAY),
      switchRow(
        readConversion({
          id: "demo-switch", phase: "done", gives: { sats: boughtFor }, gets: { unit, units: bought },
          feeSats: 420, txid: "5e".repeat(32), at: now - 2 * DAY,
        }),
      ),
    ],
  };
}
