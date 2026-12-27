/**
 * A channel that takes no payments because of a transfer it had already taken
 * in (coreyphillips/beignet#2248).
 *
 * With a trusted primary a deposit is in the channel before it confirms. Until
 * then its coins can still be spent elsewhere, and the channel then rests on a
 * transaction that can never confirm. From the first confirmation of that other
 * spend the engine takes no payments over the channel, and says so in its log,
 * from which a host puts `fundingCheck` on the channel's row. From the sixth it
 * holds the channel: the row carries `fundingConflict`, and what was in the
 * channel before leaves the Lightning balance for `conflictedSats`.
 *
 * This is the one place that tells the four cases apart, in this order: held
 * with a way out, held without one, only being checked, and put back by both
 * nodes together (`lfbw.lastSplice`, coreyphillips/beignet#760), which is told
 * only when it is none of the others.
 */

const OPEN = new Set(["NORMAL", "SPLICING"]);
const OVER = new Set(["CLOSED", "FORCE_CLOSED"]);
/** Open, also while its peer is away. A closing or failed channel has a place of its own in the balance. */
const isOpen = (c) => OPEN.has(c.state === "AWAITING_REESTABLISH" ? c.preReestablishState : c.state);
const isHeld = (c) => !!c.fundingConflict && isOpen(c);
const isChecked = (c) => !c.fundingConflict && !!c.fundingCheck && c.htlcUsable === false && isOpen(c);
const hasExit = (c) => c.fundingConflict.exit === "earlier-funding-close";
/**
 * Since a restore or a fault nobody has confirmed the channel's last state. Its
 * row still names the way out, but the engine closes it only for an owner who
 * accepts the risk of losing all of it, which no app should ask for here.
 */
const isUnproven = (c) => !!(c.restoreRecencyUnproven || c.reestablishRecencyUnproven || c.reestablishSecretMissing);
const canClose = (c) => hasExit(c) && !isUnproven(c);

/** "held", "checking", or null when no channel is either. */
export const holdState = (channels) =>
  channels.some(isHeld) ? "held" : channels.some(isChecked) ? "checking" : null;
/** Whether this channel takes no payments because of a transfer that was cancelled, or may be. */
export const onHold = (channel) => isHeld(channel) || isChecked(channel);

/** Why the engine refuses the close that would end a hold. Its text is for a log, this word for an app. */
const BLOCKED = [
  ["a later commitment was signed", "used-since"],
  ["signature was not kept", "not-kept"],
  ["earlier splice is still unconfirmed", "earlier-unconfirmed"],
  ["already spent by", "spent"],
];
const blockedBy = (why) => BLOCKED.find(([words]) => String(why ?? "").includes(words))?.[1] ?? "other";

/** The cancelled transaction of a channel, and the ones taken in on top of it, which spend its output. */
function cancelledFundings(channel) {
  const { spliceTxid } = channel.fundingConflict ?? channel.fundingCheck;
  const fundings = [...(channel.previousFundingTxids ?? []), channel.fundingTxid, channel.pendingSpliceTxid];
  const at = fundings.indexOf(spliceTxid);
  return at < 0 ? [spliceTxid] : fundings.slice(at).filter(Boolean);
}

/**
 * What the one cancelled transaction had moved, or 0 where the balance cannot
 * tell: several of them were cancelled, or the engine's figure is missing or
 * still counts it. Each row is rounded down by itself, so less than a sat for
 * each channel is no movement.
 */
function movedSats(held, liveSats, heldSats, includesCancelled) {
  if (heldSats === undefined || includesCancelled) return 0;
  if (new Set(held.flatMap(cancelledFundings)).size > 1) return 0;
  return Math.abs(liveSats - heldSats) < held.length ? 0 : liveSats - heldSats;
}

/**
 * What was cancelled: by what it had moved, else by the payer's receipt, else
 * only that it moved something. The engine's figure stops at 0, where it says
 * that something came in but not how much.
 */
function cancelledTransfer(channels, moved, heldSats, receipts) {
  if (moved && heldSats > 0) return { kind: moved > 0 ? "deposit" : "payment", sats: Math.abs(moved) };
  const txids = new Set(channels.flatMap(cancelledFundings));
  const deposits = [...(receipts?.values() ?? [])].filter((r) => r.status !== "REVERTED" && txids.has(r.fundingTxid));
  if (deposits.length === 0) return { kind: moved ? "deposit" : "transfer" };
  const known = deposits.every((r) => r.amountSats > 0);
  return { kind: "deposit", ...(known ? { sats: deposits.reduce((sum, r) => sum + r.amountSats, 0) } : {}) };
}

