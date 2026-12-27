/**
 * What a lightning-first wallet's page says, derived once from what the
 * daemon and the manager report (the pattern of lib/recovery.js).
 *
 * A lightning-first wallet has one balance the user sees. Underneath it are
 * three kinds of sats: spendable over Lightning now, arriving (on-chain
 * deposits waiting to confirm, confirmed deposits waiting to move into the
 * home channel, channel funding not yet usable), and receivable (the primary's
 * side of the home channel). This module is where those three are told
 * apart, so every card reads them the same way.
 */

import { heldOnChainMessage, holdState, onHold } from './funding-hold.js';

// The manager moves confirmed on-chain funds into the home channel at or
// above this (manager/server/lfbw.js CHANNELIZE_FLOOR_SATS).
export const CHANNELIZE_FLOOR_SATS = 25000;
// Headroom asked of a JIT provisioning so the channel is not exhausted by
// the very payment that created it.
export const INBOUND_HEADROOM_SATS = 10000;
/** How long a splice revert stays on the page after it happened. */
export const REVERT_NOTE_MS = 60 * 60 * 1000;
/** How long the wallet waits after a failed channelize pass before trying again. */
export const CHANNELIZE_RETRY_MS = 2 * 60 * 1000;

const CLOSED = new Set(['CLOSED', 'FORCE_CLOSED']);
export const isClosed = (c) => CLOSED.has(c.state);
const usable = (c) => (c.htlcUsable != null ? !!c.htlcUsable : c.state === 'NORMAL');

/**
 * The primaries' pubkeys a record names: the ranked list when the engine
 * ranks several (coreyphillips/beignet#1924), else the one scalar primary.
 */
export function primaryKeys(lf) {
	if (!lf) return [];
	if (Array.isArray(lf.primaries) && lf.primaries.length > 0)
		return lf.primaries.map((p) => p.pubkey).filter((k) => typeof k === 'string');
	return lf.primaryPubkey ? [lf.primaryPubkey] : [];
}

/**
 * The peers a wallet still holds channels with that are not ranked primaries:
 * the engine's `retainedPeers`, else the one previous primary a manager
 * recorded when the primary was re-pointed.
 */
export function retainedKeys(lf) {
	if (!lf) return [];
	if (Array.isArray(lf.retainedPeers))
		return lf.retainedPeers.map((p) => p && p.pubkey).filter((k) => typeof k === 'string');
	return lf.previousPrimary && lf.previousPrimary.pubkey ? [lf.previousPrimary.pubkey] : [];
}

const keySet = (primaryPubkey) =>
	new Set(Array.isArray(primaryPubkey) ? primaryPubkey : primaryPubkey ? [primaryPubkey] : []);

/**
 * The channels that hold bitcoin. One that carries an asset takes no payment in
 * bitcoin, and the sats under its units are in no figure of the wallet.
 */
export const bitcoinChannels = (channels) => (channels || []).filter((c) => c.auxiliary !== true);

/** The wallet's bitcoin channels with its primary (or any of several), live ones only. */
export function primaryChannels(channels, primaryPubkey) {
	const keys = keySet(primaryPubkey);
	return bitcoinChannels(channels).filter((c) => keys.has(c.peerPubkey) && !CLOSED.has(c.state));
}

/**
 * The one usable channel with the primary, or null. With several primaries
 * the usable channel holding the largest local balance, so a send out of
 * one channel leaves from the one that can carry the most.
 */
export function homeChannel(channels, primaryPubkey) {
	const candidates = primaryChannels(channels, primaryPubkey).filter(usable);
	if (!Array.isArray(primaryPubkey) || primaryPubkey.length <= 1) return candidates[0] || null;
	return candidates.sort((a, b) => (b.localBalanceSats || 0) - (a.localBalanceSats || 0))[0] || null;
}

/**
 * The wallet's live channels with its PREVIOUS primary (the manager records
 * one when the primary is re-pointed and forgets it once these are gone):
 * their balance is part of Total and must stay findable on the page.
 */
export function previousPrimaryChannels(channels, previousPrimary) {
	if (Array.isArray(previousPrimary)) return primaryChannels(channels, previousPrimary);
	if (!previousPrimary || !previousPrimary.pubkey) return [];
	return primaryChannels(channels, previousPrimary.pubkey);
}

