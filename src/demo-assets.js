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

export const worth = (unit, units) => Number((BigInt(units) * BigInt(boughtFor)) / BigInt(bought(unit)));
/** What an invoice takes of an asset, and what it costs to send it. Both round up. */
const costOf = (unit, sats) => String((BigInt(sats) * BigInt(bought(unit)) + BigInt(boughtFor) - 1n) / BigInt(boughtFor));
const feeOf = (units) => String((BigInt(units) + 199n) / 200n);
export const demoBalance = (totalUnits, receivableUnits) =>
  ({ totalUnits, availableUnits: totalUnits, receivableUnits, sendablePayments: 40, onChainUnits: "0" });

export const demoRow = ({ id, kind, status = "completed", ...row }) => ({
  id,
  kind,
  title: kind === "sent" ? "Payment sent" : kind === "received" ? "Payment received" : "Payment request",
  feeSats: 0,
  feeKnown: false,
  feeEstimated: false,
  status,
  reference: id,
  ...row,
});

/** What the preview holds of an asset, and the rows that say how it got there. */
export function demoHolding(unit, now) {
  const [received, sent] = unit.decimals ? ["25000", "420"] : ["250", "42"];
  const totalUnits = String(BigInt(bought(unit)) + BigInt(received) - BigInt(sent));
  const payment = (number, kind, description, units, timestamp) =>
    demoRow({ id: `demo-asset-${number}`, kind, description, amountSats: worth(unit, units), timestamp, asset: { unit, units } });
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

/** The bitcoin that goes along with the preview's payment. */
const CARRIER_SATS = 354;
export const DEMO_SEND_ENDS = new Map([["paid", "completed"], ["failed", "failed"], ["uncertain", "uncertain"], ["refused", null]]);
/** What the preview's payment takes: for an invoice of so many sats, or of so many units where it names none. */
export function demoPrice(unit, { sats, units = costOf(unit, sats) }) {
  const feeUnits = feeOf(units);
  return {
    amountSats: sats ?? worth(unit, units),
    units, feeUnits, totalUnits: String(BigInt(units) + BigInt(feeUnits)),
    carrierSats: CARRIER_SATS,
  };
}

// When the preview's request is paid after it was made, and when its payer
// takes the units back.
const PAID_AFTER = 5000;
const TAKEN_BACK_AFTER = 20000;
export const DEMO_RECEIVE_ENDS = new Set(["paid", "expired", "lost"]);
/** How the preview's request stands some time after it was made. */
export function demoRequest({ at, ends, expiresAt }, now) {
  if (ends === "expired" || now - at < PAID_AFTER) return now < expiresAt ? "waiting" : "expired";
  return ends === "lost" && now - at >= TAKEN_BACK_AFTER ? "lost" : "paid";
}