/**
 * `snapshot.fundingHold`, or null when no channel is held or being checked.
 * `channels` are the wallet's bitcoin channels, `balance` is GET /balance and
 * `receipts` the payments that funded the channel directly.
 */
export function readFundingHold({ channels, balance, receipts }) {
  const held = channels.filter(isHeld);
  const checked = channels.filter(isChecked);
  if (held.length + checked.length === 0) return null;
  const rows = held.length > 0 ? held : checked;
  const liveSats = rows.reduce((sum, c) => sum + (c.localBalanceSats || 0), 0);
  // The engine counts what was there before the transfer. For one that it took
  // in without a record it can only count the channel as it is. A balance read
  // before the hold came has no such figure, and that is not a figure of 0.
  const includesCancelled = held.length > 0 && balance?.conflictedIncludesSplice === true;
  const heldSats = Number.isSafeInteger(balance?.conflictedSats) ? balance.conflictedSats : undefined;
  const sats = held.length > 0 ? heldSats : liveSats;
  const moved = held.length > 0 ? movedSats(held, liveSats, heldSats, includesCancelled) : 0;
  return {
    state: held.length > 0 ? "held" : "checking",
    ...(sats === undefined ? {} : { sats }),
    ...(includesCancelled ? { includesCancelled: true } : {}),
    cancelled: cancelledTransfer(rows, moved, heldSats, receipts),
    ...(held.length > 0 ? { exit: held.some(canClose) ? "close" : "none" } : {}),
    channels: [...held, ...checked].map((c) => {
      const { spliceTxid, conflictTxid, depth, exitBlockedBy } = c.fundingConflict ?? c.fundingCheck;
      return {
        channelId: c.channelId,
        state: isHeld(c) ? "held" : "checking",
        ...(!isHeld(c) ? {} : canClose(c) ? { exit: "close" }
          : { exit: "none", blockedBy: hasExit(c) ? "unproven" : blockedBy(exitBlockedBy) }),
        txid: spliceTxid,
        conflictTxid,
        ...(!isHeld(c) && Number.isSafeInteger(depth) ? { confirmations: depth } : {}),
        ...(c.htlcCount > 0 ? { paymentsUnderWay: c.htlcCount } : {}),
      };
    }),
  };
}

// --- the history

/** A deposit's failed row. The wallet remembers it as it does a completed one. */
export const isCancelledDeposit = (row) =>
  row.status === "failed" && row.dropped === true &&
  row.receiveStatus?.method === "direct-funding" && !!row.receiveStatus.fundingTxid;

/** Two rows of one deposit: its request's, and the one it has of its own while something else pays that. */
export const isSameDeposit = ({ receiveStatus: a }, { receiveStatus: b }) =>
  a?.method === "direct-funding" && b?.method === "direct-funding" &&
  !!a.fundingTxid && a.fundingTxid === b.fundingTxid;

/**
 * The transactions of deposits that can no longer confirm. The engine's receipt
 * of one says PAID for good. A held channel says better while it lasts, and
 * after it the host in the receipt, or what this wallet remembers in `rows`,
 * unless an open channel holds the deposit after all.
 */
export function cancelledDeposits({ channels, receipts, rows }) {
  const cancelled = new Set([...rows].filter(isCancelledDeposit).map((row) => row.receiveStatus.fundingTxid));
  for (const c of channels)
    if (!OVER.has(c.state) && !c.fundingConflict)
      for (const txid of [...(c.previousFundingTxids ?? []), c.fundingTxid]) cancelled.delete(txid);
  for (const receipt of receipts?.values() ?? []) if (receipt.cancelled) cancelled.add(receipt.fundingTxid);
  for (const c of channels) if (c.fundingConflict) for (const txid of cancelledFundings(c)) cancelled.add(txid);
  return cancelled;
}

const nothingReceived = { phase: "waiting", receivedSats: 0, confirmedSats: 0, pendingSats: 0 };

/** Turns a remembered payment into the failed row of a deposit that was cancelled, and back if it is in the channel after all. */
export function settleDeposit(row, cancelled) {
  if (row.receiveStatus?.method !== "direct-funding" || !row.receiveStatus.fundingTxid) return;
  if (cancelled.has(row.receiveStatus.fundingTxid)) {
    if (row.status === "completed")
      Object.assign(row, { title: "Deposit cancelled", status: "failed", dropped: true, receiveStatus: { ...row.receiveStatus, ...nothingReceived } });
  } else if (isCancelledDeposit(row)) {
    delete row.dropped;
    const { amountSats } = row;
    Object.assign(row, { title: "Payment received", status: "completed",
      receiveStatus: { ...row.receiveStatus, phase: "completed", receivedSats: amountSats, confirmedSats: amountSats } });
  }
}