/**
 * What the wallet can receive over its live channels as they stand: the
 * usable channels with the current primary and, after a re-point, with the
 * previous one. That channel stays open and keeps receiving until it is
 * moved, so a receive it can take needs no provisioning (wallet-core #18).
 */
export function receivableSats(channels, primaryPubkey, previousPrimary) {
	return [...primaryChannels(channels, primaryPubkey), ...previousPrimaryChannels(channels, previousPrimary)]
		.filter(usable)
		.reduce((sum, c) => sum + (c.remoteBalanceSats || 0), 0);
}

/**
 * Which invoice to mint. `plain` when the wallet's live channels, with the
 * current or the previous primary, can take the amount as they stand, so a
 * briefly offline primary does not block a receive a channel already
 * covers; `jit` when the primary has to provision inbound first (POST
 * /jit/invoice registers the intent with the primary, which opens a channel
 * when none exists and splices the existing one bigger when the payment
 * outgrows it); a refusal when nothing can be minted yet. A wallet that can
 * hold `assets` never gets an ordinary channel nor more room in the one it
 * has, so what that one cannot take is refused.
 */
export function planInvoice({
	wantedSats = 0,
	channels,
	primaryPubkey,
	previousPrimary = null,
	setup,
	primaryRunning = true,
	primaryConnected = true,
	assets = false
}) {
	// `primaryPubkey` is one pubkey or the ranked list's; `primaryConnected`
	// then says whether any primary a receive could go to is connected.
	const keys = keySet(primaryPubkey);
	if (setup !== 'ready' || keys.size === 0) return { kind: 'refuse', code: 'NOT_READY' };
	const inbound = receivableSats(channels, primaryPubkey, previousPrimary);
	const covered = wantedSats > 0 ? inbound >= wantedSats : inbound > 0;
	if (covered) return { kind: 'plain' };
	if (!primaryRunning) return { kind: 'refuse', code: 'PRIMARY_DOWN', reason: 'not-running' };
	// A primary whose daemon is up but whose peer connection is down (a Tor
	// reestablish window, say) cannot provision either: the intent never
	// reaches it, and the invoice would be minted only to fail.
	if (!primaryConnected) return { kind: 'refuse', code: 'PRIMARY_DOWN', reason: 'not-connected' };
	if (assets) {
		const live = [...primaryChannels(channels, primaryPubkey), ...previousPrimaryChannels(channels, previousPrimary)];
		return { kind: 'refuse', code: live.length > 0 ? 'INSUFFICIENT_INBOUND' : 'NO_CHANNEL' };
	}
	return { kind: 'jit' };
}

/**
 * What to say when a payment is larger than Can send and the funds arriving
 * cover the difference: the figures say what is arriving and how (umbrel
 * #89). Null when the amount is payable now, exceeds Total, or is short by
 * more than is arriving, which stays the plain refusal. `status` is
 * lfbwStatus().
 */
export function arrivingFundsNote(amountSats, status) {
	if (!status || !(amountSats > 0)) return null;
	if (amountSats <= status.canSend || amountSats > status.total) return null;
	const short = amountSats - status.canSend;
	// Total also holds the channel reserve (and, for a send to an address, the
	// splice fee), which never becomes sendable. A shortfall within Total can
	// then have little or nothing arriving to make it up, and a note saying
	// the request can try again would promise sats that are not coming.
	if (!(status.pending >= short)) return null;
	const parts = [];
	if (status.unconfirmed > 0) {
		parts.push(`${fmt(status.unconfirmed)} sats arriving on-chain, about two blocks away`);
	}
	if (status.confirmedOnchain > 0) {
		parts.push(
			status.feeWait
				? `${fmt(status.confirmedOnchain)} sats confirmed, waiting for a lower network fee`
				: status.confirmedOnchain >= CHANNELIZE_FLOOR_SATS
				? `${fmt(status.confirmedOnchain)} sats moving into your channel, about one block away`
				: `${fmt(status.confirmedOnchain)} sats waiting for more to arrive (under ${fmt(CHANNELIZE_FLOOR_SATS)} sats stays put)`
		);
	}
	const openingSats = status.pendingChannels
		? status.pendingChannels.reduce((s, c) => s + (c.localBalanceSats || 0), 0)
		: 0;
	if (openingSats > 0) {
		parts.push(`${fmt(openingSats)} sats in a channel still confirming`);
	}
	const splicing = Math.max(0, status.pending - status.unconfirmed - status.confirmedOnchain - openingSats);
	if (splicing > 0) {
		parts.push(`${fmt(splicing)} sats rejoin your balance when the splice locks`);
	}
	return `This is ${fmt(short)} sats more than you can send right now. ${parts.join('; ')}. The request stays here to try again.`;
}

