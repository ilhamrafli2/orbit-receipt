// Orbit Receipt tests: pure core logic (offline) + HTTP API + live Horizon
// verification of the multi-payer testnet proof in proof.json. The proof
// status is read by a fresh server process state — the receipt token alone
// must be enough (that is the stateless claim under test).
const assert = require("assert");
const proof = require("./proof.json");
const core = require("./core");
const { app, buildReceipt, receiptView, decodeAndCheck, memosFor, refundView, verifyVoid, originFor, signWebhook, verifyWebhook, isPrivateIp } = require("./server");
const StellarSdk = require("@stellar/stellar-sdk");

let count = 0;
let assertCount = 0;
for (const m of ["strictEqual","notStrictEqual","deepStrictEqual","ok","throws"]) {
  const orig = assert[m].bind(assert);
  assert[m] = (...args) => { assertCount++; return orig(...args); };
}
function check(name, fn) { fn(); count++; console.log("ok -", name); }
async function checkAsync(name, fn) { await fn(); count++; console.log("ok -", name); }

(async () => {
  // ---- money ----
  check("stroop parsing exact + bounds", () => {
    assert.strictEqual(core.xlmToStroops("0.0000001"), 1n);
    assert.strictEqual(core.xlmToStroops("2.5"), 25000000n);
    assert.strictEqual(core.xlmToStroops("922337203685.4775807"), 9223372036854775807n);
    assert.strictEqual(core.xlmToStroops("922337203685.4775808"), null);
    for (const bad of ["-5", "abc", "0", "1.12345678", "", "1e3", ".5"]) assert.strictEqual(core.xlmToStroops(bad), null, bad);
    assert.strictEqual(core.stroopsToXlm(25000000n), "2.5");
    assert.strictEqual(core.stroopsToXlm(1n), "0.0000001");
    assert.strictEqual(core.stroopsToXlm(10000000n), "1");
  });
  check("equal split remainder deterministic + sums to total", () => {
    assert.deepStrictEqual(core.splitEqual(10000001n, 3), ["3333334", "3333334", "3333333"]);
    assert.deepStrictEqual(core.splitEqual(100000000n, 4), ["25000000", "25000000", "25000000", "25000000"]);
    const shares = core.splitEqual(99999999n, 7).map(BigInt);
    assert.strictEqual(shares.reduce((a, b) => a + b, 0n), 99999999n);
    assert.strictEqual(core.splitEqual(100n, 0), null);
    assert.strictEqual(core.splitEqual(100n, 65), null);
  });

  // ---- receipt build / token / integrity ----
  const dest = proof.destination;
  const receipt = buildReceipt({ title: "Dinner — ünïcode ✓", totalXlm: "10", destination: dest,
    participants: [{ name: "Ana" }, { name: "Ben" }, { name: "Citra" }, { name: "Dimas" }],
    nonce: "0123456789abcdef", createdAt: "2026-12-25T00:00:00.000Z" });
  const view = receiptView(receipt, "http://example.test");
  check("equal receipt shares + share URL + SEP-7 per participant", () => {
    assert.strictEqual(view.totalXlm, "10");
    assert.ok(view.shareUrl.startsWith("http://example.test/?r="));
    assert.strictEqual(view.participants.length, 4);
    for (const p of view.participants) {
      assert.strictEqual(p.shareXlm, "2.5");
      const uri = new URL(p.sep7.replace("web+stellar:", "https://sep7.invalid/"));
      assert.strictEqual(uri.searchParams.get("destination"), dest);
      assert.strictEqual(uri.searchParams.get("amount"), "2.5");
      assert.strictEqual(uri.searchParams.get("memo"), p.memoHash);
      assert.strictEqual(uri.searchParams.get("memo_type"), "MEMO_HASH");
    }
    const memos = new Set(view.participants.map((p) => p.memoHash));
    assert.strictEqual(memos.size, 4, "each participant memo is distinct");
  });
  check("token round-trip preserves unicode receipt", () => {
    const decoded = decodeAndCheck(view.token);
    assert.strictEqual(decoded.receipt.title, "Dinner — ünïcode ✓");
    assert.deepStrictEqual(decoded.receipt.participants.map((p) => p.shareStroops),
      ["25000000", "25000000", "25000000", "25000000"]);
  });
  check("tampered token (title/amount/people) fails integrity", () => {
    const payload = JSON.parse(Buffer.from(view.token.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
    for (const mutate of [
      (p) => { p.r.title = "Free dinner"; },
      (p) => { p.r.totalStroops = "1"; p.r.participants.forEach((x) => x.shareStroops = "0"); },
      (p) => { p.r.participants[0].name = "Mallory"; },
      (p) => { p.r.destination = proof.payers[0].address; },
    ]) {
      const copy = JSON.parse(JSON.stringify(payload)); mutate(copy);
      const token = Buffer.from(JSON.stringify(copy)).toString("base64url");
      assert.throws(() => decodeAndCheck(token), /integrity|invalid/, "tamper must be rejected");
    }
    assert.throws(() => decodeAndCheck("not-a-token"), /not valid|malformed|missing/);
    assert.throws(() => decodeAndCheck(""), /missing/);
  });
  check("custom shares must sum to total", () => {
    const custom = buildReceipt({ title: "Custom", destination: dest,
      participants: [{ name: "A", shareXlm: "6" }, { name: "B", shareXlm: "4" }] });
    assert.strictEqual(core.stroopsToXlm(custom.totalStroops), "10");
    assert.throws(() => buildReceipt({ title: "Custom", totalXlm: "9", destination: dest,
      participants: [{ name: "A", shareXlm: "6" }, { name: "B", shareXlm: "4" }] }), /sum to 10/);
    assert.throws(() => buildReceipt({ title: "x", totalXlm: "1", destination: "not-a-key",
      participants: [{ name: "A" }] }), /destination/);
    assert.throws(() => buildReceipt({ title: "x", totalXlm: "1", destination: dest,
      participants: [{ name: "A", address: "Gbad" }] }), /address/);
  });

  // ---- matching logic ----
  const { participantMemos } = memosFor(receipt);
  const pay = (i, xlm, extra = {}) => ({ txHash: extra.txHash || ("h" + i + xlm + Math.random()),
    opId: extra.opId || "1", type: "payment", from: "Gpayer", to: dest,
    amountStroops: String(core.xlmToStroops(xlm)), asset: "native",
    memoHex: participantMemos[i], successful: true, createdAt: "2026-12-25T01:00:00Z", ledger: 1, ...extra });
  check("status per participant: paid/partial/overpaid/unpaid + totals", () => {
    const s = core.matchPayments(receipt, participantMemos,
      [pay(0, "2.5"), pay(1, "1"), pay(2, "3")]);
    assert.deepStrictEqual(s.participants.map((p) => p.status), ["paid", "partial", "overpaid", "unpaid"]);
    assert.strictEqual(s.totalPaidXlm, "6.5");
    assert.strictEqual(core.stroopsToXlm(s.remainingStroops), "3.5");
    assert.strictEqual(s.settled, false);
    assert.strictEqual(s.participants[1].remainingStroops, "15000000");
    assert.strictEqual(s.participants[2].overStroops, "5000000");
  });
  check("partial payments accumulate to exact", () => {
    const s = core.matchPayments(receipt, participantMemos, [pay(1, "1"), pay(1, "1.5")]);
    assert.strictEqual(s.participants[1].status, "paid");
    assert.strictEqual(s.participants[1].paidStroops, "25000000");
  });
  check("duplicate/replay counted once and flagged", () => {
    const p = pay(0, "2.5", { txHash: "dup", opId: "9" });
    const s = core.matchPayments(receipt, participantMemos, [p, { ...p }, { ...p }]);
    assert.strictEqual(s.participants[0].paidXlm, "2.5");
    assert.strictEqual(s.duplicates.length, 2);
  });
  check("wrong memo/destination/asset/failed rejected with reasons", () => {
    const s = core.matchPayments(receipt, participantMemos, [
      pay(0, "2.5", { memoHex: "00".repeat(32) }),
      pay(0, "2.5", { to: proof.payers[0].address }),
      pay(0, "2.5", { asset: "credit_alphanum4" }),
      pay(0, "2.5", { successful: false }),
    ]);
    assert.strictEqual(s.countedPayments.length, 0);
    assert.strictEqual(s.rejected.length, 4);
    assert.ok(s.rejected.every((r) => r.reason.length > 3));
  });
  check("classify under/exact/over/duplicate/no-match", () => {
    assert.strictEqual(core.classifyTx(receipt, participantMemos, [pay(0, "1")]).verdict, "underpaid");
    assert.strictEqual(core.classifyTx(receipt, participantMemos, [pay(0, "2.5")]).verdict, "exact");
    assert.strictEqual(core.classifyTx(receipt, participantMemos, [pay(0, "3")]).verdict, "overpaid");
    const p = pay(0, "2.5", { txHash: "x", opId: "1" });
    assert.strictEqual(core.classifyTx(receipt, participantMemos, [p], ["x:1"]).verdict, "duplicate");
    assert.strictEqual(core.classifyTx(receipt, participantMemos,
      [pay(0, "2.5", { memoHex: "ff".repeat(32) })]).verdict, "no-match");
  });
  check("late payment after expiry is flagged, still counted honestly", () => {
    const exp = buildReceipt({ title: "Expiring", totalXlm: "2", destination: dest,
      participants: [{ name: "A" }], expiresAt: "2026-12-25T00:00:00.000Z" });
    const memos = memosFor(exp).participantMemos;
    const s = core.matchPayments(exp, memos, [{ txHash: "late", opId: "1", type: "payment",
      from: "G", to: dest, amountStroops: "20000000", asset: "native", memoHex: memos[0],
      successful: true, createdAt: "2026-12-26T00:00:00Z", ledger: 2 }]);
    assert.strictEqual(s.countedPayments[0].late, true);
    assert.strictEqual(s.settled, true);
  });

  check("USDC receipt: SEP-7 asset params + issuer-exact matching", () => {
    const usdc = buildReceipt({ title: "USDC bill", totalXlm: "30", asset: "USDC", destination: dest,
      participants: [{ name: "A" }, { name: "B" }] });
    const uview = receiptView(usdc, "");
    const uri = new URL(uview.participants[0].sep7.replace("web+stellar:", "https://sep7.invalid/"));
    assert.strictEqual(uri.searchParams.get("asset_code"), "USDC");
    assert.strictEqual(uri.searchParams.get("asset_issuer"), core.ASSETS.USDC.issuer);
    const memos = memosFor(usdc).participantMemos;
    const good = { txHash: "u1", opId: "1", type: "payment", from: "G", to: dest,
      amountStroops: "150000000", asset: "USDC:" + core.ASSETS.USDC.issuer, memoHex: memos[0],
      successful: true, createdAt: "2026-12-25T01:00:00Z", ledger: 1 };
    const fake = { ...good, txHash: "u2", asset: "USDC:" + dest };
    const s = core.matchPayments(usdc, memos, [good, fake]);
    assert.strictEqual(s.participants[0].status, "paid");
    assert.strictEqual(s.rejected.length, 1);
    assert.ok(s.rejected[0].reason.includes("wrong asset or issuer"));
    assert.throws(() => buildReceipt({ title: "x", totalXlm: "1", asset: "DOGE", destination: dest,
      participants: [{ name: "A" }] }), /asset/);
  });

  check("void supersedes statelessly; payer memos still match, integrity binds void stamp", () => {
    const orig = buildReceipt({ title: "Voidable", totalXlm: "10", destination: dest,
      participants: [{ name: "Ana" }, { name: "Ben" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z" });
    const om = memosFor(orig);
    const voided = core.voidReceipt(orig, om.receiptMemo, "wrong total", "2026-12-25T01:00:00.000Z");
    const vm = memosFor(voided);
    assert.deepStrictEqual(vm.participantMemos, om.participantMemos, "payments still match through void link");
    assert.notStrictEqual(vm.receiptMemo, om.receiptMemo, "void stamp changes integrity memo");
    const decoded = decodeAndCheck(core.encodeToken(voided, vm.receiptMemo));
    assert.strictEqual(decoded.receipt.voidedAt, "2026-12-25T01:00:00.000Z");
    assert.strictEqual(decoded.receipt.supersedes, om.receiptMemo);
    assert.throws(() => core.voidReceipt(voided, vm.receiptMemo, "again"), /already voided/);
    const tampered = { ...voided, voidReason: "edited" };
    assert.throws(() => decodeAndCheck(core.encodeToken(tampered, vm.receiptMemo)), /integrity/);
  });
  check("refund plan: overpayment excess and voided full return, exact stroops, payer-addressed", () => {
    const r = buildReceipt({ title: "Refunds", totalXlm: "10", destination: dest,
      participants: [{ name: "Ana" }, { name: "Ben" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z" });
    const memos = memosFor(r).participantMemos;
    const pays = [
      { txHash: "r1", opId: "1", type: "payment", from: proof.payers[0].address, to: dest,
        amountStroops: "60000000", asset: "native", memoHex: memos[0], successful: true,
        createdAt: "2026-12-25T01:00:00Z", ledger: 1 },
      { txHash: "r2", opId: "1", type: "payment", from: proof.payers[1].address, to: dest,
        amountStroops: "50000000", asset: "native", memoHex: memos[1], successful: true,
        createdAt: "2026-12-25T01:01:00Z", ledger: 2 },
    ];
    const status = core.matchPayments(r, memos, pays);
    const plan = refundView(r, status);
    assert.strictEqual(plan.automatic, false);
    assert.strictEqual(plan.entries.length, 1, "only Ana overpaid (6 of 5)");
    assert.strictEqual(plan.entries[0].amountXlm, "1");
    assert.strictEqual(plan.entries[0].to, proof.payers[0].address);
    assert.ok(plan.entries[0].sep7.includes("destination=" + proof.payers[0].address));
    assert.ok(plan.entries[0].sep7.includes("amount=1"));
    const voided = core.voidReceipt(r, memosFor(r).receiptMemo, "cancelled", "2026-12-25T02:00:00.000Z");
    const vplan = refundView(voided, core.matchPayments(voided, memos, pays));
    assert.strictEqual(vplan.entries.length, 2);
    assert.strictEqual(vplan.totalRefundXlm, "11", "every counted stroop returns on void");
  });
  check("expiry states + share/reminder messages EN and ID", () => {
    const r = buildReceipt({ title: "Dinner", totalXlm: "10", destination: dest,
      participants: [{ name: "Ana" }, { name: "Ben" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z", expiresAt: "2026-12-26T00:00:00.000Z" });
    assert.strictEqual(core.expiryState(r, Date.parse("2026-12-25T01:00:00Z")).state, "closing");
    assert.strictEqual(core.expiryState(r, Date.parse("2026-12-27T00:00:00Z")).state, "expired");
    assert.strictEqual(core.expiryState({ ...r, expiresAt: null }).state, "none");
    const memos = memosFor(r).participantMemos;
    const status = core.matchPayments(r, memos, [{ txHash: "s1", opId: "1", type: "payment",
      from: "G", to: dest, amountStroops: "50000000", asset: "native", memoHex: memos[0],
      successful: true, createdAt: "2026-12-25T01:00:00Z", ledger: 1 }]);
    const en = core.shareMessage(r, status, "https://x.test/?r=t", "en");
    const id = core.shareMessage(r, status, "https://x.test/?r=t", "id");
    assert.ok(en.includes("Ana: 5 XLM ✅") && en.includes("Ben: 5 XLM ⏳"));
    assert.ok(id.includes("Patungan: Dinner") && /tenggat/i.test(id)); // time-proof: before expiry "Tenggat:", after "lewat tenggat"
    assert.ok(core.reminderMessage(r, status, 1, "https://x.test/?r=t&p=1", "id").includes("sisa bagianmu 5 XLM"));
    assert.ok(core.reminderMessage(r, status, 1, "", "en").includes("remaining share is 5 XLM"));
  });
  check("mainnet read-only receipt: issuer-exact USDC, network bound into memo, no testnet confusion", () => {
    const m = buildReceipt({ title: "Mainnet bill", totalXlm: "30", asset: "USDC", network: "mainnet",
      destination: dest, participants: [{ name: "A" }, { name: "B" }],
      nonce: "abcdef0123456789", createdAt: "2026-12-25T00:00:00.000Z" });
    assert.strictEqual(core.networkInfo(m).readOnly, true);
    assert.strictEqual(core.networkInfo(m).horizon, "https://horizon.stellar.org");
    const view = receiptView(m, "");
    assert.strictEqual(view.readOnly, true);
    const uri = new URL(view.participants[0].sep7.replace("web+stellar:", "https://sep7.invalid/"));
    assert.strictEqual(uri.searchParams.get("asset_issuer"), core.USDC_ISSUERS.mainnet);
    const memos = memosFor(m).participantMemos;
    const testnetUsdc = { txHash: "m1", opId: "1", type: "payment", from: "G", to: dest,
      amountStroops: "150000000", asset: "USDC:" + core.USDC_ISSUERS.testnet, memoHex: memos[0],
      successful: true, createdAt: "2026-12-25T01:00:00Z", ledger: 1 };
    const mainnetUsdc = { ...testnetUsdc, txHash: "m2", asset: "USDC:" + core.USDC_ISSUERS.mainnet };
    const st = core.matchPayments(m, memos, [testnetUsdc, mainnetUsdc]);
    assert.strictEqual(st.participants[0].status, "paid");
    assert.strictEqual(st.rejected.length, 1, "testnet-issuer USDC never counts on mainnet");
    const asTestnet = { ...m, network: "testnet" };
    assert.notStrictEqual(memosFor(asTestnet).participantMemos[0], memos[0], "network is memo-bound");
    assert.throws(() => core.validateReceipt({ ...m, network: "devnet" }).length ? (() => { throw new Error("network"); })() : null, /network/);
  });

  check("organizer-signed void: SEP-53 signature verifies, wrong signer/tamper rejected", () => {
    const organizer = StellarSdk.Keypair.random();
    const impostor = StellarSdk.Keypair.random();
    const r = buildReceipt({ title: "Signed void", totalXlm: "10", destination: dest,
      organizer: organizer.publicKey(),
      participants: [{ name: "Ana" }, { name: "Ben" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z" });
    assert.strictEqual(core.expectedVoidSigner(r), organizer.publicKey());
    const unsigned = core.voidReceipt(r, memosFor(r).receiptMemo, "wrong total", "2026-12-25T01:00:00.000Z");
    assert.strictEqual(verifyVoid(unsigned).state, "unsigned");
    const message = core.voidSigningMessage(unsigned);
    assert.ok(message.includes("does not send a transaction"));
    assert.ok(message.includes(organizer.publicKey()));
    const sig = Buffer.from(organizer.signMessage(message)).toString("base64");
    const signed = core.attachVoidSignature(unsigned, organizer.publicKey(), sig);
    const auth = verifyVoid(signed);
    assert.strictEqual(auth.state, "organizer-signed"); assert.strictEqual(auth.valid, true);
    // token round-trip keeps signature; integrity binds it
    const decoded = decodeAndCheck(core.encodeToken(signed, memosFor(signed).receiptMemo));
    assert.strictEqual(verifyVoid(decoded.receipt).valid, true);
    // impostor signature over the same message is not authoritative
    const bad = core.attachVoidSignature(unsigned, impostor.publicKey(),
      Buffer.from(impostor.signMessage(message)).toString("base64"));
    assert.strictEqual(verifyVoid(bad).valid, false);
    assert.throws(() => decodeAndCheck(core.encodeToken(bad, memosFor(bad).receiptMemo)), /void signature/);
    // editing the reason after signing breaks signature and integrity
    const edited = { ...signed, voidReason: "edited after signing" };
    assert.strictEqual(verifyVoid(edited).valid, false);
    assert.throws(() => decodeAndCheck(core.encodeToken(edited, memosFor(signed).receiptMemo)), /integrity|void signature/);
    // no organizer named -> destination is the expected signer
    assert.strictEqual(core.expectedVoidSigner(receipt), dest);
    assert.throws(() => buildReceipt({ title: "x", totalXlm: "1", destination: dest,
      organizer: "Gbad", participants: [{ name: "A" }] }), /organizer/);
  });
  check("indicative fiat USD+IDR: sourced, timestamped, stale labelled", () => {
    const now = Math.floor(Date.now() / 1000);
    const price = core.parsePrice({ stellar: { usd: 0.12, idr: 2222, last_updated_at: now } }, "XLM");
    assert.strictEqual(price.source, "CoinGecko"); assert.strictEqual(price.stale, false);
    assert.ok(core.formatFiat("100000000", price, "usd").includes("1.20"));
    assert.ok(core.formatFiat("100000000", price, "idr").replace(/\D/g, "").includes("22220"));
    const line = core.fiatLine({ totalStroops: "100000000", asset: "XLM" }, price);
    assert.ok(line.includes("IDR") && line.includes("CoinGecko") && line.includes("settlement is in XLM"));
    const stale = core.parsePrice({ stellar: { usd: 0.12, idr: 2222, last_updated_at: now - 3600 } }, "XLM");
    assert.strictEqual(stale.stale, true);
    assert.ok(core.fiatLine({ totalStroops: "100000000", asset: "XLM" }, stale).includes("STALE"));
    assert.strictEqual(core.parsePrice({}, "XLM"), null);
    assert.ok(core.priceUrl("USDC").includes("usd-coin"));
    assert.ok(core.priceUrl("XLM").includes("vs_currencies=usd,idr"));
  });
  check("payments-endpoint scan: conversion, early stop, >1000 window", () => {
    const memoB64 = Buffer.from(participantMemos[0], "hex").toString("base64");
    const op = { id: "123", type: "payment", transaction_hash: "ab".repeat(32),
      from: proof.payers[0].address, to: dest, amount: "2.5000000", asset_type: "native",
      created_at: "2026-12-25T01:00:00Z", transaction_successful: true,
      transaction: { hash: "ab".repeat(32), memo_type: "hash", memo: memoB64,
        successful: true, created_at: "2026-12-25T01:00:00Z", ledger: 42 } };
    const pay = core.paymentFromHorizon(op);
    assert.strictEqual(pay.memoHex, participantMemos[0]);
    assert.strictEqual(pay.amountStroops, "25000000"); assert.strictEqual(pay.ledger, 42);
    const create = core.paymentFromHorizon({ ...op, type: "create_account",
      funder: proof.payers[0].address, account: dest, starting_balance: "2.5000000" });
    assert.strictEqual(create.to, dest); assert.strictEqual(create.asset, "native");
    assert.strictEqual(core.paymentFromHorizon({ type: "manage_data" }), null);
    // early stop: page older than receipt creation (receipt created 2026-12-25T00:00Z)
    const old = [{ id: "1", created_at: "2026-12-20T00:00:00Z" }];
    assert.deepStrictEqual(core.scanShouldStop(receipt, old, 200, 10000),
      { stop: true, complete: true, reason: "page older than receipt creation" });
    const fresh = [{ id: "2", created_at: "2026-12-25T02:00:00Z" }];
    assert.strictEqual(core.scanShouldStop(receipt, fresh, 200, 10000).stop, false);
    assert.strictEqual(core.scanShouldStop(receipt, fresh, 2500, 10000).stop, false,
      "scan continues past the old 1,000 window");
    const capped = core.scanShouldStop(receipt, fresh, 10000, 10000);
    assert.strictEqual(capped.stop, true); assert.strictEqual(capped.complete, false);
    assert.strictEqual(core.scanShouldStop(receipt, fresh, 200, 10000, "2").complete, true,
      "incremental poll stops at previously seen payment");
    assert.strictEqual(core.SCAN_MAX, 10000);
  });
  check("local reminders + calendar file, no server push claimed", () => {
    const r = buildReceipt({ title: "Rent, June", totalXlm: "10", destination: dest,
      participants: [{ name: "Ana" }, { name: "Ben" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z", expiresAt: "2026-12-27T00:00:00.000Z" });
    const memos = memosFor(r).participantMemos;
    const status = core.matchPayments(r, memos, [{ txHash: "s1", opId: "1", type: "payment",
      from: "G", to: dest, amountStroops: "50000000", asset: "native", memoHex: memos[0],
      successful: true, createdAt: "2026-12-25T01:00:00Z", ledger: 1 }]);
    const plan = core.reminderPlan(r, status, Date.parse("2026-12-25T02:00:00Z"));
    assert.strictEqual(plan.unpaidCount, 1); assert.strictEqual(plan.unpaid[0].name, "Ben");
    assert.strictEqual(plan.remindAt, "2026-12-26T00:00:00.000Z", "remindAt = first future alarm (1 day before expiry)");
    assert.strictEqual(plan.schedule.length, 2);
    assert.ok(plan.channel.includes("no server push"));
    const ics = core.icsEvent(r, "https://x.test/?r=t");
    assert.ok(ics.includes("BEGIN:VCALENDAR") && ics.includes("VALARM"));
    assert.ok(ics.includes("Rent\\, June"), "ics text escaped");
    assert.ok(ics.includes("https://x.test/?r=t"));
  });
  check("wallet pay plan: testnet submittable, mainnet/voided guarded", () => {
    const plan = core.walletPayPlan(receipt, 0, "25000000", participantMemos[0]);
    assert.strictEqual(plan.canSubmit, true);
    assert.strictEqual(plan.amount, "2.5"); assert.strictEqual(plan.destination, dest);
    assert.ok(plan.networkPassphrase.includes("Test SDF"));
    const main = buildReceipt({ title: "M", totalXlm: "1", network: "mainnet", destination: dest,
      participants: [{ name: "A" }] });
    assert.strictEqual(core.walletPayPlan(main, 0, "10000000", "00".repeat(32)).canSubmit, false,
      "mainnet never submittable from this app");
    const voided = core.voidReceipt(receipt, memosFor(receipt).receiptMemo, "x");
    assert.strictEqual(core.walletPayPlan(voided, 0, "25000000", participantMemos[0]).canSubmit, false);
    assert.strictEqual(core.walletPayPlan(receipt, 0, "0", participantMemos[0]).canSubmit, false);
  });

  check("Soroban escrow simulation mirrors contract semantics (labelled simulation)", () => {
    const { createEscrow } = require("./contracts/escrow-sim");
    const esc = createEscrow({ organizer: "ORG", destination: dest,
      shares: ["25000000", "25000000", "25000000", "25000000"] });
    esc.pay("Ana", 0, "25000000");
    esc.pay("Ben", 1, "10000000"); esc.pay("Ben", 1, "15000000");
    esc.pay("Citra", 2, "30000000");
    let st = esc.status();
    assert.strictEqual(st.totalPaid, "80000000"); assert.strictEqual(st.settled, false);
    assert.throws(() => esc.release(), /not settled/);
    esc.pay("Dimas", 3, "25000000");
    st = esc.status();
    assert.strictEqual(st.settled, true); assert.strictEqual(st.balance, "105000000");
    assert.strictEqual(esc.release(), "100000000", "collector gets bill total, not excess");
    assert.strictEqual(esc.refundExcess(2), "5000000");
    assert.strictEqual(esc.status().balance, "0");
    const esc2 = createEscrow({ organizer: "ORG", destination: dest, shares: ["50000000", "50000000"] });
    esc2.pay("Ana", 0, "50000000"); esc2.pay("Ben", 1, "10000000");
    assert.throws(() => esc2.void("Mallory"), /only organizer/);
    assert.strictEqual(esc2.void("ORG"), "60000000");
    assert.strictEqual(esc2.status().balance, "0");
    assert.throws(() => esc2.pay("Ana", 0, "1"), /voided/);
    assert.throws(() => createEscrow({ organizer: "O", destination: dest, shares: [] }), /invalid shares/);
  });

  check("escrow registry sim: many bills, mux pay, split contributors, per-contributor refunds", () => {
    const { createRegistry } = require("./contracts/escrow-sim");
    const reg = createRegistry();
    const b0 = reg.createBill({ organizer: "ORG", destination: dest, shares: ["25000000", "25000000"] });
    const b1 = reg.createBill({ organizer: "ORG", destination: dest, shares: ["25000000", "25000000"] });
    assert.strictEqual(b0, 0); assert.strictEqual(b1, 1);
    assert.strictEqual(reg.muxId(1, 3), "67");
    reg.payMuxed("Ana", reg.muxId(b0, 0), "10000000");
    reg.payMuxed("Eka", reg.muxId(b0, 0), "20000000"); // split contributor, excess 5M
    assert.strictEqual(reg.status(b1).totalPaid, "0", "bills isolated");
    assert.deepStrictEqual(reg.contributions(b0, 0),
      [{ payer: "Ana", amountStroops: "10000000" }, { payer: "Eka", amountStroops: "20000000" }]);
    assert.strictEqual(reg.refundExcess(b0, 0), "5000000");
    const led = reg.bills[b0].ledger.filter((e) => e.kind === "refund-excess");
    assert.strictEqual(led.length, 1); assert.strictEqual(led[0].to, "Eka", "last-in excess to Eka");
    reg.pay("Ben", b1, 1, "10000000");
    reg.payMuxed("Ana", reg.muxId(b1, 0), "10000000");
    reg.payMuxed("Eka", reg.muxId(b1, 0), "15000000");
    assert.strictEqual(reg.void(b1, "ORG"), "35000000");
    const refunds = reg.bills[b1].ledger.filter((e) => e.kind === "void-refund");
    assert.strictEqual(refunds.length, 3, "each contributor refunded separately");
    assert.deepStrictEqual(refunds.map((r) => r.to + ":" + r.amount).sort(),
      ["Ana:10000000", "Ben:10000000", "Eka:15000000"]);
    assert.strictEqual(reg.status(b1).balance, "0");
    assert.throws(() => reg.pay("Ana", 99, 0, "1"), /bill not found/);
  });
  check("CAP-0084 mux id math + escrow plan guards (core)", () => {
    assert.strictEqual(core.escrowMuxId("0", 0), "0");
    assert.strictEqual(core.escrowMuxId("1", 3), "67");
    assert.strictEqual(core.escrowMuxId("2", 63), "191");
    assert.strictEqual(core.escrowMuxId("0", 64), null);
    assert.strictEqual(core.escrowMuxId("-1", 0), null);
    assert.deepStrictEqual(core.escrowMuxDecode("191"), { billId: "2", index: 63 });
    assert.strictEqual(core.escrowMuxDecode("x"), null);
    const cid = "CCGAUE7TGSWJ3G4OV4KNISNYMDJVPUJTUYYTMSKEBQYO7NFU5RHBA6EO";
    assert.ok(core.isContractId(cid)); assert.ok(!core.isContractId(dest));
    const plan = core.escrowPlan(receipt, cid);
    assert.strictEqual(plan.canCreate, true);
    assert.deepStrictEqual(plan.sharesStroops, ["25000000", "25000000", "25000000", "25000000"]);
    const main = buildReceipt({ title: "M", totalXlm: "1", network: "mainnet", destination: dest,
      participants: [{ name: "A" }] });
    assert.strictEqual(core.escrowPlan(main, cid).canCreate, false, "mainnet escrow read-only");
    assert.strictEqual(core.escrowPlan(receipt, null).canCreate, false);
    assert.deepStrictEqual(core.excessRefunds(
      [{ payer: "A", amountStroops: "20000000" }, { payer: "B", amountStroops: "20000000" }], "25000000"),
      [{ payer: "B", amountStroops: "15000000" }]);
    assert.deepStrictEqual(core.excessRefunds(
      [{ payer: "A", amountStroops: "30000000" }, { payer: "B", amountStroops: "10000000" }], "25000000"),
      [{ payer: "B", amountStroops: "10000000" }, { payer: "A", amountStroops: "5000000" }]);
    // W encoding round-trips through the real SDK and decodes to bill+index.
    const w = StellarSdk.encodeMuxedContractAddress(cid, core.escrowMuxId("1", 2));
    assert.ok(w.startsWith("W"));
    const decoded = StellarSdk.Address.fromString(w);
    assert.strictEqual(decoded.toString(), w);
  });
  // ---- HTTP API + live proof ----
  check("iter5 core: scan cursor, USDC guided plan, escrow view, reminder schedule", () => {
    assert.strictEqual(core.scanCursorFromNext("https://h/x?cursor=12345&limit=200"), "12345");
    assert.strictEqual(core.scanCursorFromNext("https://h/x?limit=200"), null);
    assert.strictEqual(core.isScanCursor("12345"), true);
    assert.strictEqual(core.isScanCursor("12a;drop"), false);
    const usdcReceipt = buildReceipt({ title: "USDC bill", totalXlm: "4", asset: "USDC",
      destination: dest, participants: [{ name: "Ana" }, { name: "Ben" }],
      nonce: "abcdef0123456789", createdAt: "2026-12-25T00:00:00.000Z",
      expiresAt: new Date(Date.now() + 3 * 86400000).toISOString() });
    const plan = core.usdcDemoPlan(usdcReceipt, 0);
    assert.strictEqual(plan.issuer, core.USDC_ISSUERS.testnet);
    assert.strictEqual(plan.faucetUrl, "https://faucet.circle.com/");
    assert.strictEqual(plan.steps.length, 4);
    assert.ok(plan.humanStep.includes("captcha"));
    const ev = core.escrowStatusView(usdcReceipt, "2", "C" + "A".repeat(55),
      { paid: ["25000000", "10000000"], totalPaid: "35000000", totalDue: "40000000",
        settled: false, voided: false, released: false });
    assert.strictEqual(ev.participants[0].state, "overpaid");
    assert.strictEqual(ev.participants[1].state, "partial");
    assert.strictEqual(ev.participants[1].muxId, "129");
    const rp = core.reminderPlan(usdcReceipt, { participants: [
      { index: 0, name: "Ana", remainingStroops: "20000000" },
      { index: 1, name: "Ben", remainingStroops: "0" }] });
    assert.strictEqual(rp.schedule.length, 2);
    assert.strictEqual(rp.unpaidCount, 1);
    assert.ok(core.icsEvent(usdcReceipt, "https://example.test/?r=x").includes("URL:https://example.test/?r=x"));
  });


  check("iter6 core: bare claim plan validation + reconcile view", () => {
    const receipt = buildReceipt({ title: "Bare bill", totalXlm: "10", destination: dest,
      participants: [{ name: "Ana" }, { name: "Ben" }, { name: "Citra" }, { name: "Dimas" }],
      nonce: "abcdef0123456789", createdAt: "2026-12-25T00:00:00.000Z" });
    const contractId = "C" + "A".repeat(55);
    const ev = { txHash: "a".repeat(64), eventId: "0027642323617824768-0000000000",
      ledger: 123, from: "G" + "B".repeat(55), to: contractId,
      amountStroops: "25000000", muxId: "1" };
    const plan = core.bareClaimPlan(receipt, "0", 1, ev, contractId);
    assert.strictEqual(plan.ok, true);
    assert.strictEqual(plan.amount, "2.5");
    assert.strictEqual(plan.credited, false);
    assert.deepStrictEqual(plan.signers, ["organizer", "payer"]);
    assert.ok(plan.trust.includes("dual-attested") && plan.trust.includes("single-use"));
    const wrongShare = core.bareClaimPlan(receipt, "0", 2, ev, contractId);
    assert.strictEqual(wrongShare.ok, false);
    assert.ok(wrongShare.errors.some((e) => e.includes("share 1")));
    const wrongBill = core.bareClaimPlan(receipt, "3", 1, ev, contractId);
    assert.strictEqual(wrongBill.ok, false);
    const badEvidence = core.bareClaimPlan(receipt, "0", 1, { ...ev, txHash: "xyz" }, contractId);
    assert.strictEqual(badEvidence.ok, false);
    assert.strictEqual(core.isEventCursor("0027640090234716159-4294967295"), true);
    assert.strictEqual(core.isEventCursor("12345"), false);
    const rec = core.reconcileView("50000000", "25000000");
    assert.strictEqual(rec.excess, "2.5"); assert.strictEqual(rec.state, "bare-funds-present");
    const rec0 = core.reconcileView("0", "0");
    assert.strictEqual(rec0.state, "fully-accounted");
    const recNeg = core.reconcileView("100", "200");
    assert.strictEqual(recNeg.state, "UNDER-ACCOUNTED-BUG");
    assert.strictEqual(recNeg.excessNegative, true);
  });
  check("iter6 sim: bare transfer not credited, claim capped + single-use, paginated void", () => {
    const { createRegistry } = require("./contracts/escrow-sim");
    const reg = createRegistry();
    const bill = reg.createBill({ organizer: "org", destination: "dest",
      shares: ["25000000", "25000000"] });
    reg.pay("ana", bill, 0, "25000000");
    const excess = reg.bareTransfer("ben", reg.muxId(bill, 1), "25000000");
    assert.strictEqual(excess, "25000000");
    assert.strictEqual(reg.status(bill).paid[1], "0", "bare transfer not auto-credited");
    assert.throws(() => reg.claimBare(bill, 1, "ben", "25000001", "ev1", "org"), /insufficient bare excess/);
    assert.throws(() => reg.claimBare(bill, 1, "ben", "25000000", "ev1", "mallory"), /organizer must co-sign/);
    assert.strictEqual(reg.claimBare(bill, 1, "ben", "25000000", "ev1", "org"), "25000000");
    assert.throws(() => reg.claimBare(bill, 0, "ben", "1", "ev1", "org"), /evidence already used/);
    assert.deepStrictEqual(reg.reconcile(), { balance: "50000000", accounted: "50000000", excess: "0" });
    assert.throws(() => reg.void(bill, "org"), /settled bill cannot be voided/);
    const bill2 = reg.createBill({ organizer: "org", destination: "dest", shares: ["10000000", "10000000"] });
    reg.pay("ana", bill2, 0, "10000000");
    reg.voidBegin(bill2, "org");
    assert.strictEqual(reg.refundVoidedShare(bill2, 0), "10000000");
    assert.strictEqual(reg.refundVoidedShare(bill2, 0), "0", "idempotent per share");
  });
  check("iter6 reminder future-only schedule + USDC preflight", () => {
    const soon = buildReceipt({ title: "Soon", totalXlm: "4", destination: dest,
      participants: [{ name: "Ana" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z",
      expiresAt: new Date(Date.now() + 2 * 3600000).toISOString() });
    const rp = core.reminderPlan(soon, { participants: [{ index: 0, name: "Ana", remainingStroops: "40000000" }] });
    assert.strictEqual(rp.schedule.length, 1, "past 1-day alarm dropped, 1-hour kept");
    assert.strictEqual(rp.snoozeOptions.length, 1, "snooze past expiry dropped");
    const past = buildReceipt({ title: "Past", totalXlm: "4", destination: dest,
      participants: [{ name: "Ana" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z",
      expiresAt: new Date(Date.now() - 3600000).toISOString() });
    assert.strictEqual(core.reminderPlan(past, null).schedule.length, 0);
    const usdc = buildReceipt({ title: "USDC", totalXlm: "4", asset: "USDC", destination: dest,
      participants: [{ name: "Ana" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z" });
    const plan = core.usdcDemoPlan(usdc, 0);
    assert.ok(plan.preflight.collectorTrustline.includes("trustline"));
    assert.strictEqual(plan.preflight.verifyBeforePay.length, 3);
  });

  check("iter7 core: evidence tx+eventId, collapsed attestation, recover plan, retention", () => {
    const receipt = buildReceipt({ title: "Bare bill", totalXlm: "10", destination: dest,
      participants: [{ name: "Ana" }, { name: "Ben" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z" });
    const contractId = "C" + "A".repeat(55);
    const ev = { txHash: "b".repeat(64), eventId: "0027642323617824768-0000000001",
      ledger: 124, from: "G" + "B".repeat(55), to: contractId,
      amountStroops: "25000000", muxId: "1" };
    assert.strictEqual(core.bareEvidenceInput(ev.txHash, ev.eventId),
      "orbit-bare-evidence:v1:" + ev.txHash + ":" + ev.eventId);
    assert.strictEqual(core.bareEvidenceInput("xyz", ev.eventId), null);
    assert.strictEqual(core.bareEvidenceInput(ev.txHash, "bad id!"), null);
    const plan = core.bareClaimPlan(receipt, "0", 1, ev, contractId);
    assert.strictEqual(plan.ok, true);
    assert.ok(plan.evidenceInput.includes(ev.eventId));
    const collapsed = core.bareClaimPlan(receipt, "0", 1, { ...ev, from: dest }, contractId);
    assert.strictEqual(collapsed.ok, false);
    assert.ok(collapsed.errors.some((e) => e.includes("dual attestation would collapse")));
    const noEventId = core.bareClaimPlan(receipt, "0", 1, { ...ev, eventId: undefined }, contractId);
    assert.strictEqual(noEventId.ok, false);
    const recoverOpen = core.recoverBarePlan(receipt, "0", 1, ev, contractId, {});
    assert.strictEqual(recoverOpen.ok, false);
    assert.ok(recoverOpen.errors.some((e) => e.includes("still open")));
    const recoverClosed = core.recoverBarePlan(receipt, "0", 1, ev, contractId, { released: true });
    assert.strictEqual(recoverClosed.ok, true);
    assert.strictEqual(recoverClosed.returnsTo, ev.from);
    assert.ok(recoverClosed.contractCall.startsWith("recover_bare"));
    const ret = core.eventRetentionPlan("1000", 5000, 9000, 20000);
    assert.strictEqual(ret.startLedger, 5000);
    assert.strictEqual(ret.prunedLedgers, 4000);
    assert.strictEqual(ret.complete, false);
    assert.ok(ret.note.includes("pruned 4000"));
    const retOk = core.eventRetentionPlan("2000", 1000, 9000, 20000);
    assert.strictEqual(retOk.complete, true);
    assert.strictEqual(retOk.startLedger, 2000);
  });
  check("iter7 sim: recover closed bill, collapsed attestation, shared evidence", () => {
    const { createRegistry } = require("./contracts/escrow-sim");
    const reg = createRegistry();
    const bill = reg.createBill({ organizer: "org", destination: "dest", shares: ["25000000"] });
    assert.throws(() => reg.recoverBare(bill, 0, "ben", "1", "evx", "org"), /still open/);
    reg.pay("ana", bill, 0, "25000000");
    assert.strictEqual(reg.release(bill), "25000000");
    reg.bareTransfer("citra", reg.muxId(bill, 0), "10000000");
    assert.throws(() => reg.claimBare(bill, 0, "citra", "10000000", "evlate", "org"), /already released/);
    assert.throws(() => reg.recoverBare(bill, 0, "org", "10000000", "evlate", "org"), /collapsed/);
    assert.strictEqual(reg.recoverBare(bill, 0, "citra", "10000000", "evlate", "org"), "10000000");
    assert.deepStrictEqual(reg.reconcile(), { balance: "0", accounted: "0", excess: "0" });
    assert.throws(() => reg.recoverBare(bill, 0, "citra", "1", "evlate", "org"), /evidence already used/);
    const bill2 = reg.createBill({ organizer: "org", destination: "dest", shares: ["10000000"], expiry: 100 });
    reg.bareTransfer("ben", reg.muxId(bill2, 0), "5000000");
    assert.throws(() => reg.claimBare(bill2, 0, "org", "5000000", "ev2", "org", 50), /collapsed/);
    assert.throws(() => reg.claimBare(bill2, 0, "ben", "5000000", "ev2", "org", 100), /expired/);
    assert.strictEqual(reg.recoverBare(bill2, 0, "ben", "5000000", "ev2", "org", 100), "5000000");
  });
  check("iter7 reminder/ics/usdc: no past remindAt, folded ics, faucet requests", () => {
    const past = buildReceipt({ title: "Past\r\nBill; x, y " + "z".repeat(90), totalXlm: "4",
      destination: dest, participants: [{ name: "Ana" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z",
      expiresAt: new Date(Date.now() - 3600000).toISOString() });
    const rp = core.reminderPlan(past, null);
    assert.strictEqual(rp.remindAt, null);
    assert.strictEqual(rp.snoozeOptions.length, 0);
    const ics = core.icsEvent(past, "http://x.test/?r=tok");
    for (const line of ics.split("\r\n")) assert.ok(line.length <= 75, "ics line folded: " + line.length);
    assert.ok(!ics.includes("\r\nBill"), "CR in title escaped, not a raw line break");
    const big = buildReceipt({ title: "Big USDC", totalXlm: "45", asset: "USDC", destination: dest,
      participants: [{ name: "Ana" }], nonce: "abcdef0123456789",
      createdAt: "2026-12-25T00:00:00.000Z" });
    const plan = core.usdcDemoPlan(big, 0);
    assert.strictEqual(plan.faucetRequestsNeeded, 3);
    assert.ok(plan.faucetNote.includes("repeat the faucet"));
  });
  check("iter7 MCP tools + host-header guard", () => {
    const mcp = require("./mcp/server");
    const init = mcp.handle({ method: "initialize" });
    assert.strictEqual(init.serverInfo.name, "orbit-receipt");
    const tools = mcp.handle({ method: "tools/list" }).tools;
    assert.strictEqual(tools.length, 6);
    const created = JSON.parse(mcp.handle({ method: "tools/call",
      params: { name: "orbit_create_receipt", arguments: { title: "MCP dinner",
        total: "10", destination: dest, participants: ["Ana", "Ben"] } } }).content[0].text);
    assert.ok(created.sharePath.startsWith("/?r="));
    assert.strictEqual(created.participants[0].share, "5");
    assert.ok(created.participants[0].sep7.startsWith("web+stellar:pay?"));
    const esc = JSON.parse(mcp.handle({ method: "tools/call",
      params: { name: "orbit_escrow_plan", arguments: { token: created.token, billId: "2" } } }).content[0].text);
    assert.strictEqual(esc.shares[1].muxId, "129");
    assert.strictEqual(originFor({ headers: { host: "evil.test:8443" } }), "http://evil.test:8443");
    assert.strictEqual(originFor({ headers: { host: 'x.test/"><script>' } }), "http://localhost");
    assert.strictEqual(originFor({ headers: {} }), "http://localhost");
  });


  check("iter8 webhook event: types, idempotency deterministic, changed flag", () => {
    const st = (payments) => core.matchPayments(receipt, participantMemos, payments);
    const none = core.webhookEvent(receipt, st([]), { receiptMemo: "ab".repeat(32) });
    assert.strictEqual(none.type, "receipt.unpaid");
    assert.strictEqual(none.delivery.subscriptionStored, false);
    const part = core.webhookEvent(receipt, st([pay(0, "2.5", { txHash: "aa".repeat(32) })]),
      { receiptMemo: "ab".repeat(32), previousSettledStroops: "0" });
    assert.strictEqual(part.type, "receipt.partially_paid");
    assert.strictEqual(part.data.changed, true);
    assert.strictEqual(part.data.settled, "2.5");
    assert.strictEqual(part.data.remainingStroops, "75000000");
    const again = core.webhookEvent(receipt, st([pay(0, "2.5", { txHash: "aa".repeat(32) })]),
      { receiptMemo: "ab".repeat(32), nowMs: Date.now() + 60000 });
    assert.strictEqual(again.idempotencyInput, part.idempotencyInput,
      "same state redelivered later keeps the idempotency key");
    const full = core.webhookEvent(receipt, st([0,1,2,3].map((i) => pay(i, "2.5", { txHash: String(i).repeat(64) }))),
      { receiptMemo: "ab".repeat(32) });
    assert.strictEqual(full.type, "receipt.settled");
    assert.notStrictEqual(full.idempotencyInput, part.idempotencyInput);
    const over = core.webhookEvent(receipt, st([0,1,2,3].map((i) => pay(i, i === 2 ? "3" : "2.5", { txHash: String(i).repeat(64) }))),
      { receiptMemo: "ab".repeat(32) });
    assert.strictEqual(over.type, "receipt.overpaid");
    assert.strictEqual(over.data.overStroops, "5000000");
    assert.strictEqual(over.data.asset, "XLM"); assert.strictEqual(over.data.issuer, null);
    assert.ok(core.webhookRetryPlan().delaysSeconds.length === 5);
  });
  check("iter8 webhook signature: verify, tamper, stale, malformed", () => {
    const secret = "test-secret-at-least-16-chars";
    const raw = JSON.stringify({ type: "receipt.settled", n: 1 });
    const now = Math.floor(Date.now() / 1000);
    const { header } = signWebhook(raw, secret, now);
    assert.ok(/^t=\d+,v1=[a-f0-9]{64}$/.test(header));
    assert.strictEqual(verifyWebhook(raw, header, secret, { nowSec: now }).ok, true);
    assert.strictEqual(verifyWebhook(raw.replace("settled", "overpaid"), header, secret, { nowSec: now }).ok, false,
      "tampered body fails");
    assert.strictEqual(verifyWebhook(raw, header, "wrong-secret-wrong-secret", { nowSec: now }).ok, false);
    assert.strictEqual(verifyWebhook(raw, header, secret, { nowSec: now + 301 }).ok, false, "stale replay rejected");
    assert.strictEqual(verifyWebhook(raw, "garbage", secret, { nowSec: now }).ok, false);
    assert.strictEqual(core.parseWebhookSignature(header).t, now);
    assert.strictEqual(core.webhookSigningPayload(123, "body"), "123.body");
  });
  check("iter8 webhook URL policy + private IP guard (SSRF)", () => {
    assert.strictEqual(core.webhookUrlPolicy("https://shop.example.com/hook").ok, true);
    for (const bad of ["http://shop.example.com/hook", "https://127.0.0.1/hook",
      "https://localhost/hook", "https://user:pass@shop.example.com/hook",
      "https://shop.example.com:8443/hook", "https://10.0.0.5/hook",
      "https://internal.local/hook", "not a url", ""])
      assert.strictEqual(core.webhookUrlPolicy(bad).ok, false, bad);
    for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
      "127.0.0.1", "169.254.169.254", "100.64.0.1", "::1", "fe80::1", "fd00::1"])
      assert.strictEqual(isPrivateIp(ip), true, ip);
    for (const ip of ["8.8.8.8", "172.32.0.1", "1.1.1.1"])
      assert.strictEqual(isPrivateIp(ip), false, ip);
  });
  check("iter8 MCP webhook plan tool", () => {
    const mcp = require("./mcp/server");
    const plan = JSON.parse(mcp.handle({ method: "tools/call",
      params: { name: "orbit_webhook_plan", arguments: { token: view.token,
        callbackUrl: "https://shop.example.com/hook" } } }).content[0].text);
    assert.strictEqual(plan.stateless, true);
    assert.ok(plan.eventTypes.includes("receipt.settled"));
    assert.strictEqual(plan.callbackPolicy.ok, true);
    assert.ok(plan.signature.includes("HMAC-SHA256"));
  });


  // ---- iter9 caller SDK: retry driver, rotation, dedupe, templates ----
  const sdk = require("./sdk/orbit-retry");
  check("iter9 SDK verifySignature: rotation, tamper, stale, short secret", () => {
    const raw = JSON.stringify({ type: "receipt.settled" });
    const now = Math.floor(Date.now() / 1000);
    const oldSecret = "old-secret-at-least-16-chars";
    const newSecret = "new-secret-at-least-16-chars";
    const { header } = signWebhook(raw, oldSecret, now);
    const rotated = sdk.verifySignature(raw, header, [newSecret, oldSecret], { nowSec: now });
    assert.strictEqual(rotated.ok, true, "previous secret still verifies during rotation");
    assert.strictEqual(rotated.secretIndex, 1);
    assert.strictEqual(sdk.verifySignature(raw, header, newSecret, { nowSec: now }).ok, false);
    assert.strictEqual(sdk.verifySignature(raw + " ", header, [newSecret, oldSecret], { nowSec: now }).ok, false, "tamper");
    assert.strictEqual(sdk.verifySignature(raw, header, [oldSecret], { nowSec: now + 301 }).ok, false, "stale");
    assert.strictEqual(sdk.verifySignature(raw, header, ["short"], { nowSec: now }).ok, false, "short secret unusable");
    assert.strictEqual(sdk.verifySignature(raw, "garbage", [oldSecret], { nowSec: now }).ok, false);
  });
  check("iter9 SDK dedupe store: persist, prune, corrupt file, cap", () => {
    const fs = require("fs"), os = require("os"), path = require("path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-dedupe-"));
    const file = path.join(dir, "dedupe.json");
    const a = sdk.createDedupeStore({ file });
    a.mark("evt_1", 1000); assert.strictEqual(a.has("evt_1", 2000), true);
    const b = sdk.createDedupeStore({ file });
    assert.strictEqual(b.has("evt_1", 2000), true, "survives cron restart via file");
    assert.strictEqual(b.has("evt_1", 1000 + 8 * 24 * 3600 * 1000), false, "pruned after max age");
    fs.writeFileSync(file, "{corrupt");
    const c = sdk.createDedupeStore({ file });
    assert.strictEqual(c.size(), 0, "corrupt file starts empty, never crashes cron");
    const capped = sdk.createDedupeStore({ maxEntries: 3 });
    for (let i = 0; i < 5; i++) capped.mark("evt_" + i, 1000 + i);
    assert.strictEqual(capped.size(), 3);
    assert.strictEqual(capped.has("evt_4", 2000), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  check("iter9 SDK jitter deterministic + bounded, schedule shape", () => {
    assert.strictEqual(sdk.jitterSeconds(0, "evt_x"), 0);
    assert.strictEqual(sdk.jitterSeconds(600, "evt_x"), sdk.jitterSeconds(600, "evt_x"));
    assert.ok(sdk.jitterSeconds(600, "evt_x") <= 120, "jitter <=20% of base");
    const sched = sdk.retrySchedule(null, "evt_x");
    assert.strictEqual(sched.length, 5);
    assert.deepStrictEqual(sched.map((x) => x.attempt), [1, 2, 3, 4, 5]);
    assert.ok(sched[4].delaySeconds >= 1800 && sched[4].delaySeconds <= 2160);
  });
  await checkAsync("iter9 SDK deliverWithRetry: 502,502 then accepted + dedupe marked", async () => {
    const replies = [
      { status: 502, body: { idempotencyKey: "evt_a", event: { type: "receipt.settled" }, delivery: { delivered: false, receiverStatus: 503 } } },
      { status: 502, body: { idempotencyKey: "evt_a", event: { type: "receipt.settled" }, delivery: { delivered: false, receiverStatus: 503 } } },
      { status: 200, body: { idempotencyKey: "evt_a", event: { type: "receipt.settled" }, delivery: { delivered: true, receiverStatus: 200 } } },
    ];
    let i = 0; const waits = [];
    const dedupe = sdk.createDedupeStore({});
    const r = await sdk.deliverWithRetry({ origin: "https://orbit.example", token: "tok",
      callbackUrl: "https://shop.example/hook", delaysSeconds: [0, 1, 2], dedupe,
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async () => { const x = replies[i++]; return { status: x.status, json: async () => x.body }; } });
    assert.strictEqual(r.delivered, true);
    assert.strictEqual(r.attempts.length, 3);
    assert.strictEqual(waits.length, 2, "slept only between attempts");
    assert.strictEqual(dedupe.has("evt_a"), true, "accepted key recorded");
  });
  await checkAsync("iter9 SDK deliverWithRetry: non-retryable 501 stops, exhausted reports", async () => {
    let calls = 0;
    const r501 = await sdk.deliverWithRetry({ origin: "https://o.example", token: "t",
      callbackUrl: "https://s.example/h", delaysSeconds: [0, 1, 2], sleep: async () => {},
      fetchImpl: async () => { calls++; return { status: 501, json: async () => ({ error: "unsigned" }) }; } });
    assert.strictEqual(r501.delivered, false);
    assert.strictEqual(calls, 1, "501 never burns the retry schedule");
    assert.ok(/non-retryable/.test(r501.stoppedBecause));
    const rEx = await sdk.deliverWithRetry({ origin: "https://o.example", token: "t",
      callbackUrl: "https://s.example/h", delaysSeconds: [0, 0], sleep: async () => {},
      fetchImpl: async () => ({ status: 502, json: async () => ({ idempotencyKey: "evt_z",
        event: { type: "receipt.unpaid" }, delivery: { delivered: false, receiverStatus: null } }) }) });
    assert.strictEqual(rEx.delivered, false);
    assert.strictEqual(rEx.attempts.length, 2);
    assert.ok(/exhausted/.test(rEx.stoppedBecause));
  });
  await checkAsync("iter9 SDK deliverWithRetry: deduped state + state change new key", async () => {
    const dedupe = sdk.createDedupeStore({});
    dedupe.mark("evt_done");
    const rDup = await sdk.deliverWithRetry({ origin: "https://o.example", token: "t",
      callbackUrl: "https://s.example/h", delaysSeconds: [0, 0, 0], dedupe, sleep: async () => {},
      fetchImpl: async () => ({ status: 502, json: async () => ({ idempotencyKey: "evt_done",
        event: { type: "receipt.settled" }, delivery: { delivered: false, receiverStatus: 409 } }) }) });
    assert.strictEqual(rDup.delivered, true, "already-accepted state is success, not failure");
    assert.strictEqual(rDup.attempts.length, 1);
    const seq = [
      { status: 502, body: { idempotencyKey: "evt_partial", event: { type: "receipt.partially_paid" }, delivery: { delivered: false, receiverStatus: 503 } } },
      { status: 200, body: { idempotencyKey: "evt_settled", event: { type: "receipt.settled" }, delivery: { delivered: true, receiverStatus: 200 } } },
    ];
    let i = 0;
    const rCh = await sdk.deliverWithRetry({ origin: "https://o.example", token: "t",
      callbackUrl: "https://s.example/h", delaysSeconds: [0, 0], sleep: async () => {},
      fetchImpl: async () => { const x = seq[i++]; return { status: x.status, json: async () => x.body }; } });
    assert.strictEqual(rCh.idempotencyKey, "evt_settled", "payment between attempts = new state, new key");
    assert.strictEqual(rCh.eventType, "receipt.settled");
  });
  check("iter9 SDK reminderDue: closed never, schedule, expired, USDC-shaped", () => {
    const ev = (type, unpaid, schedule) => ({ type, data: { asset: "USDC",
      issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      reminder: { unpaidCount: unpaid, schedule } } });
    const t0 = Date.parse("2026-12-26T00:00:00Z");
    assert.strictEqual(sdk.reminderDue(ev("receipt.settled", 0, []), t0).due, false);
    assert.strictEqual(sdk.reminderDue(ev("receipt.voided", 2, []), t0).due, false);
    assert.strictEqual(sdk.reminderDue(ev("receipt.expired", 2, []), t0).due, true);
    const sched = [{ kind: "1d", at: "2026-12-25T00:00:00Z" }, { kind: "1h", at: "2026-12-27T00:00:00Z" }];
    const due = sdk.reminderDue(ev("receipt.partially_paid", 1, sched), t0);
    assert.strictEqual(due.due, true); assert.ok(/1d/.test(due.reason));
    const early = sdk.reminderDue(ev("receipt.unpaid", 4,
      [{ kind: "1d", at: "2026-12-27T00:00:00Z" }]), t0);
    assert.strictEqual(early.due, false);
    assert.strictEqual(early.nextAt, "2026-12-27T00:00:00Z");
  });
  check("iter9 templates + chapters + panel copy present, no secret in templates", () => {
    const fs = require("fs");
    const read = (f) => fs.readFileSync(f, "utf8");
    assert.ok(read("docs/templates/crontab.example").includes("sdk/orbit-retry.js"));
    assert.ok(read("docs/templates/github-actions-webhook-retry.yml").includes("secrets.ORBIT_TOKEN"));
    assert.ok(read("docs/templates/systemd/orbit-retry.timer").includes("OnUnitActiveSec=5min"));
    assert.ok(read("docs/templates/systemd/orbit-retry.service").includes("NoNewPrivileges=true"));
    for (const f of ["docs/templates/crontab.example",
      "docs/templates/github-actions-webhook-retry.yml",
      "docs/templates/systemd/retry.env.example"])
      assert.ok(!/ORBIT_WEBHOOK_SECRET=/.test(read(f)), f + " must not carry the signing secret");
    assert.ok(read("docs/ui-demo-chapters.vtt").startsWith("WEBVTT"));
    const html = read("index.html");
    assert.ok(html.includes('kind="chapters"') && html.includes("sdk/orbit-retry.js"));
    assert.ok(html.includes('aria-describedby="webhook-note"'));
  });

  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await checkAsync("GET / serves static app with security headers", async () => {
      const home = await fetch(base + "/");
      assert.strictEqual(home.status, 200);
      const html = await home.text();
      assert.ok(html.includes("Create a split bill") && html.includes("Verify a transaction"));
      assert.strictEqual(home.headers.get("x-content-type-options"), "nosniff");
      assert.ok((home.headers.get("content-security-policy") || "").includes("default-src 'self'"));
      for (const f of ["/core.js", "/app.js", "/proof.json", "/docs/ui-iter11-demo.mp4", "/docs/ui-iter11-demo.vtt", "/docs/ui-badge-payout.png", "/docs/share-card.png", "/docs/receipt-proof.png", "/docs/status-board.png", "/docs/proof-replay.mp4", "/docs/ui-demo-chapters.vtt", "/docs/MARKET.md", "/docs/SOROBAN-ROADMAP.md"]) assert.strictEqual((await fetch(base + f)).status, 200, f);
    });
    await checkAsync("GET /health: no custody, no storage", async () => {
      const h = await (await fetch(base + "/health")).json();
      assert.strictEqual(h.ok, true); assert.strictEqual(h.custody, "none");
      assert.ok(h.storage.includes("share link"));
      assert.ok(h.features.includes("freighter-wallet") && h.features.includes("payments-scan-10000+cursor"));
    });
    await checkAsync("POST /api/receipts equal + custom + errors", async () => {
      const created = await fetch(base + "/api/receipts", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "API bill", totalXlm: "10", destination: dest,
          participants: [{ name: "A" }, { name: "B" }, { name: "C" }] }) });
      assert.strictEqual(created.status, 201);
      const body = await created.json();
      assert.deepStrictEqual(body.participants.map((p) => p.shareStroops),
        ["33333334", "33333333", "33333333"]);
      const badJson = await fetch(base + "/api/receipts", { method: "POST", body: "{nope" });
      assert.strictEqual(badJson.status, 400);
      const badDest = await fetch(base + "/api/receipts", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "x", totalXlm: "1", destination: "nope", participants: [{ name: "A" }] }) });
      assert.strictEqual(badDest.status, 400);
      const tooBig = await fetch(base + "/api/receipts", { method: "POST", body: "x".repeat(40000) });
      assert.strictEqual(tooBig.status, 413);
    });
    await checkAsync("LIVE proof: fresh server reads status from token alone", async () => {
      const res = await fetch(`${base}/api/status?r=${encodeURIComponent(proof.token)}`);
      assert.strictEqual(res.status, 200);
      const s = await res.json();
      assert.deepStrictEqual(s.participants.map((p) => p.status), ["paid", "paid", "overpaid", "partial"]);
      assert.strictEqual(s.totalPaidXlm, "10"); assert.strictEqual(s.totalDueXlm, "10");
      assert.strictEqual(s.settled, true); assert.strictEqual(s.exact, true);
      assert.strictEqual(s.countedPayments.length, 5);
      assert.ok(s.scannedPayments >= 5 && s.scanComplete === true, "payments scan complete");
      assert.ok(s.reminderPlan && s.voidAuth, "status carries reminder plan + void auth");
      assert.strictEqual(s.receipt.title, "Team dinner (demo)");
    });
    await checkAsync("LIVE verify: exact/over/under classification + uppercase hash", async () => {
      const byKind = Object.fromEntries(proof.payments.map((p) => [p.participant + p.kind, p]));
      const ana = await (await fetch(`${base}/api/verify/${proof.payments[0].txHash.toUpperCase()}?r=${encodeURIComponent(proof.token)}`)).json();
      assert.strictEqual(ana.successful, true);
      assert.strictEqual(ana.classification.verdict, "exact");
      assert.strictEqual(ana.countedInStatus, true);
      const citra = await (await fetch(`${base}/api/verify/${proof.payments[3].txHash}?r=${encodeURIComponent(proof.token)}`)).json();
      assert.strictEqual(citra.classification.verdict, "overpaid");
      const dimas = await (await fetch(`${base}/api/verify/${proof.payments[4].txHash}?r=${encodeURIComponent(proof.token)}`)).json();
      assert.strictEqual(dimas.classification.verdict, "underpaid");
      const missing = await fetch(`${base}/api/verify/${"0".repeat(64)}`);
      assert.strictEqual(missing.status, 404);
    });
    await checkAsync("tampered token rejected by API", async () => {
      const payload = JSON.parse(Buffer.from(proof.token.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
      payload.r.title = "Tampered";
      const token = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const res = await fetch(`${base}/api/status?r=${encodeURIComponent(token)}`);
      assert.strictEqual(res.status, 400);
      assert.ok((await res.json()).error.includes("integrity"));
    });

    await checkAsync("PWA shell + SEO/OG + i18n markers served", async () => {
      const manifest = await (await fetch(base + "/manifest.webmanifest")).json();
      assert.strictEqual(manifest.display, "standalone");
      assert.ok(manifest.icons.length >= 2);
      const sw = await (await fetch(base + "/sw.js")).text();
      assert.ok(sw.includes("NEVER cached") && sw.includes("/api/"));
      const home = await (await fetch(base + "/")).text();
      for (const marker of ["og:image", "twitter:card", "manifest.webmanifest", "lang-toggle",
        "f-network", "Mainnet — read-only", "application/ld+json", "Content-Security-Policy",
        "wallet-btn", "Connect Freighter", "f-organizer", "10,000"])
        assert.ok(home.includes(marker), marker);
      assert.strictEqual((await fetch(base + "/icon-192.png")).status, 200);
      assert.strictEqual((await fetch(base + "/robots.txt")).status, 200);
      const escrow = await (await fetch(base + "/docs/escrow-proof.json")).json();
      assert.ok(escrow.contractId.startsWith("C") && escrow.steps.length === 19,
        "escrow registry v5 proof served with 19 transactions");
      assert.strictEqual(escrow.version, 5);
      assert.ok(escrow.lateBareTransfer && escrow.lateBareTransfer.muxId === "2",
        "late bare transfer after release recorded for recover_bare");
      assert.ok(escrow.bareTransfer && escrow.bareTransfer.muxId === "1",
        "bare SAC transfer recorded in proof");
      assert.strictEqual(escrow.negativeChecks.length, 4);
      assert.ok(escrow.negativeChecks.every((n) => n.simulationFailedAsExpected));
      assert.ok(escrow.muxedAddresses.length === 4 && escrow.muxedAddresses.every((w) => w.startsWith("W")),
        "CAP-0084 W addresses recorded per share");
      assert.ok(home.includes("escrow-panel") && home.includes("CAP-0084"));
      assert.ok(home.includes("soroban-testnet.stellar.org"), "CSP allows Soroban RPC");
      const appJs = await (await fetch(base + "/app.js")).text();
      for (const marker of ["pay_muxed", "create_bill", "encodeMuxedContractAddress", "escrow-release", "escrow-void", "escrowFindBare", "claim_bare", "to_muxed_id"])
        assert.ok(appJs.includes(marker), marker);
    });
    await checkAsync("POST /api/void mints superseding link; refund-plan reads proof overpayment", async () => {
      const voided = await fetch(base + "/api/void", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ r: proof.token, reason: "test void" }) });
      assert.strictEqual(voided.status, 201);
      const vbody = await voided.json();
      assert.strictEqual(vbody.receipt.voidReason, "test void");
      assert.ok(vbody.note.includes("never move automatically"));
      const plan = await (await fetch(`${base}/api/refund-plan?r=${encodeURIComponent(proof.token)}`)).json();
      assert.strictEqual(plan.entries.length, 1, "Citra overpaid by 0.5");
      assert.strictEqual(plan.entries[0].participant, "Citra");
      assert.strictEqual(plan.entries[0].amountXlm, "0.5");
      assert.ok(plan.entries[0].sep7.startsWith("web+stellar:pay?"));
      const vplan = await (await fetch(`${base}/api/refund-plan?r=${encodeURIComponent(vbody.token)}`)).json();
      assert.strictEqual(vplan.totalRefundXlm, "10", "voided proof refunds all 10 XLM counted");
      const status = await (await fetch(`${base}/api/status?r=${encodeURIComponent(proof.token)}`)).json();
      assert.ok(status.shareMessage.id.includes("Patungan"));
      assert.strictEqual(status.refundPlan.entries.length, 1);
    });
    await checkAsync("LIVE mainnet read-only status reads mainnet Horizon, moves nothing", async () => {
      const created = await fetch(base + "/api/receipts", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Mainnet read check", totalXlm: "1", network: "mainnet",
          destination: core.USDC_ISSUERS.mainnet, participants: [{ name: "Reader" }] }) });
      assert.strictEqual(created.status, 201);
      const body = await created.json();
      assert.strictEqual(body.network, "mainnet"); assert.strictEqual(body.readOnly, true);
      const status = await (await fetch(`${base}/api/status?r=${encodeURIComponent(body.token)}&scan=5`)).json();
      assert.strictEqual(status.network, "mainnet");
      assert.strictEqual(status.participants[0].status, "unpaid");
      assert.ok(status.scannedTransactions >= 1, "read real mainnet transactions");
    });

    await checkAsync("LIVE price API: USD+IDR indicative with source", async () => {
      const res = await fetch(base + "/api/price?asset=XLM");
      assert.strictEqual(res.status, 200);
      const price = await res.json();
      assert.ok(price.usd > 0 && price.idr > 0, "both currencies priced");
      assert.strictEqual(price.source, "CoinGecko"); assert.strictEqual(price.indicative, true);
      assert.ok(price.updatedAt && price.note.includes("settlement"));
    });
    await checkAsync("POST /api/void organizer-signed via API; bad signature 400", async () => {
      const organizer = StellarSdk.Keypair.random();
      const created = await (await fetch(base + "/api/receipts", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "API signed void", totalXlm: "4", destination: dest,
          organizer: organizer.publicKey(), participants: [{ name: "A" }, { name: "B" }] }) })).json();
      assert.strictEqual(created.organizer, organizer.publicKey());
      const voidedAt = new Date().toISOString();
      const unsigned = core.voidReceipt(created.receipt, created.receiptMemo, "api test", voidedAt);
      const sig = Buffer.from(organizer.signMessage(core.voidSigningMessage(unsigned))).toString("base64");
      const ok = await fetch(base + "/api/void", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ r: created.token, reason: "api test", voidedAt,
          signer: organizer.publicKey(), signature: sig }) });
      assert.strictEqual(ok.status, 201);
      const vbody = await ok.json();
      assert.strictEqual(vbody.voidAuth.state, "organizer-signed");
      assert.strictEqual(vbody.voidAuth.valid, true);
      const bad = await fetch(base + "/api/void", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ r: created.token, reason: "api test", voidedAt,
          signer: organizer.publicKey(),
          signature: Buffer.from(StellarSdk.Keypair.random().signMessage("nope")).toString("base64") }) });
      assert.strictEqual(bad.status, 400);
    });
    await checkAsync("LIVE escrow JSON API: status+contributions+plan+ics+bad input", async () => {
      const esc = await (await fetch(base + "/docs/escrow-proof.json")).json();
      const st = await (await fetch(`${base}/api/escrow-status?bill=0&r=${encodeURIComponent(proof.token)}&contributions=1`)).json();
      assert.strictEqual(st.contractId, esc.contractId);
      assert.strictEqual(st.settled, true); assert.strictEqual(st.released, true);
      assert.strictEqual(st.totalPaid, "10"); assert.strictEqual(st.totalDue, "10");
      assert.strictEqual(st.participants.length, 4);
      assert.ok(st.participants.every((p) => p.state === "paid" && p.wAddress.startsWith("W")));
      assert.strictEqual(st.participants[1].contributions.length, 1, "bare-claimed share contributor audited via API");
      assert.strictEqual(st.participants[1].contributions[0].amount, "2.5");
      const plan = await (await fetch(`${base}/api/escrow-plan?r=${encodeURIComponent(proof.token)}&bill=0`)).json();
      assert.strictEqual(plan.canCreate, true);
      assert.ok(plan.shares[0].wAddress.startsWith("W") && plan.statusApi.includes("escrow-status"));
      assert.strictEqual((await fetch(base + "/api/escrow-status?bill=abc")).status, 400);
      assert.strictEqual((await fetch(`${base}/api/escrow-status?bill=999999&r=${encodeURIComponent(proof.token)}`)).status, 404);
      const ics = await fetch(`${base}/api/reminder.ics?r=${encodeURIComponent(proof.token)}`);
      assert.strictEqual(ics.status, 200);
      const icsText = await ics.text();
      assert.ok(icsText.includes("TRIGGER:-P1D") && icsText.includes("TRIGGER:-PT1H"), "two calendar alarms");
      const health = await (await fetch(base + "/health")).json();
      assert.strictEqual(health.version, "2.10.2");
      assert.ok(health.features.includes("signed-webhook-stateless"));
      assert.ok(health.features.includes("escrow-status-json-api"));
      assert.ok(health.features.includes("bare-transfer-detection+claim"));
    });

    await checkAsync("LIVE bare-transfers + reconcile API: claimed bare excluded, excess zero", async () => {
      const esc = await (await fetch(base + "/docs/escrow-proof.json")).json();
      const fromLedger = esc.bareTransfer.ledger - 5;
      const scan = await (await fetch(
        `${base}/api/bare-transfers?bill=0&index=1&r=${encodeURIComponent(proof.token)}&fromLedger=${fromLedger}`)).json();
      assert.strictEqual(scan.contractId, esc.contractId);
      assert.ok(scan.transfersToRegistry >= 1, "SAC transfer events to registry found");
      assert.strictEqual(scan.bareCandidates.length, 0,
        "claimed bare transfer excluded via bareclaim event (not double-counted)");
      assert.ok(scan.alreadyCredited >= 1, "credited transfer recognised");
      assert.ok(scan.note.includes("NOT credited"));
      const rec = await (await fetch(
        `${base}/api/escrow-reconcile?r=${encodeURIComponent(proof.token)}`)).json();
      assert.strictEqual(rec.contractId, esc.contractId);
      assert.strictEqual(rec.state, "fully-accounted");
      assert.strictEqual(rec.excessStroops, "0");
      assert.strictEqual((await fetch(base + "/api/bare-transfers?bill=abc")).status, 400);
      const faq = await fetch(base + "/docs/FAQ.md");
      assert.strictEqual(faq.status, 200);
      assert.ok((await faq.text()).includes("claim_bare"));
      const home = await (await fetch(base + "/")).text();
      assert.ok(home.includes("demo-video") && home.includes("ui-demo.vtt") && home.includes('preload="none"'),
        "video panel with captions, no preload cost");
    });
    await checkAsync("iter7 API: openapi + CORS + ETag/Range/HEAD static", async () => {
      const spec = await fetch(base + "/api/openapi.json");
      assert.strictEqual(spec.status, 200);
      assert.strictEqual(spec.headers.get("access-control-allow-origin"), "*");
      const specJson = await spec.json();
      assert.strictEqual(specJson.openapi, "3.0.3");
      assert.ok(specJson.paths["/api/bare-transfers"] && specJson.paths["/api/status"]);
      const opt = await fetch(base + "/api/status", { method: "OPTIONS" });
      assert.strictEqual(opt.status, 204);
      assert.ok((opt.headers.get("access-control-allow-methods") || "").includes("GET"));
      const home = await fetch(base + "/");
      const etag = home.headers.get("etag");
      assert.ok(etag, "static ETag present");
      const cached = await fetch(base + "/", { headers: { "If-None-Match": etag } });
      assert.strictEqual(cached.status, 304);
      const head = await fetch(base + "/docs/ui-demo.mp4", { method: "HEAD" });
      assert.strictEqual(head.status, 200);
      assert.ok(Number(head.headers.get("content-length")) > 1000000);
      const range = await fetch(base + "/docs/ui-demo.mp4", { headers: { Range: "bytes=0-99" } });
      assert.strictEqual(range.status, 206);
      assert.strictEqual((await range.arrayBuffer()).byteLength, 100);
      assert.ok((range.headers.get("content-range") || "").startsWith("bytes 0-99/"));
      const badRange = await fetch(base + "/docs/ui-demo.mp4", { headers: { Range: "bytes=999999999-" } });
      assert.strictEqual(badRange.status, 416);
      const integ = await fetch(base + "/docs/INTEGRATION.md");
      assert.strictEqual(integ.status, 200);
      assert.ok((await integ.text()).includes("recover_bare"));
    });

    await checkAsync("iter8 LIVE webhook: signed event from proof + delivery to receiver + guards", async () => {
      const http = require("http");
      // No secret configured: event is honestly unsigned, delivery refuses.
      delete process.env.ORBIT_WEBHOOK_SECRET;
      const unsigned = await (await fetch(base + "/api/webhook-event", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ r: proof.token }) })).json();
      assert.strictEqual(unsigned.signed, false);
      assert.ok(unsigned.note.includes("UNSIGNED"));
      assert.strictEqual(unsigned.event.type, "receipt.settled",
        "proof settled exact 10/10 from Horizon at trigger time");
      assert.strictEqual(unsigned.event.data.settled, "10");
      assert.ok(unsigned.idempotencyKey.startsWith("evt_"));
      const refused = await fetch(base + "/api/webhook/deliver", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ r: proof.token, callbackUrl: "https://shop.example.com/hook" }) });
      assert.strictEqual(refused.status, 501, "unsigned delivery never sent");
      // With secret: signed, verifiable, deterministic idempotency.
      process.env.ORBIT_WEBHOOK_SECRET = "test-secret-at-least-16-chars";
      const signed = await (await fetch(base + "/api/webhook-event", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ r: proof.token, previousSettledStroops: "0" }) })).json();
      assert.strictEqual(signed.signed, true);
      assert.strictEqual(signed.event.data.changed, true);
      assert.strictEqual(signed.idempotencyKey, unsigned.idempotencyKey,
        "same settled state, same idempotency key across triggers");
      assert.strictEqual(verifyWebhook(JSON.stringify(signed.event), signed.signatureHeader,
        "test-secret-at-least-16-chars").ok, true);
      // SSRF: private callback rejected before any connection.
      const ssrf = await fetch(base + "/api/webhook/deliver", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ r: proof.token, callbackUrl: "https://127.0.0.1/hook" }) });
      assert.strictEqual(ssrf.status, 400);
      // Real delivery to a receiver we start (dev escape hatch, test only):
      // receiver verifies signature over raw bytes + dedupes idempotency.
      const seen = [];
      const receiver = http.createServer((req, res) => {
        let raw = ""; req.on("data", (c) => { raw += c; });
        req.on("end", () => {
          seen.push({ raw, sig: req.headers["x-orbit-signature"],
            key: req.headers["x-orbit-idempotency-key"], type: req.headers["x-orbit-event"] });
          res.writeHead(200); res.end("ok");
        });
      });
      await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
      try {
        process.env.ORBIT_WEBHOOK_ALLOW_PRIVATE = "1";
        const cb = `http://127.0.0.1:${receiver.address().port}/hook`;
        const delivered = await fetch(base + "/api/webhook/deliver", { method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ r: proof.token, callbackUrl: cb }) });
        assert.strictEqual(delivered.status, 200);
        const dbody = await delivered.json();
        assert.strictEqual(dbody.delivery.delivered, true);
        assert.strictEqual(seen.length, 1);
        assert.strictEqual(seen[0].type, "receipt.settled");
        assert.strictEqual(seen[0].key, signed.idempotencyKey);
        assert.strictEqual(verifyWebhook(seen[0].raw, seen[0].sig,
          "test-secret-at-least-16-chars").ok, true, "receiver-side verify over raw bytes");
        assert.strictEqual(JSON.parse(seen[0].raw).data.settledStroops, "100000000");
      } finally {
        delete process.env.ORBIT_WEBHOOK_ALLOW_PRIVATE;
        delete process.env.ORBIT_WEBHOOK_SECRET;
        receiver.close();
      }
      const spec = await (await fetch(base + "/api/openapi.json")).json();
      assert.ok(spec.paths["/api/webhook-event"] && spec.paths["/api/webhook/deliver"]);
      assert.strictEqual(Object.keys(spec.paths).length, 21);
      const home = await (await fetch(base + "/")).text();
      assert.ok(home.includes("webhook-panel") && home.includes("f-webhook-url"),
        "webhook tester panel served with labelled input");
    });

    await checkAsync("iter10 assistant: EN/ID parse, custom, errors, confirm-only", async () => {
      const now = Date.UTC(2026, 11, 25);
      const en = core.parseBillRequest("Team dinner 10 XLM split Ana, Ben, Citra, Dimas due tomorrow", { nowMs: now });
      assert.strictEqual(en.ok, true); assert.strictEqual(en.title, "Team dinner");
      assert.strictEqual(en.total, "10"); assert.strictEqual(en.participants.length, 4);
      assert.ok(en.participants.every((x) => x.share === "2.5"));
      assert.strictEqual(en.expiresAt, "2026-12-26T00:00:00.000Z");
      assert.strictEqual(en.confirmBeforeCreate, true); assert.strictEqual(en.createsNothing, true);
      assert.strictEqual(en.needsDestination, true);
      const id = core.parseBillRequest("Makan malam 10 XLM bagi Ana Ben Citra Dimas besok", { nowMs: now });
      assert.strictEqual(id.ok, true); assert.strictEqual(id.title, "Makan malam");
      assert.deepStrictEqual(id.participants.map((x) => x.name), ["Ana", "Ben", "Citra", "Dimas"]);
      const custom = core.parseBillRequest("Rent 100 USDC Ana 60, Ben 40");
      assert.strictEqual(custom.ok, true); assert.strictEqual(custom.mode, "custom");
      assert.strictEqual(custom.asset, "USDC");
      assert.deepStrictEqual(custom.participants.map((x) => x.share), ["60", "40"]);
      const badSum = core.parseBillRequest("Rent 100 USDC Ana 60, Ben 30");
      assert.strictEqual(badSum.ok, false);
      assert.ok(badSum.errors[0].includes("sum to 90"));
      assert.strictEqual(core.parseBillRequest("hello there").ok, false);
      assert.strictEqual(core.parseBillRequest("").ok, false);
      const dup = core.parseBillRequest("Dinner 9 XLM split Ana, Ana, Ben");
      assert.strictEqual(dup.participants.length, 2);
      assert.ok(dup.warnings.some((w) => w.includes("duplicate")));
      const remainder = core.parseBillRequest("Snack 1 XLM split Ana, Ben, Citra");
      assert.strictEqual(remainder.participants.reduce((a, x) => a + BigInt(x.shareStroops), 0n), 10000000n,
        "assistant shares sum exactly to total incl. remainder stroop");
      const main = core.parseBillRequest("Invoice 5 XLM mainnet split Ana, Ben");
      assert.strictEqual(main.network, "mainnet");
      assert.ok(main.warnings.some((w) => w.includes("read-only")));
      // API mirrors core; invalid sentence is 422, missing text 400.
      const api = await fetch(base + "/api/parse-bill", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Team dinner 10 XLM split Ana, Ben" }) });
      assert.strictEqual(api.status, 200);
      assert.strictEqual((await api.json()).participants.length, 2);
      const apiBad = await fetch(base + "/api/parse-bill", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
      assert.strictEqual(apiBad.status, 422);
      const apiEmpty = await fetch(base + "/api/parse-bill", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      assert.strictEqual(apiEmpty.status, 400);
    });
    await checkAsync("iter10 CSV accounting + settled card state + diagnostics + CSV API", async () => {
      const status = await (await fetch(base + "/api/status?r=" + encodeURIComponent(proof.token))).json();
      const csv = core.receiptCsv(status.receipt, status);
      const lines = csv.trim().split("\r\n");
      assert.ok(lines[0].startsWith("bill_title,network,asset,issuer"));
      assert.strictEqual(lines.length, 1 + 5, "header + one row per counted payment (Ben paid twice)");
      assert.ok(csv.includes(proof.txHash) && csv.includes("6433342"));
      assert.ok(csv.includes("overpaid") && csv.includes("partial"));
      assert.strictEqual(core.csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"',
        "formula injection guarded + RFC4180 quoted");
      assert.strictEqual(core.csvCell('a,"b"'), '"a,""b"""');
      // Settled shares never invite another payment; partial/unpaid do.
      assert.strictEqual(core.shareCardState({ status: "paid", remainingStroops: "0" }, {}).showPay, false);
      assert.strictEqual(core.shareCardState({ status: "overpaid", remainingStroops: "0" }, {}).showPay, false);
      assert.strictEqual(core.shareCardState({ status: "partial", remainingStroops: "5000000" }, {}).showPay, true);
      assert.strictEqual(core.shareCardState({ status: "unpaid", remainingStroops: "25000000" }, { voidedAt: "2026-12-25T00:00:00Z" }).showPay, false);
      const csvApi = await fetch(base + "/api/receipt.csv?r=" + encodeURIComponent(proof.token));
      assert.strictEqual(csvApi.status, 200);
      assert.ok((csvApi.headers.get("content-type") || "").includes("text/csv"));
      assert.ok((await csvApi.text()).includes("participant_index"));
      const diag = await (await fetch(base + "/api/diagnostics")).json();
      assert.strictEqual(diag.checks.length, 3);
      assert.ok(diag.checks.every((c) => typeof c.latencyMs === "number"));
      assert.ok(diag.checks.find((c) => c.name === "horizon-testnet").ok, "testnet Horizon reachable");
      assert.ok(!JSON.stringify(diag).includes("SECRET"), "diagnostics leak no env/secret");
      const home = await (await fetch(base + "/")).text();
      for (const marker of ["assistant", "f-assistant", "judge", "diagnostics-btn", "Judges — verify"])
        assert.ok(home.includes(marker), "UI marker " + marker);
    });
    check("iter10 CLI + MCP parse tool (offline, no secret, exit codes)", () => {
      const { execFileSync } = require("child_process");
      const run = (args) => execFileSync(process.execPath, ["cli/orbit.js", ...args],
        { cwd: __dirname, encoding: "utf8" });
      const parsed = JSON.parse(run(["parse", "Team dinner 10 XLM split Ana, Ben"]));
      assert.strictEqual(parsed.ok, true); assert.strictEqual(parsed.participants[0].share, "5");
      const created = JSON.parse(run(["create", "Team dinner 10 XLM split Ana, Ben", "--to", dest]));
      assert.strictEqual(created.ok, true); assert.ok(created.token.length > 50);
      const inspected = JSON.parse(run(["inspect", created.token]));
      assert.strictEqual(inspected.integrity, "verified");
      assert.strictEqual(inspected.receipt.title, "Team dinner");
      let code = 0;
      try { run(["parse", "nonsense"]); } catch (e) { code = e.status; }
      assert.strictEqual(code, 2, "invalid sentence exits 2");
      const help = run(["help"]);
      assert.ok(help.includes("never signs") && help.includes("status"));
      const mcp = require("./mcp/server");
      assert.strictEqual(mcp.TOOLS.length, 6);
      const tool = mcp.TOOLS.find((t) => t.name === "orbit_parse_bill");
      assert.ok(tool, "MCP parse tool registered");
      assert.strictEqual(tool.run({ text: "Makan 6 XLM bagi Ana, Ben, Citra" }).participants.length, 3);
    });

    check("iter11 percent splits + assistant percent EN/ID (largest remainder exact)", () => {
      assert.deepStrictEqual(core.splitPercent("100000001", ["60", "40"]), ["60000001", "40000000"]);
      const thirds = core.splitPercent("100000000", ["33.33", "33.33", "33.34"]);
      assert.strictEqual(thirds.reduce((a, b) => a + BigInt(b), 0n), 100000000n);
      assert.strictEqual(core.splitPercent("100", ["60", "30"]), null, "sum != 100 rejected");
      assert.strictEqual(core.splitPercent("100", ["0", "100"]), null, "zero percent rejected");
      assert.strictEqual(core.splitPercent("2", ["33.33", "33.33", "33.34"]), null, "zero-stroop share rejected");
      const en = core.parseBillRequest("Rent 100 XLM Ana 60%, Ben 40%");
      assert.strictEqual(en.ok, true); assert.strictEqual(en.mode, "percent");
      assert.strictEqual(en.participants[0].share, "60"); assert.strictEqual(en.participants[0].percent, 60);
      const id = core.parseBillRequest("Sewa 10 XLM bagi Ana 33,33%, Ben 33,33%, Citra 33,34%");
      assert.strictEqual(id.ok, true); assert.strictEqual(id.participants.length, 3);
      assert.strictEqual(id.participants.reduce((a, p) => a + BigInt(p.shareStroops), 0n), 10000000n * 10n);
      assert.strictEqual(core.parseBillRequest("Rent 100 XLM Ana 60%, Ben 30%").ok, false);
    });
    check("iter11 recurring series + payout plan + badge/embed (pure, unsigned)", () => {
      const proofReceipt = core.decodeToken(proof.token).receipt;
      const series = core.recurringSeries(proofReceipt, { count: 3, intervalDays: 30 });
      assert.strictEqual(series.length, 3);
      assert.ok(series[1].receipt.title.endsWith("#2"));
      assert.notStrictEqual(series[0].receipt.nonce, series[1].receipt.nonce);
      assert.strictEqual(Date.parse(series[1].receipt.createdAt) - Date.parse(series[0].receipt.createdAt), 30 * 86400000);
      assert.strictEqual(core.recurringSeries(proofReceipt, { count: 25 }), null);
      assert.strictEqual(core.recurringSeries({ ...proofReceipt, voidedAt: new Date().toISOString() }), null);
      const plan = core.payoutPlan(proofReceipt, { totalPaidStroops: "105000000" },
        [{ name: "A", address: dest, percent: 60 }, { name: "B", address: dest, percent: 40 }]);
      assert.strictEqual(plan.distributable, "10", "excess never paid out as revenue");
      assert.strictEqual(plan.excess, "0.5"); assert.strictEqual(plan.unsigned, true);
      assert.strictEqual(plan.operations[0].amount, "6");
      assert.strictEqual(core.payoutPlan(proofReceipt, { totalPaidStroops: "1" },
        [{ address: "not-an-address", percent: 100 }]), null);
      const svg = core.badgeSvg({ ...proofReceipt, title: "<script>x</script>" }, { totalPaidStroops: "100000000" });
      assert.ok(svg.includes("settled 10 XLM") && !svg.includes("<script>"), "badge settled + escaped");
      assert.ok(core.badgeSvg(proofReceipt, { totalPaidStroops: "25000000" }).includes("25%"));
      const emb = core.embedSnippet("https://example.com/app", "tok123");
      assert.ok(emb.markdown.includes("api/badge.svg?r=tok123") && emb.html.includes("<img"));
    });
    await checkAsync("iter11 LIVE badge + series + payout XDR + percent create API", async () => {
      const badge = await fetch(base + "/api/badge.svg?r=" + encodeURIComponent(proof.token));
      assert.strictEqual(badge.status, 200);
      assert.ok((badge.headers.get("content-type") || "").includes("image/svg+xml"));
      assert.ok((await badge.text()).includes("settled 10 XLM"), "live badge from Horizon proof");
      const series = await (await fetch(base + "/api/series?r=" + encodeURIComponent(proof.token) + "&count=3&intervalDays=30")).json();
      assert.strictEqual(series.periods.length, 3);
      assert.notStrictEqual(series.periods[0].token, series.periods[1].token);
      const badSeries = await fetch(base + "/api/series?r=" + encodeURIComponent(proof.token) + "&count=99");
      assert.strictEqual(badSeries.status, 400);
      const pay = await (await fetch(base + "/api/payout-plan?r=" + encodeURIComponent(proof.token) +
        "&to=" + dest + ":60," + dest + ":40")).json();
      assert.strictEqual(pay.plan.distributable, "10");
      assert.strictEqual(pay.plan.operations.length, 2);
      assert.ok(pay.xdr && pay.sep7Tx.startsWith("web+stellar:tx?xdr="), "unsigned XDR + SEP-7 tx link");
      const Sdk = require("@stellar/stellar-sdk");
      const tx = Sdk.TransactionBuilder.fromXDR(pay.xdr, Sdk.Networks.TESTNET);
      assert.strictEqual(tx.operations.length, 2);
      assert.strictEqual(tx.operations[0].amount, "6.0000000");
      assert.strictEqual(tx.signatures.length, 0, "payout XDR is unsigned");
      const pct = await fetch(base + "/api/receipts", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Rent", totalXlm: "10", destination: dest,
          participants: [{ name: "Ana", percent: 60 }, { name: "Ben", percent: 40 }] }) });
      assert.strictEqual(pct.status, 201);
      const pctBody = await pct.json();
      assert.strictEqual(pctBody.participants[0].shareXlm, "6");
      assert.ok(pctBody.embed.markdown.includes("badge.svg"));
      const { execFileSync } = require("child_process");
      const run = (args) => execFileSync(process.execPath, ["cli/orbit.js", ...args],
        { cwd: __dirname, encoding: "utf8" });
      assert.strictEqual(JSON.parse(run(["series", proof.token, "--count", "2"])).periods.length, 2);
      assert.ok(JSON.parse(run(["badge", proof.token])).embed.markdown.includes("badge.svg"));
      const mcp = require("./mcp/server");
      const tool = mcp.TOOLS.find((t) => t.name === "orbit_series_payout_badge");
      const out = tool.run({ token: proof.token, recipients: [{ address: dest, percent: 100 }] });
      assert.strictEqual(out.series.length, 3); assert.strictEqual(out.payout.distributable, "10");
      const home = await (await fetch(base + "/")).text();
      for (const marker of ["percent", "Share (%)", "live-badge", "share-card", "payout-btn"])
        assert.ok(home.includes(marker) || require("fs").readFileSync("app.js", "utf8").includes(marker),
          "iter11 UI marker " + marker);
    });
    await checkAsync("legacy v1 endpoints still work", async () => {
      const created = await fetch(base + "/requests", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Legacy", amount: "2.5", destination: dest }) });
      assert.strictEqual(created.status, 201);
      const body = await created.json();
      assert.ok(body.memoHash && body.token && body.shareUrl.includes("?r="));
      const fetched = await fetch(`${base}/requests/${body.id}`);
      assert.strictEqual(fetched.status, 200);
      const verify = await fetch(`${base}/verify/${proof.txHash}`);
      assert.strictEqual(verify.status, 200);
      assert.strictEqual((await verify.json()).successful, true);
    });
  } finally { srv.close(); }
  console.log(`ALL TESTS PASS (${count}/${count} groups, ${assertCount} assertions executed)`);
})().catch((e) => { console.error("TEST FAILED:", e); process.exit(1); });