/** What to show of the deposit made for `request`, from its remembered row or its receipt. Null when it was not cancelled, or for no known amount. */
export function cancelledDepositRow({ request, receipt, known, cancelled }) {
  const kept = known && isCancelledDeposit(known) ? known : null;
  const fundingTxid = kept?.receiveStatus.fundingTxid ?? receipt?.fundingTxid;
  const amountSats = kept?.amountSats ?? receipt?.amountSats ?? request.amountSats;
  if (!cancelled?.has(fundingTxid) || !(amountSats > 0)) return null;
  return {
    kind: "received", title: "Deposit cancelled", description: request.description || "", amountSats,
    feeSats: 0, feeKnown: false, feeEstimated: false, status: "failed", dropped: true,
    timestamp: kept?.timestamp ?? receipt.paidAt ?? request.createdAt ?? 0,
    receiveStatus: { ...nothingReceived, method: "direct-funding", paymentHash: request.paymentHash, fundingTxid, txids: [] },
  };
}

// --- what it says

const sats = (n) => `${Number(n).toLocaleString("en-US")} sats`;
const because = (hold) => `because a ${hold.cancelled.kind} was cancelled before it confirmed`;
/** The other spend is in a block already, so waiting does not make a payment work. */
const UNLIKELY = "It will probably not confirm, because its coins were spent elsewhere. This is settled in about an hour.";

/** The hold among the wallet's notes. */
export function fundingHoldNote(hold) {
  if (hold.state === "checking")
    return `${hold.sats > 0 ? `${sats(hold.sats)} are in a channel that` : "Your channel"
    } takes no payments while a ${hold.cancelled.kind} is being checked. ${UNLIKELY}`;
  if (!(hold.sats > 0))
    return `Your channel is on hold, ${because(hold)}.${hold.sats === 0 ? " None of your money is in it." : ""}`;
  return `${sats(hold.sats)} are on hold, ${because(hold)}. ${
    hold.exit === "none"
      ? "The wallet cannot close the channel safely right now."
      : hold.channels.some((c) => c.exit === "none")
        ? "They are in more than one channel, and a force close gets back only a part of them."
        : "Force close the channel to get them back, less the network fees."
  }`;
}

/** Why a payment cannot be made that the money on hold would cover, or that needs the channel at all. */
export function heldSendMessage(hold, sendableSats, { feesIncluded = false } = {}) {
  const checking = hold.state === "checking";
  if (sendableSats > 0)
    return `You can send up to ${sats(sendableSats)} right now${feesIncluded ? ", fees included" : ""}. The rest is ${
      checking ? `in a channel that takes no payments while a ${hold.cancelled.kind} is being checked` : `on hold, ${because(hold)}`
    }.`;
  if (checking) return `This channel takes no payments while a ${hold.cancelled.kind} is being checked. ${UNLIKELY}`;
  return hold.sats > 0
    ? `This money is on hold, ${because(hold)}. See Settings, Channel recovery.`
    : `Your channel is on hold, ${because(hold)}, so nothing can be sent right now. See Settings, Channel recovery.`;
}

/** What a payment of everything that can be sent leaves behind. */
export const heldBackMessage = (hold) =>
  hold.state === "checking"
    ? `${sats(hold.sats)} stay in this wallet. Their channel takes no payments while a ${hold.cancelled.kind} is being checked.`
    : `${sats(hold.sats)} stay in this wallet. They are on hold, ${because(hold)}.`;

/** Why the wallet can be neither emptied nor its channel closed by both nodes together. */
export const heldDrainMessage = (hold) =>
  hold.state === "checking"
    ? `This channel cannot be emptied while a ${hold.cancelled.kind} is being checked. ${UNLIKELY}`
    : `This channel is on hold, ${because(hold)}. It cannot be emptied or closed together with your primary node. See Settings, Channel recovery.`;

const isWhat = (state) => (state === "checking" ? "being checked" : "on hold");
/** Why a receive needs a new channel, given `holdState()`. */
export const heldReceiveMessage = (state) => `Your channel is ${isWhat(state)}, so this payment needs a new one.`;
/** Why it cannot be made when the engine's invoice names no way to one. */
export const heldUnpayableMessage = (state) =>
  `Your channel is ${isWhat(state)}, so this wallet cannot be paid over Lightning right now.`;
/** What coins on chain do meanwhile, when no other channel can take them in. */
export const heldOnChainMessage = (state) => `They stay on chain while your channel is ${isWhat(state)}.`;