/** Coins on chain move into a usable channel. One on hold takes none in, and no new one is opened beside it. */
const staysOnChain = (status) => (status.hold && !status.home ? heldOnChainMessage(status.hold) : null);

/** One line about funds that have not confirmed. */
export function unconfirmedNote(status) {
	if (!status || !(status.unconfirmed > 0)) return null;
	return `${fmt(status.unconfirmed)} sats arriving. ${staysOnChain(status) || 'Available after confirmation.'}`;
}

/**
 * One line about confirmed on-chain funds, from the wallet's last channelize
 * decision. The decision rides on the record as `lfbw.lastChannelize`; without
 * it the wallet used to promise "automatic setup is making them available"
 * whether or not anything was happening, which is how a refused splice could
 * sit unexplained for as long as the owner cared to wait.
 */
export function channelizeNote(status, now = Date.now()) {
	if (!status || !(status.confirmedOnchain > 0)) return null;
	const n = fmt(status.confirmedOnchain);
	const last = status.lastChannelize || null;
	const stays = staysOnChain(status);
	if (stays) return `${n} sats confirmed. ${stays}`;
	if (status.feeWait) {
		return `${n} sats confirmed. Waiting for a lower network fee.`;
	}
	if (status.confirmedOnchain < CHANNELIZE_FLOOR_SATS) {
		return `${n} sats confirmed. They move at ${fmt(CHANNELIZE_FLOOR_SATS)} sats.`;
	}
	if (last && last.action === 'failed') {
		const why = last.error ? ` ${String(last.error).replace(/\.?$/, '.')}` : '';
		return now - (last.at || 0) < 2 * CHANNELIZE_RETRY_MS
			? `${n} sats confirmed. Moving them failed.${why} Retrying.`
			: `${n} sats confirmed. Moving them failed.${why} Refresh to try again.`;
	}
	const waiting = last && last.action === 'wait' ? last.reason : null;
	if (waiting === 'splicing' || waiting === 'channel-pending') {
		return `${n} sats confirmed. They move once the current transfer confirms.`;
	}
	// Nothing moves while any deposit is unconfirmed, since its sender can
	// still replace it. With none left unconfirmed the wait is over.
	if (waiting === 'unconfirmed' && status.unconfirmed > 0) {
		return `${n} sats confirmed. They move once the arriving sats confirm.`;
	}
	// At the current network fee, what would be left is under what a move
	// carries. Unlike the fee wait, the owner cannot force this one.
	if (waiting === 'quote-too-small') {
		return `${n} sats confirmed. Waiting for a lower network fee.`;
	}
	return `${n} sats confirmed. Moving them now.`;
}

/**
 * The page's figures. `balance` is GET /balance, `liquidity` GET /liquidity,
 * `channels` GET /channels, `utxos` GET /utxos, `peers` GET /peers; each may
 * be null while it loads.
 */
