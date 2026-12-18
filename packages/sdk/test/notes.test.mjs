import assert from "node:assert/strict";
import test from "node:test";
import { createWalletApp } from "../dist/app.js";
import { demo } from "../dist/demo.js";
import { canAnnotate, paymentNoteKeys, paymentNotes } from "../dist/notes.js";

function storage() {
  const db = new Map();
  const read = scope => {
    if (!db.has(scope)) db.set(scope, new Map());
    return db.get(scope);
  };
  return {
    read,
    save(scope, key, note) {
      if (note.text) read(scope).set(key, note);
      else read(scope).delete(key);
    },
    move(scope, moves) {
      const rows = read(scope);
      for (const [from, to] of moves) {
        assert.equal(rows.has(to), false);
        rows.set(to, rows.get(from));
        rows.delete(from);
      }
    },
  };
}

test("notes stay local to a namespace and reject a foreign, background or closed editor", async t => {
  const open = namespace => createWalletApp({
    adapter: { ...demo(), namespace }, network: "regtest", pollIntervalMs: 0,
  }).create();
  const wallet = await open("first");
  const other = await open("second");
  t.after(() => Promise.all([wallet.close(), other.close()]));
  const store = storage();
  const notes = paymentNotes(wallet, store);
  const elsewhere = paymentNotes(other, store);
  const row = wallet.getState().snapshot.activity.find(item => item.kind === "sent" && canAnnotate(item));
  const memo = row.description;
  notes.save(row, "  Dinner  ");
  assert.equal(notes.read().get(row.id), "Dinner");
  assert.equal(row.description, memo);
  assert.equal(other.id, wallet.id);
  assert.equal(elsewhere.read().size, 0);
  assert.throws(() => elsewhere.save(row, "Oops"), { code: "NOTE_UNAVAILABLE" });
  await wallet.snapshot();
  notes.save(row, "  ");
  assert.equal(notes.read().size, 0);
  wallet.setBackgrounded(true);
  assert.throws(() => notes.read(), { code: "NOTES_UNAVAILABLE" });
  await wallet.close();
  assert.throws(() => notes.save(row, "Late"), { code: "SESSION_CLOSED" });
});

const txid = "01".repeat(32);
const raw = {
  id: "transaction:" + txid, kind: "received", status: "completed", amountSats: 1000, address: "a", txid,
};
const receipt = {
  phase: "completed", method: "bitcoin", txids: [txid], transactions: [{ txid, amountSats: 1000, confirmed: true }],
};
const matched = {
  ...raw, id: "request:1", receiveRequest: { address: "a", bitcoinTracking: "unique" }, receiveStatus: receipt,
};

function fixture() {
  const store = storage();
  const snapshot = { activity: [raw] };
  const wallet = { scope: "wallet", getState: () => ({ phase: "ready", snapshot }) };
  return { store, snapshot, notes: paymentNotes(wallet, store) };
}

test("only completed payments can be annotated", () => {
  const { snapshot, notes } = fixture();
  for (const change of [
    { status: "pending" }, { status: "failed" }, { status: "uncertain" }, { kind: "transfer" },
    { kind: "request" }, { receiveStatus: { phase: "partial" } },
  ]) {
    const item = { ...raw, ...change };
    snapshot.activity = [item];
    assert.equal(canAnnotate(item), false);
    assert.throws(() => notes.save(item, "Too early"), { code: "NOTE_UNAVAILABLE" });
  }
});

test("only an exact confirmed match moves a Bitcoin note, and failed moves can be retried", () => {
  const { store, snapshot, notes } = fixture();
  notes.save(raw, "Lunch");
  for (const rows of [
    [raw, matched], [matched, { ...matched, id: "request:2" }],
    [{ ...matched, receiveStatusUnavailable: true }],
    [{ ...matched, receiveRequest: { address: "a", bitcoinTracking: "ambiguous" } }],
    [{ ...matched, receiveRequest: { address: "b", bitcoinTracking: "unique" } }],
    [{ ...matched, amountSats: 500 }],
    [{ ...matched, receiveStatus: { ...receipt, txids: [txid, "second"] } }],
    [{ ...matched, receiveStatus: { ...receipt, transactions: [{ ...receipt.transactions[0], confirmed: false }] } }],
  ]) {
    snapshot.activity = rows;
    assert.equal(notes.read().has(matched.id), false);
  }
  snapshot.activity = [matched];
  const move = store.move;
  store.move = () => { throw new Error("Write failed"); };
  assert.throws(() => notes.read(), /Write failed/);
  store.move = move;
  assert.equal(notes.read().get(matched.id), "Lunch");
  assert.throws(() => notes.save(raw, "Late"), { code: "NOTE_UNAVAILABLE" });
  assert.equal(store.read("wallet").size, 1);
  notes.save(matched, "");
  assert.equal(notes.read().size, 0);
});

test("a batch remainder keeps its note across reordering but never after reassignment", () => {
  const { notes, snapshot } = fixture();
  const other = { ...matched, id: "request:2" };
  snapshot.activity = [raw, matched];
  notes.save(raw, "Remainder");
  assert.equal(paymentNoteKeys([raw, matched, other]).get(raw.id),
    paymentNoteKeys([other, matched, raw]).get(raw.id));
  snapshot.activity = [{ ...raw }, other];
  assert.equal(notes.read().size, 0);
  assert.throws(() => notes.save(raw, "Late"), { code: "NOTE_UNAVAILABLE" });
  snapshot.activity = [matched];
  assert.equal(notes.read().size, 0);
});
