import { readAsset, readConversion, readQuote, switchRow } from "./assets.js";

const DAY = 86400000;
/** The preview's assets. They are made up, and the second names no decimals, as a real one may not. */
export const DEMO_ASSETS = [
  { assetId: "de0d011a".repeat(8), name: "Demo Dollar", ticker: "DEMO", decimals: 2, source: "preview" },
  { assetId: "901d7e57".repeat(8), name: "Loyalty points", ticker: "POINTS", source: "preview" },
].map((asset) => readAsset(asset));

/** The preview's one price: what it once bought of an asset, and for how many sats. */
const bought = (unit) => (unit.decimals ? "150000" : "1500");
const boughtFor = 250000;
const FEE_SATS = 420;
/** The bitcoin that stays under an asset's units and comes back with them. */
const KEEPS_SATS = 1000;

const worth = (unit, units) => Number((BigInt(units) * BigInt(boughtFor)) / BigInt(bought(unit)));
export const demoBalance = (totalUnits, receivableUnits) =>
  ({ totalUnits, availableUnits: totalUnits, receivableUnits, sendablePayments: 40, onChainUnits: "0" });

/** What the preview holds of an asset, and the rows that say how it got there. */
export function demoHolding(unit, now) {
  const [received, sent] = unit.decimals ? ["25000", "420"] : ["250", "42"];
  const totalUnits = String(BigInt(bought(unit)) + BigInt(received) - BigInt(sent));
  const payment = (number, kind, description, units, timestamp) => ({
    id: `demo-asset-${number}`,
    kind,
    title: kind === "sent" ? "Payment sent" : "Payment received",
    description,
    amountSats: worth(unit, units),
    feeSats: 0,
    feeKnown: false,
    status: "completed",
    timestamp,
    reference: `demo-asset-${number}`,
    asset: { unit, units },
  });
  return {
    balance: demoBalance(totalUnits, String(BigInt(totalUnits) * 2n)),
    rows: [
      payment(1, "received", "Friday funds", received, now - DAY / 24),
      payment(2, "sent", "Morning coffee", sent, now - DAY),
      switchRow(
        readConversion({
          id: "demo-switch", phase: "done", gives: { sats: boughtFor }, gets: { unit, units: bought(unit) },
          feeSats: FEE_SATS, txid: "5e".repeat(32), at: now - 2 * DAY,
        }),
      ),
    ],
  };
}

/** The preview's price for all it holds, in bitcoin or in one asset. Null when nothing is left after the fee. */
export function demoQuote(id, { unit, units, sats }, to, now) {
  const got = to && (BigInt(sats - FEE_SATS - KEEPS_SATS) * BigInt(bought(to))) / BigInt(boughtFor);
  const review = readQuote(
    {
      quoteId: id,
      gives: unit ? { unit, units } : { sats },
      getsAbout: to ? { unit: to, units: String(got) } : { sats: worth(unit, units) + KEEPS_SATS - FEE_SATS },
      feeSats: FEE_SATS,
      ...(to ? { keepsSats: KEEPS_SATS, receiveUnits: String(got / 2n) } : {}),
      expiresAt: now + 60000,
    },
    to?.assetId ?? null,
  );
  return review && { ...review, warnings: [{ code: "PREVIEW", message: "Preview only. No real money moves." }] };
}

// What the preview's switch goes through by how it ends, when each step begins,
// and how long a block takes.
const PATHS = new Map([
  ["done", ["starting", "agreeing", "confirming", "done"]],
  ["returned", ["starting", "agreeing", "cancelling", "returned"]],
  ["closed", ["starting", "agreeing", "confirming", "closed"]],
  ["stuck", ["starting", "agreeing", "confirming", "stuck"]],
  ["uncertain", ["uncertain"]],
]);
const STEPS_AT = [0, 2000, 5000, 20000];
const BLOCK_MS = 5000;
export const demoEnds = (ends) => PATHS.has(ends);
/** The preview's switch as it stands some time after its start. */
export function demoSwitch({ review, ends, txid, at }, now) {
  const path = PATHS.get(ends);
  const step = Math.min(STEPS_AT.filter((time) => time <= now - at).length, path.length) - 1;
  const mined = path[2] === "confirming" && step >= 2;
  return readConversion({
    id: review.id,
    phase: path[step],
    gives: review.gives,
    gets: review.getsAbout,
    feeSats: review.feeSats,
    ...(mined ? { txid, confirmations: Math.min(Math.floor((now - at - STEPS_AT[2]) / BLOCK_MS), 3), needed: 3 } : {}),
    at,
  });
}