export function lfbwStatus({ rec, info, balance, liquidity, channels, utxos, peers }) {
	const lf = (rec && rec.lfbw) || null;
	const primaryPubkey = (lf && lf.primaryPubkey) || null;
	// Every ranked primary's channels count as home channels; `primaryPubkey`
	// stays rank 1, which is what the one-primary figures and gates read.
	const primaries = primaryKeys(lf);
	const withPrimary = primaryChannels(channels, primaries);
	const home = homeChannel(channels, primaries);
	// A channel on hold after a cancelled transfer is not one that will confirm.
	const hold = holdState(withPrimary);
	const pendingChannels = withPrimary.filter((c) => !usable(c) && !onHold(c));

	const onchain = balance ? balance.onchain || 0 : (info && info.onchainBalanceSats) || 0;
	const unconfirmed = (utxos || []).filter((u) => !u.height || u.height <= 0).reduce((s, u) => s + (u.valueSats || 0), 0);
	const confirmedOnchain = Math.max(0, onchain - unconfirmed);
	const openingSats = pendingChannels.reduce((s, c) => s + (c.localBalanceSats || 0), 0);
	const splicingSats = balance ? balance.splicingSats || 0 : (info && info.splicingBalanceSats) || 0;

	const canSend = liquidity
		? liquidity.maxSendableSats ?? liquidity.sendableSats ?? liquidity.totalLocalBalanceSats ?? 0
		: home
		? home.localBalanceSats || 0
		: 0;
	// Inbound on a retained peer's channel counts too: it receives until it
	// is moved, and the invoice plan agrees (wallet-core #18).
	const retained = retainedKeys(lf);
	const canReceive = receivableSats(channels, primaries, retained);
	const lightning = balance ? balance.lightning || 0 : (info && info.lightningBalanceSats) || 0;
	const pending = unconfirmed + confirmedOnchain + openingSats + splicingSats;
	const total = lightning + onchain + openingSats + splicingSats;

	// The manager's last channelize decision rides on the record. A wait on
	// the fee is the one the owner can override ("Move now anyway"); it is
	// only current while confirmed funds are still sitting there.
	const last = (lf && lf.lastChannelize) || null;
	const feeWait =
		last && last.reason === 'fee-too-high' && confirmedOnchain >= CHANNELIZE_FLOOR_SATS
			? { feeSats: last.feeSats || 0, amountSats: last.amountSats || confirmedOnchain }
			: null;

	const notes = [];
	if (lf && lf.setup === 'ready') {
		const arriving = unconfirmedNote({ unconfirmed, hold, home });
		if (arriving) notes.push(arriving);
		const moving = channelizeNote({ confirmedOnchain, unconfirmed, feeWait, lastChannelize: last, hold, home });
		if (moving) notes.push(moving);
		if (openingSats > 0) {
			notes.push(`${fmt(openingSats)} sats in a transfer still confirming.`);
		}
		if (splicingSats > 0) {
			notes.push(
				lf.unpairedFunding
					? `${fmt(splicingSats)} sats moving. A payer's transfer locks after three confirmations.`
					: `${fmt(splicingSats)} sats moving. Available when the transfer confirms.`
			);
		}
		// A stranger's coin spent elsewhere before its splice confirmed
		// (beignet #760): the engine and the primary put the channel back on
		// its previous funding. Nothing of the wallet's is lost either way.
		const splice = hold ? null : lf.lastSplice || null;
		if (splice && splice.state === 'conflicted') {
			notes.push("A payer's funding was spent elsewhere. Your balance is being restored. Nothing of yours is lost.");
		} else if (splice && splice.state === 'reverted' && Date.now() - (splice.at || 0) < REVERT_NOTE_MS) {
			notes.push("Your balance was restored after a payer's funding was spent elsewhere. Nothing of yours was lost.");
		}
	}

	const connected = (pubkey) =>
		(peers || []).some((p) => p.pubkey === pubkey && (p.state === 'connected' || p.state === 'ready' || p.connected === true));
	const primaryConnected = !!primaryPubkey && connected(primaryPubkey);
	const connectedPrimaries = primaries.filter(connected);
	const anyPrimaryConnected = connectedPrimaries.length > 0;

	// Re-pointed or removed primary: the channel with the old one stays open
	// until it is moved, and it is listed here so its balance is not a figure
	// the user cannot find (umbrel #86).
	const previousPrimary = (lf && lf.previousPrimary) || null;
	const previousChannels = previousPrimaryChannels(channels, retained);

	return {
		lf,
		primaryPubkey,
		home,
		pendingChannels,
		hold,
		channels: withPrimary,
		previousPrimary,
		previousChannels,
		primaries,
		retainedPeers: retained,
		connectedPrimaries,
		anyPrimaryConnected,
		total,
		canSend,
		canReceive,
		pending,
		lightning,
		onchain,
		unconfirmed,
		confirmedOnchain,
		notes,
		feeWait,
		lastChannelize: last,
		primaryConnected,
		setup: lf ? lf.setup : null
	};
}

function fmt(n) {
	return Number(n || 0).toLocaleString('en-US');
}
