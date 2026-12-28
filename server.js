// Orbit Receipt — stateless split-bill receipts settled & verified on Stellar.
// The receipt lives in its share link; participant memo hashes bind the whole
// bill. This server only serves the static app and proxies Horizon reads —
// it stores nothing and holds no custody. Testnet by default.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dns = require("dns").promises;
const net = require("net");
const StellarSdk = require("@stellar/stellar-sdk");
const core = require("./core");

const HORIZON = process.env.HORIZON_URL || "https://horizon-testnet.stellar.org";
const NETWORK_NAME = process.env.STELLAR_NETWORK === "public" ? "public" : "testnet";
const NETWORK = NETWORK_NAME === "public" ? StellarSdk.Networks.PUBLIC : StellarSdk.Networks.TESTNET;

const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/core.js": ["core.js", "text/javascript; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/proof.json": ["proof.json", "application/json"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
  "/icon-192.png": ["icon-192.png", "image/png"],
  "/icon-512.png": ["icon-512.png", "image/png"],
  "/robots.txt": ["robots.txt", "text/plain; charset=utf-8"],
  "/docs/og.png": ["docs/og.png", "image/png"],
  "/docs/ui-desktop.png": ["docs/ui-desktop.png", "image/png"],
  "/docs/ui-mobile.png": ["docs/ui-mobile.png", "image/png"],
  "/docs/ui-receipt.png": ["docs/ui-receipt.png", "image/png"],
  "/docs/escrow-proof.json": ["docs/escrow-proof.json", "application/json"],
  "/docs/ui-escrow-demo.mp4": ["docs/ui-escrow-demo.mp4", "video/mp4"],
  "/docs/ui-demo.mp4": ["docs/ui-demo.mp4", "video/mp4"],
  "/docs/ui-escrow-demo.vtt": ["docs/ui-escrow-demo.vtt", "text/vtt; charset=utf-8"],
  "/docs/ui-demo.vtt": ["docs/ui-demo.vtt", "text/vtt; charset=utf-8"],
  "/docs/FAQ.md": ["docs/FAQ.md", "text/markdown; charset=utf-8"],
  "/docs/TRANSCRIPT.md": ["docs/TRANSCRIPT.md", "text/markdown; charset=utf-8"],
  "/docs/ui-escrow-paid.png": ["docs/ui-escrow-paid.png", "image/png"],
  "/docs/ui-escrow-bare.png": ["docs/ui-escrow-bare.png", "image/png"],
  "/docs/ui-video-panel.png": ["docs/ui-video-panel.png", "image/png"],
  "/docs/ui-webhook.png": ["docs/ui-webhook.png", "image/png"],
  "/docs/ui-webhook-mobile.png": ["docs/ui-webhook-mobile.png", "image/png"],
  "/docs/ui-assistant.png": ["docs/ui-assistant.png", "image/png"],
  "/docs/ui-judge.png": ["docs/ui-judge.png", "image/png"],
  "/docs/INTEGRATION.md": ["docs/INTEGRATION.md", "text/markdown; charset=utf-8"],
  "/docs/escrow-proof-v4.json": ["docs/escrow-proof-v4.json", "application/json"],
  "/docs/MARKET.md": ["docs/MARKET.md", "text/markdown; charset=utf-8"],
  "/docs/SOROBAN-ROADMAP.md": ["docs/SOROBAN-ROADMAP.md", "text/markdown; charset=utf-8"],
  "/docs/proof-replay.mp4": ["docs/proof-replay.mp4", "video/mp4"],
  "/docs/receipt-proof.png": ["docs/receipt-proof.png", "image/png"],
  "/docs/share-card.png": ["docs/share-card.png", "image/png"],
  "/docs/status-board.png": ["docs/status-board.png", "image/png"],
  "/docs/ui-badge-payout.png": ["docs/ui-badge-payout.png", "image/png"],
  "/docs/ui-demo-chapters.vtt": ["docs/ui-demo-chapters.vtt", "text/vtt; charset=utf-8"],
  "/docs/ui-iter11-demo.mp4": ["docs/ui-iter11-demo.mp4", "video/mp4"],
  "/docs/ui-iter11-demo.vtt": ["docs/ui-iter11-demo.vtt", "text/vtt; charset=utf-8"],
};
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "X-Frame-Options": "DENY",
  "X-Permitted-Cross-Domain-Policies": "none",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self' https://horizon-testnet.stellar.org https://horizon.stellar.org https://friendbot.stellar.org https://api.coingecko.com https://soroban-testnet.stellar.org",
    "base-uri 'none'", "frame-ancestors 'none'", "object-src 'none'", "worker-src 'self'",
    "form-action 'self'", "manifest-src 'self'", "media-src 'self'",
  ].join("; "),
};

function sha256Hex(text) { return crypto.createHash("sha256").update(text).digest("hex"); }
function memosFor(receipt) {
  return {
    receiptMemo: sha256Hex(core.receiptMemoInput(receipt)),
    participantMemos: receipt.participants.map((_, i) => sha256Hex(core.participantMemoInput(receipt, i))),
  };
}
function safeBig(v) { try { const b = BigInt(v); return b > 0n ? b : null; } catch { return null; } }
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

function buildReceipt(input) {
  if (input.asset && !core.ASSETS[input.asset]) throw httpError(400, "asset must be XLM or testnet USDC");
  const participantsIn = Array.isArray(input.participants) ? input.participants : [];
  let total = input.totalStroops != null ? safeBig(input.totalStroops) : core.xlmToStroops(input.totalXlm ?? input.amount);
  const custom = participantsIn.some((p) => p && (p.shareXlm != null || p.shareStroops != null));
  const percent = participantsIn.some((p) => p && p.percent != null);
  let shares;
  if (percent) {
    if (total == null) throw httpError(400, "percent shares need a positive total");
    shares = (core.splitPercent(total, participantsIn.map((p) => p && p.percent)) || []).map(BigInt);
    if (!shares.length) throw httpError(400, "percent shares must each be >0 and sum to exactly 100");
  } else if (custom) {
    shares = participantsIn.map((p) => p.shareStroops != null ? safeBig(p.shareStroops) : core.xlmToStroops(p.shareXlm));
    if (shares.some((s) => s == null || s <= 0n)) throw httpError(400, "every custom share must be a positive XLM amount (max 7 decimals)");
    const sum = shares.reduce((a, b) => a + b, 0n);
    if (total == null) total = sum;
    if (sum !== total) throw httpError(400, `custom shares sum to ${core.stroopsToXlm(sum)} XLM but total is ${core.stroopsToXlm(total)} XLM`);
  } else {
    if (total == null) throw httpError(400, "total XLM amount must be positive (max 7 decimals)");
    shares = (core.splitEqual(total, participantsIn.length) || []).map(BigInt);
    if (!shares.length) throw httpError(400, "participants must be 1-64 people");
  }
  const receipt = core.normalizeReceipt({
    v: 2, title: input.title, totalStroops: total.toString(),
    destination: input.destination, asset: input.asset || "XLM",
    participants: participantsIn.map((p, i) => ({
      name: p && p.name, address: (p && p.address) || undefined, shareStroops: shares[i].toString(),
    })),
    nonce: /^[a-f0-9]{8,64}$/.test(input.nonce || "") ? input.nonce : crypto.randomBytes(8).toString("hex"),
    createdAt: input.createdAt || new Date().toISOString(),
    expiresAt: input.expiresAt || null,
    network: input.network === "mainnet" ? "mainnet" : "testnet",
    organizer: input.organizer || undefined,
  });
  const errors = core.validateReceipt(receipt);
  if (!StellarSdk.StrKey.isValidEd25519PublicKey(receipt.destination || ""))
    errors.push("destination is not a valid Stellar account");
  if (receipt.organizer && !StellarSdk.StrKey.isValidEd25519PublicKey(receipt.organizer))
    errors.push("organizer is not a valid Stellar account");
  receipt.participants.forEach((p, i) => {
    if (p.address && !StellarSdk.StrKey.isValidEd25519PublicKey(p.address))
      errors.push(`participant ${i + 1} address is not a valid Stellar account`);
  });
  if (errors.length) throw httpError(400, errors.join("; "));
  return receipt;
}

function verifyVoid(receipt) {
  return core.voidAuth(receipt, (signer, message, sigB64) => {
    try {
      return StellarSdk.Keypair.fromPublicKey(signer)
        .verifyMessage(message, Buffer.from(sigB64, "base64"));
    } catch { return false; }
  });
}
function receiptView(receipt, origin) {
  const { receiptMemo, participantMemos } = memosFor(receipt);
  const token = core.encodeToken(receipt, receiptMemo);
  return {
    receipt, token, receiptMemo, network: core.networkOf(receipt),
    readOnly: core.networkInfo(receipt).readOnly, expiry: core.expiryState(receipt),
    organizer: receipt.organizer || null, voidAuth: verifyVoid(receipt),
    shareUrl: `${origin || ""}/?r=${token}`,
    badgeUrl: `${origin || ""}/api/badge.svg?r=${token}`,
    embed: core.embedSnippet(origin || "", token),
    totalXlm: core.stroopsToXlm(receipt.totalStroops),
    participants: receipt.participants.map((p, i) => ({
      index: i, name: p.name, address: p.address || null,
      shareStroops: p.shareStroops, shareXlm: core.stroopsToXlm(p.shareStroops),
      memoHash: participantMemos[i],
      sep7: core.sep7Uri(receipt, i, participantMemos[i]),
      payUrl: `${origin || ""}/?r=${token}&p=${i}`,
    })),
  };
}
function decodeAndCheck(token) {
  let decoded;
  try { decoded = core.decodeToken(token); }
  catch (e) { throw httpError(400, e.message); }
  const { receiptMemo, participantMemos } = memosFor(decoded.receipt);
  if (decoded.memo !== receiptMemo)
    throw httpError(400, "receipt link integrity check failed — the link was modified");
  const auth = verifyVoid(decoded.receipt);
  if (auth.state === "invalid-signature")
    throw httpError(400, "void signature does not verify for the organizer account — refusing this void link");
  return { receipt: decoded.receipt, receiptMemo, participantMemos, voidAuth: auth };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function horizonJson(urlPath, base) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const res = await fetch((base || HORIZON) + urlPath, { signal: ctrl.signal, headers: { Accept: "application/json" } });
      clearTimeout(timer);
      if (res.status === 404) throw httpError(404, "not found on Horizon");
      if (res.status === 429 || res.status >= 500) {
        lastErr = httpError(502, `Horizon returned ${res.status}`);
        if (attempt === 0) { await sleep(600); continue; }
        throw lastErr;
      }
      if (!res.ok) throw httpError(502, `Horizon returned ${res.status}`);
      return await res.json();
    } catch (e) {
      clearTimeout(timer);
      if (e.status) throw e;
      lastErr = httpError(502, "Horizon unreachable: " + (e.name === "AbortError" ? "timeout" : e.message));
      if (attempt === 0) { await sleep(600); continue; }
      throw lastErr;
    }
  }
  throw lastErr;
}
function memoHexOf(tx) {
  return tx.memo_type === "hash" && tx.memo ? Buffer.from(tx.memo, "base64").toString("hex") : null;
}
async function paymentsInTx(tx, base) {
  const ops = await horizonJson(`/transactions/${tx.hash}/operations?limit=200`, base);
  return (ops._embedded?.records || []).flatMap((o) => {
    if (o.type === "payment")
      return [{ txHash: tx.hash, opId: o.id, type: o.type, from: o.from, to: o.to,
        amountStroops: String(core.xlmToStroops(o.amount) || 0n),
        asset: o.asset_type === "native" ? "native" : o.asset_code + ":" + o.asset_issuer,
        memoHex: memoHexOf(tx), successful: tx.successful, createdAt: tx.created_at, ledger: tx.ledger }];
    if (o.type === "create_account")
      return [{ txHash: tx.hash, opId: o.id, type: o.type, from: o.funder, to: o.account,
        amountStroops: String(core.xlmToStroops(o.starting_balance) || 0n), asset: "native",
        memoHex: memoHexOf(tx), successful: tx.successful, createdAt: tx.created_at, ledger: tx.ledger }];
    return [];
  });
}
async function scanStatus(receipt, participantMemos, scanLimit, cursor) {
  const base = core.networkInfo(receipt).horizon;
  const limit = Math.min(Math.max(scanLimit || core.SCAN_MAX, 1), core.SCAN_MAX);
  const wanted = new Set(participantMemos);
  const payments = [];
  let scanned = 0, pages = 0, complete = false, stopReason = null, nextCursor = null;
  try {
    let nextPath = `/accounts/${receipt.destination}/payments?order=desc&limit=${Math.min(limit, 200)}&include_failed=true&join=transactions`
      + (core.isScanCursor(cursor) ? `&cursor=${cursor}` : "");
    while (nextPath && scanned < limit) {
      const page = await horizonJson(nextPath, base);
      const records = page._embedded?.records || [];
      pages++;
      scanned += records.length;
      for (const op of records) {
        const pay = core.paymentFromHorizon(op);
        if (pay && wanted.has(pay.memoHex)) payments.push(pay);
      }
      const decision = core.scanShouldStop(receipt, records, scanned, limit);
      if (decision.stop) { complete = decision.complete; stopReason = decision.reason; break; }
      const next = page._links?.next?.href;
      nextCursor = core.scanCursorFromNext(next);
      nextPath = next ? next.replace(base, "") : null;
      if (nextPath && !nextPath.startsWith("/")) nextPath = null;
      if (!nextPath) { complete = true; stopReason = "no next page"; }
    }
  } catch (e) {
    if (e.status === 404) {
      const empty = core.matchPayments(receipt, participantMemos, []);
      return { ...empty, destinationFunded: false, scannedTransactions: 0,
        scannedPayments: 0, scanPages: 0, scanComplete: true, scanLimit: limit,
        note: "destination account does not exist on this network yet — first payment must create it (min 1 XLM)" };
    }
    throw e;
  }
  const result = core.matchPayments(receipt, participantMemos, payments);
  return { ...result, destinationFunded: true,
    scannedTransactions: scanned, scannedPayments: scanned,
    scanPages: pages, scanComplete: complete, scanLimit: limit,
    matchingPayments: payments.length,
    scanNextCursor: complete ? null : nextCursor,
    note: complete ? null
      : `scan stopped at ${limit} destination payments (${stopReason}); continue statelessly with &cursor=${nextCursor} for older pages` };
}
function refundView(receipt, status) {
  const plan = core.refundPlan(receipt, status);
  plan.entries = plan.entries.map((e) => ({ ...e,
    memoHash: sha256Hex(e.memoInput),
    sep7: core.sep7Payment({ destination: e.to, amountStroops: e.amountStroops,
      asset: e.asset, issuer: e.issuer, memoHex: sha256Hex(e.memoInput),
      msg: `Refund ${receipt.title}` }) }));
  plan.totalRefundXlm = core.stroopsToXlm(plan.totalRefundStroops);
  return plan;
}
// ---- Soroban escrow JSON API (read-only simulation, testnet) ----
function defaultEscrowContract() {
  try {
    const proof = JSON.parse(fs.readFileSync(path.join(__dirname, "docs/escrow-proof.json"), "utf8"));
    return core.isContractId(proof.contractId || "") ? proof.contractId : null;
  } catch { return null; }
}
async function escrowSimulate(contractId, source, fn, args) {
  const acct = await horizonJson(`/accounts/${source}`, core.NETWORKS.testnet.horizon)
    .catch((e) => { throw httpError(400, "source account not found on testnet Horizon — pass ?source=<funded G...> or ?r=<receipt token>"); });
  const account = new StellarSdk.Account(source, acct.sequence);
  const contract = new StellarSdk.Contract(contractId);
  const tx = new StellarSdk.TransactionBuilder(account,
      { fee: "1000000", networkPassphrase: StellarSdk.Networks.TESTNET })
    .addOperation(contract.call(fn, ...args)).setTimeout(60).build();
  const rpc = new StellarSdk.rpc.Server(core.ESCROW_RPC);
  let sim;
  try {
    sim = await Promise.race([rpc.simulateTransaction(tx),
      sleep(15000).then(() => { throw httpError(502, "Soroban RPC simulation timed out"); })]);
  } catch (e) { throw e.status ? e : httpError(502, "Soroban RPC unreachable: " + e.message); }
  if (StellarSdk.rpc.Api.isSimulationError(sim))
    throw httpError(404, `escrow ${fn} simulation failed — bill may not exist on this registry (${String(sim.error || "").slice(0, 160)})`);
  return StellarSdk.scValToNative(sim.result.retval);
}
async function escrowStatus(contractId, billId, source, receipt, withContributions) {
  const v = await escrowSimulate(contractId, source, "status",
    [StellarSdk.nativeToScVal(BigInt(billId), { type: "u64" })]);
  const view = core.escrowStatusView(receipt, billId, contractId, {
    paid: v[0].map(String), totalPaid: String(v[1]), totalDue: String(v[2]),
    settled: v[3], voided: v[4], released: v[5] });
  if (view.participants)
    view.participants.forEach((p) => {
      try { p.wAddress = StellarSdk.encodeMuxedContractAddress(contractId, p.muxId); } catch { p.wAddress = null; }
    });
  view.explorer = `https://stellar.expert/explorer/testnet/contract/${contractId}`;
  if (withContributions && view.participants) {
    // Parallel simulate per share (was sequential: 64 shares = 64 RTTs).
    await Promise.all(view.participants.map(async (p) => {
      const contribs = await escrowSimulate(contractId, source, "contributions",
        [StellarSdk.nativeToScVal(BigInt(billId), { type: "u64" }),
         StellarSdk.nativeToScVal(p.index, { type: "u32" })]);
      p.contributions = contribs.map((c) => ({ payer: c.payer,
        amountStroops: String(c.amount), amount: core.stroopsToXlm(c.amount) }));
      p.excessRefunds = core.excessRefunds(
        p.contributions.map((c) => ({ payer: c.payer, amountStroops: c.amountStroops })),
        p.shareStroops).map((r) => ({ ...r, amount: core.stroopsToXlm(r.amountStroops),
          attribution: "last-in" }));
    }));
  }
  return view;
}

// ---- bare SAC transfer detection (CAP-0084 to_muxed_id events) ----
// A bare SAC transfer to a share W... address and a trustless pay_muxed
// emit the same SAC transfer event {amount, to_muxed_id}; they differ in
// that pay_muxed ALSO emits the registry's paid event in the same tx.
// The scan therefore reads both event streams and marks any transfer
// whose tx already credited a share as credited — only the rest are
// bare-transfer candidates for dual-attested claim_bare recovery.
function sacIdFor(receipt) {
  const info = core.assetInfo(receipt || { asset: "XLM", network: "testnet" });
  const asset = info.code === "XLM" ? StellarSdk.Asset.native()
    : new StellarSdk.Asset(info.code, core.USDC_ISSUERS.testnet);
  return asset.contractId(StellarSdk.Networks.TESTNET);
}
async function rpcEvents(filters, startLedger, endLedger, maxPages) {
  const rpc = new StellarSdk.rpc.Server(core.ESCROW_RPC);
  const events = [];
  let cursor = null, pages = 0, retention = null;
  while (pages < (maxPages || 10)) {
    const req = cursor
      ? { filters, cursor, limit: 1000 }
      : { filters, startLedger, endLedger, limit: 1000 };
    let res;
    try {
      res = await Promise.race([rpc.getEvents(req),
        sleep(20000).then(() => { throw httpError(502, "Soroban RPC getEvents timed out"); })]);
    } catch (e) { throw e.status ? e : httpError(502, "Soroban RPC getEvents failed: " + e.message); }
    pages++;
    retention = { oldestLedger: res.oldestLedger, latestLedger: res.latestLedger };
    events.push(...(res.events || []));
    cursor = res.cursor;
    const last = res.events && res.events[res.events.length - 1];
    if (!last || (endLedger && last.ledger >= endLedger) || res.events.length < 1000) break;
  }
  return { events, pages, cursor, retention };
}
function nativeTopic(ev, i) {
  try { const v = StellarSdk.scValToNative(ev.topic[i]); return v == null ? null : String(v); }
  catch { return null; }
}
async function bareTransfers(contractId, receipt, bill, index, fromLedger, windowLedgers) {
  const rpc = new StellarSdk.rpc.Server(core.ESCROW_RPC);
  let latest;
  try { latest = (await rpc.getLatestLedger()).sequence; }
  catch (e) { throw httpError(502, "Soroban RPC unreachable: " + e.message); }
  const windowSize = Math.min(Math.max(windowLedgers || 20000, 100), 120000);
  // Retention clamp: never ask RPC for pruned ledgers (opaque error) and
  // never silently scan less than requested — report prunedLedgers.
  let oldestRetained = null;
  try { const h = await rpc.getHealth(); oldestRetained = h.oldestLedger || null; } catch {}
  const retentionPlan = core.eventRetentionPlan(fromLedger, oldestRetained, latest, windowSize);
  const startLedger = retentionPlan.startLedger;
  const sac = sacIdFor(receipt);
  const sym = StellarSdk.xdr.ScVal.scvSymbol("transfer").toXDR("base64");
  const toTopic = StellarSdk.nativeToScVal(contractId, { type: "address" }).toXDR("base64");
  const [sacScan, regScan] = await Promise.all([
    rpcEvents([{ type: "contract", contractIds: [sac], topics: [[sym, "*", toTopic, "*"]] }],
      startLedger, latest, 10),
    rpcEvents([{ type: "contract", contractIds: [contractId] }], startLedger, latest, 10),
  ]);
  const creditedTx = new Set();
  for (const ev of regScan.events) {
    const kind = nativeTopic(ev, 0);
    if (kind === "paid" || kind === "bareclaim" || kind === "barecover") creditedTx.add(ev.txHash);
  }
  const wantMux = bill != null && index != null ? core.escrowMuxId(bill, index) : null;
  const candidates = [];
  let transfersToRegistry = 0, alreadyCredited = 0;
  for (const ev of sacScan.events) {
    let value;
    try { value = StellarSdk.scValToNative(ev.value); } catch { continue; }
    if (!value || typeof value !== "object" || value.to_muxed_id == null) continue;
    transfersToRegistry++;
    const muxId = String(value.to_muxed_id);
    if (wantMux && muxId !== wantMux) continue;
    const decoded = core.escrowMuxDecode(muxId);
    const evidenceInput = core.bareEvidenceInput(ev.txHash, ev.id);
    const event = { txHash: ev.txHash, eventId: ev.id, ledger: ev.ledger,
      evidenceInput, evidence: evidenceInput ? sha256Hex(evidenceInput) : null,
      from: nativeTopic(ev, 1), to: contractId,
      amountStroops: String(value.amount), amount: core.stroopsToXlm(value.amount),
      muxId, billId: decoded ? decoded.billId : null,
      index: decoded ? decoded.index : null, sac,
      credited: creditedTx.has(ev.txHash),
      explorer: `https://stellar.expert/explorer/testnet/tx/${ev.txHash}` };
    if (event.credited) { alreadyCredited++; continue; }
    if (receipt && decoded)
      event.claimPlan = core.bareClaimPlan(receipt, decoded.billId, decoded.index, event, contractId);
    candidates.push(event);
  }
  // A claimed bare transfer's own tx has no registry event (the claim is
  // a later tx), so ask the contract whether each evidence hash is used.
  if (receipt && candidates.length) {
    const source = receipt.organizer || receipt.destination;
    const checked = await Promise.all(candidates.map(async (cand) => {
      let used = null;
      for (let attempt = 0; attempt < 3 && used === null; attempt++) {
        try {
          used = await escrowSimulate(contractId, source, "bare_claim_used",
            [StellarSdk.nativeToScVal(Buffer.from(cand.evidence, "hex"), { type: "bytes" })]);
        } catch { used = null; if (attempt < 2) await sleep(750 * (attempt + 1)); }
      }
      cand.claimedCheckAttempts = used === null ? 3 : undefined;
      cand.claimed = used;
      return used === true ? null : cand;
    }));
    alreadyCredited += checked.filter((c) => !c).length;
    candidates.length = 0;
    candidates.push(...checked.filter(Boolean));
  }
  return { contractId, sac, network: "testnet", rpc: core.ESCROW_RPC,
    scannedFromLedger: startLedger, scannedToLedger: latest,
    retention: sacScan.retention, retentionPlan, pages: sacScan.pages + regScan.pages,
    transfersToRegistry, alreadyCredited, bareCandidates: candidates,
    note: "Bare candidates are SAC transfers to a share W... address whose tx has no registry paid/bareclaim/barecover event — detected, NOT credited. Recovery is dual-attested claim_bare (organizer+payer, never the same account, capped by unaccounted excess, evidence sha256(txHash:eventId) single-use); a released/voided/expired bill uses recover_bare to return funds to the payer. RPC event retention bounds the scan window (see retentionPlan); pass fromLedger to scan an older retained range." };
}
async function escrowReconcile(contractId, receipt, source) {
  const sac = sacIdFor(receipt);
  const v = await escrowSimulate(contractId, source, "reconcile",
    [StellarSdk.nativeToScVal(sac, { type: "address" })]);
  return { contractId, sac, asset: receipt ? receipt.asset : "XLM", network: "testnet",
    ...core.reconcileView(String(v[0]), String(v[1])) };
}

const priceCache = new Map();
async function fetchPrice(asset) {
  const hit = priceCache.get(asset);
  if (hit && Date.now() - hit.at < 60000) return hit.price;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(core.priceUrl(asset), { signal: ctrl.signal,
      headers: { Accept: "application/json" } });
    clearTimeout(timer);
    if (!res.ok) throw new Error("CoinGecko " + res.status);
    const price = core.parsePrice(await res.json(), asset, Date.now());
    if (!price) throw new Error("CoinGecko payload missing prices");
    priceCache.set(asset, { at: Date.now(), price });
    return price;
  } catch (e) {
    if (hit) return { ...hit.price, stale: true };
    return null;
  }
}
const buckets = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const b = buckets.get(ip) || { count: 0, reset: now + 60000 };
  if (now > b.reset) { b.count = 0; b.reset = now + 60000; }
  b.count++; buckets.set(ip, b);
  if (buckets.size > 10000)
    for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
  return b.count > 120;
}
// Host-header poisoning guard: share URLs are built from the Host header,
// so only a plain hostname[:port] is ever reflected into a link.
function originFor(req) {
  const host = String(req.headers.host || "");
  return /^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host) ? `http://${host}` : "http://localhost";
}
// Read-only JSON API is CORS-open (public chain data, no credentials,
// no cookies) so other apps/agents can integrate without a proxy.
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type" };
function json(res, code, obj, extra) {
  res.writeHead(code, { "Content-Type": "application/json", ...SECURITY_HEADERS, ...(extra || {}) });
  res.end(JSON.stringify(obj, null, 2));
}

// ---- signed webhook (stateless): sign/verify + SSRF-guarded delivery ----
// The signing secret lives only in the operator's environment
// (ORBIT_WEBHOOK_SECRET, >=16 chars). Without it events are returned
// unsigned and labelled, and delivery refuses (501) — never a fake signature.
function webhookSecret() {
  const v = process.env.ORBIT_WEBHOOK_SECRET || "";
  return v.length >= 16 ? v : null;
}
function signWebhook(rawBody, secret, timestampSec) {
  const t = timestampSec == null ? Math.floor(Date.now() / 1000) : timestampSec;
  const v1 = crypto.createHmac("sha256", secret)
    .update(core.webhookSigningPayload(t, rawBody)).digest("hex");
  return { header: `t=${t},v1=${v1}`, timestamp: t };
}
function verifyWebhook(rawBody, header, secret, opts) {
  opts = opts || {};
  const parsed = core.parseWebhookSignature(header);
  if (!parsed) return { ok: false, error: "malformed X-Orbit-Signature header" };
  const now = opts.nowSec == null ? Math.floor(Date.now() / 1000) : opts.nowSec;
  const tolerance = opts.toleranceSec == null ? 300 : opts.toleranceSec;
  if (Math.abs(now - parsed.t) > tolerance)
    return { ok: false, error: "signature timestamp outside tolerance (replay guard)" };
  const expected = crypto.createHmac("sha256", secret)
    .update(core.webhookSigningPayload(parsed.t, rawBody)).digest();
  const got = Buffer.from(parsed.v1, "hex");
  const ok = got.length === expected.length && crypto.timingSafeEqual(got, expected);
  return ok ? { ok: true, timestamp: parsed.t } : { ok: false, error: "signature mismatch" };
}
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) ||
      a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") ||
    v.startsWith("feb") || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("::ffff:127.") ||
    v.startsWith("::ffff:10.") || v.startsWith("::ffff:192.168.");
}
async function assertPublicCallback(rawUrl) {
  // Local development escape hatch, off by default and never for production:
  // lets the test suite deliver to a loopback receiver it just started.
  if (process.env.ORBIT_WEBHOOK_ALLOW_PRIVATE === "1") {
    let u; try { u = new URL(String(rawUrl || "")); } catch { throw httpError(400, "callbackUrl must be a valid URL"); }
    if (!/^https?:$/.test(u.protocol)) throw httpError(400, "callbackUrl must be http(s)");
    return u.toString();
  }
  const policy = core.webhookUrlPolicy(rawUrl);
  if (!policy.ok) throw httpError(400, policy.error);
  let addrs;
  try { addrs = await dns.lookup(policy.host, { all: true }); }
  catch { throw httpError(400, "callbackUrl host does not resolve"); }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address)))
    throw httpError(400, "callbackUrl resolves to a private/loopback address (SSRF guard)");
  return policy.url;
}
async function buildWebhook(receipt, participantMemos, receiptMemo, origin, token, previous) {
  const status = await scanStatus(receipt, participantMemos);
  const event = core.webhookEvent(receipt, status, { receiptMemo,
    shareUrl: `${origin}/?r=${token}`, previousSettledStroops: previous });
  event.id = "evt_" + sha256Hex(event.idempotencyInput).slice(0, 32);
  const rawBody = JSON.stringify(event);
  const secret = webhookSecret();
  const sig = secret ? signWebhook(rawBody, secret) : null;
  return { event, rawBody, signed: !!secret,
    signatureHeader: sig ? sig.header : null,
    idempotencyKey: event.id,
    retryPlan: core.webhookRetryPlan(),
    note: secret
      ? "Signed HMAC-SHA256 over \"<t>.<rawBody>\"; verify with your copy of ORBIT_WEBHOOK_SECRET, 300s tolerance, dedupe on the idempotency key."
      : "UNSIGNED: operator has not set ORBIT_WEBHOOK_SECRET (>=16 chars); delivery is disabled until they do. Event data itself is recomputed from Horizon and independently verifiable via the share link." };
}
async function deliverWebhook(rawUrl, built) {
  const url = await assertPublicCallback(rawUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, { method: "POST", redirect: "manual",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json",
        "User-Agent": "orbit-receipt-webhook/2.8",
        "X-Orbit-Event": built.event.type,
        "X-Orbit-Idempotency-Key": built.idempotencyKey,
        "X-Orbit-Signature": built.signatureHeader },
      body: built.rawBody });
    // Never echo the receiver's body back (could contain anything).
    try { await res.body?.cancel(); } catch {}
    return { delivered: res.status >= 200 && res.status < 300,
      receiverStatus: res.status, attempt: 1,
      retryPlan: built.retryPlan,
      note: res.status >= 200 && res.status < 300
        ? "Receiver accepted (2xx). Same state re-triggered later carries the same idempotency key."
        : "Receiver did not accept; re-trigger from your cron per retryPlan — this server stored nothing to retry for you." };
  } catch (e) {
    return { delivered: false, receiverStatus: null, attempt: 1,
      error: e.name === "AbortError" ? "receiver timed out after 5s" : "receiver unreachable",
      retryPlan: built.retryPlan };
  } finally { clearTimeout(timer); }
}

// Upstream diagnostics: fixed URLs only (no user input = no SSRF surface),
// short timeouts, latency measured, failures reported per-check instead of
// failing the whole panel. Never includes secrets or env values.
async function diagnostics() {
  const checks = [
    { name: "horizon-testnet", url: "https://horizon-testnet.stellar.org/" },
    { name: "horizon-mainnet-readonly", url: "https://horizon.stellar.org/" },
  ];
  const out = [];
  for (const c of checks) {
    const t0 = Date.now();
    try {
      const r = await fetch(c.url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(6000) });
      const data = r.ok ? await r.json().catch(() => null) : null;
      out.push({ name: c.name, ok: r.ok, status: r.status, latencyMs: Date.now() - t0,
        ledger: data && (data.history_latest_ledger || data.core_latest_ledger) || null });
    } catch (e) { out.push({ name: c.name, ok: false, error: e.message, latencyMs: Date.now() - t0 }); }
  }
  const t0 = Date.now();
  try {
    const r = await fetch(core.ESCROW_RPC, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }), signal: AbortSignal.timeout(6000) });
    const data = r.ok ? await r.json().catch(() => null) : null;
    out.push({ name: "soroban-testnet-rpc", ok: !!(r.ok && data && data.result), status: r.status,
      latencyMs: Date.now() - t0, latestLedger: data && data.result ? data.result.latestLedger : null,
      oldestLedger: data && data.result ? data.result.oldestLedger : null });
  } catch (e) { out.push({ name: "soroban-testnet-rpc", ok: false, error: e.message, latencyMs: Date.now() - t0 }); }
  return { ok: out.every((x) => x.ok), checkedAt: new Date().toISOString(), checks: out,
    note: "Settlement truth is Horizon/RPC; this panel only reports reachability + latency." };
}
const OPENAPI = { openapi: "3.0.3",
  info: { title: "Orbit Receipt API", version: "2.10.2",
    description: "Stateless split-bill receipts on Stellar. The receipt token (r) is the bill; this API stores nothing and holds no custody. Testnet full, mainnet read-only." },
  paths: {
    "/health": { get: { summary: "Service health + feature list" } },
    "/api/receipts": { post: { summary: "Create a receipt link (equal/custom stroop-exact split)" } },
    "/api/receipt": { get: { summary: "Decode + integrity-check a receipt token (?r=)" } },
    "/api/status": { get: { summary: "Per-person settlement status from Horizon (?r=&scan=&cursor=)" } },
    "/api/verify/{hash}": { get: { summary: "Classify a tx against a receipt (under/exact/over/duplicate)" } },
    "/api/void": { post: { summary: "Mint superseding void link (organizer SEP-53 signature optional)" } },
    "/api/refund-plan": { get: { summary: "SEP-7 refund payments for the collector to sign (?r=)" } },
    "/api/escrow-status": { get: { summary: "Soroban escrow bill status + W addresses (?bill=&r=&contributions=1)" } },
    "/api/escrow-plan": { get: { summary: "Escrow creation plan + per-share W addresses (?r=&bill=)" } },
    "/api/bare-transfers": { get: { summary: "Detect bare SAC transfers to W addresses (?bill=&index=&r=&fromLedger=&window=)" } },
    "/api/escrow-reconcile": { get: { summary: "Registry balance vs accounted liabilities vs bare excess (?r=)" } },
    "/api/reminder.ics": { get: { summary: "Calendar file with 1-day + 1-hour alarms (?r=)" } },
    "/api/price": { get: { summary: "Indicative XLM/USDC USD+IDR (CoinGecko, sourced)" } },
    "/api/webhook-event": { post: { summary: "Build current signed webhook event from Horizon (stateless, no subscription stored)" } },
    "/api/webhook/deliver": { post: { summary: "Deliver signed webhook once to an https callback (SSRF-guarded; caller cron drives retries)" } },
    "/api/parse-bill": { post: { summary: "Deterministic EN/ID bill-sentence preview (creates nothing; confirm before create)" } },
    "/api/receipt.csv": { get: { summary: "Accounting CSV export with per-payment tx rows (?r=)" } },
    "/api/diagnostics": { get: { summary: "Upstream health: Horizon testnet/mainnet + Soroban RPC latency (no secrets)" } },
    "/api/badge.svg": { get: { summary: "Live settlement badge SVG for README/website embeds (?r=, recomputed from Horizon)" } },
    "/api/payout-plan": { get: { summary: "Unsigned payout split-out plan + XDR + SEP-7 tx link (?r=&to=G..:60,G..:40; collector signs)" } },
    "/api/series": { get: { summary: "Recurring series of stateless receipt links from one bill (?r=&count=&intervalDays=)" } },
  } };
function body(req) {
  return new Promise((resolve, reject) => {
    let d = "", bytes = 0, tooBig = false;
    req.on("data", (c) => { bytes += c.length; if (bytes > 32768) { tooBig = true; return; } d += c; });
    req.on("end", () => {
      if (tooBig) return reject(httpError(413, "request body too large"));
      try { resolve(JSON.parse(d || "{}")); }
      catch { reject(httpError(400, "request body must be valid JSON")); }
    });
    req.on("error", reject);
  });
}

const legacyRequests = new Map(); // legacy v1 only; capped + TTL-pruned
const LEGACY_MAX = 1000, LEGACY_TTL_MS = 24 * 3600 * 1000;
function pruneLegacy() {
  const now = Date.now();
  for (const [k, v] of legacyRequests)
    if (now - Date.parse(v.createdAt) > LEGACY_TTL_MS) legacyRequests.delete(k);
  while (legacyRequests.size >= LEGACY_MAX)
    legacyRequests.delete(legacyRequests.keys().next().value);
}
const app = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const origin = originFor(req);
  try {
    if (url.pathname.startsWith("/api/"))
      for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    if (rateLimited(req.socket.remoteAddress || "?"))
      return json(res, 429, { error: "rate limit: 120 requests/minute" });
    if (req.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      res.writeHead(204, { ...SECURITY_HEADERS, ...CORS_HEADERS }); return res.end();
    }
    if (req.method === "GET" && url.pathname === "/api/openapi.json")
      return json(res, 200, OPENAPI, CORS_HEADERS);
    if ((req.method === "GET" || req.method === "HEAD") && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      const filePath = path.join(__dirname, file);
      if (!fs.existsSync(filePath)) return json(res, 404, { error: "not found" });
      const stat = fs.statSync(filePath);
      const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
      const headers = { "Content-Type": type, ...SECURITY_HEADERS,
        "Cache-Control": "public, max-age=300", ETag: etag, "Accept-Ranges": "bytes" };
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, headers); return res.end();
      }
      // Range support so the demo videos can seek without re-downloading.
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
      if (range && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
        let end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
        if (start > end || start >= stat.size) {
          res.writeHead(416, { ...headers, "Content-Range": `bytes */${stat.size}` }); return res.end();
        }
        res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Content-Length": end - start + 1 });
        if (req.method === "HEAD") return res.end();
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }
      res.writeHead(200, { ...headers, "Content-Length": stat.size });
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(filePath).pipe(res);
    }
    if (req.method === "GET" && url.pathname === "/health")
      return json(res, 200, { ok: true, network: NETWORK_NAME, horizon: HORIZON,
        custody: "none", storage: "none — receipts live in their share link", version: "2.10.2", features: ["freighter-wallet", "organizer-signed-void", "idr-usd-indicative", "payments-scan-10000+cursor", "local-reminders+ics-api", "pwa", "mainnet-read-only", "soroban-escrow-registry", "cap-0084-muxed-shares", "escrow-status-json-api", "usdc-guided-demo", "bare-transfer-detection+claim", "escrow-reconcile", "paginated-void-refunds", "bare-recover-closed-bill", "evidence-tx-eventid", "openapi+cors", "mcp-server", "signed-webhook-stateless", "webhook-retry-sdk+templates", "bill-assistant-en-id", "cli", "accounting-csv", "diagnostics", "judge-panel", "percent-splits", "recurring-series", "payout-plan-xdr", "live-badge-embed", "share-card-png"],
        networks: { testnet: "full", mainnet: "read-only (status/verify, no signing path)" } });
    if (req.method === "POST" && url.pathname === "/api/receipts") {
      const receipt = buildReceipt(await body(req));
      return json(res, 201, receiptView(receipt, origin));
    }
    if (req.method === "GET" && url.pathname === "/api/receipt") {
      const { receipt } = decodeAndCheck(url.searchParams.get("r"));
      return json(res, 200, { ...receiptView(receipt, origin), integrity: "ok" });
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      const { receipt, participantMemos } = decodeAndCheck(url.searchParams.get("r"));
      const status = await scanStatus(receipt, participantMemos, Number(url.searchParams.get("scan")), url.searchParams.get("cursor"));
      return json(res, 200, { receipt, network: core.networkOf(receipt),
        readOnly: core.networkInfo(receipt).readOnly, expiry: core.expiryState(receipt),
    organizer: receipt.organizer || null, voidAuth: verifyVoid(receipt),
        refundPlan: refundView(receipt, status),
        reminderPlan: core.reminderPlan(receipt, status),
        shareMessage: { en: core.shareMessage(receipt, status, `${origin}/?r=${url.searchParams.get("r")}`, "en"),
          id: core.shareMessage(receipt, status, `${origin}/?r=${url.searchParams.get("r")}`, "id") },
        ...status });
    }
    const mVerify = url.pathname.match(/^\/api\/verify\/([a-fA-F0-9]{64})$/);
    if (req.method === "GET" && mVerify) {
      const hash = mVerify[1].toLowerCase();
      const tokenNet = url.searchParams.get("r")
        ? core.networkOf(decodeAndCheck(url.searchParams.get("r")).receipt) : "testnet";
      const base = core.NETWORKS[tokenNet].horizon;
      let tx;
      try { tx = await horizonJson(`/transactions/${hash}`, base); }
      catch (e) { if (e.status === 404) throw httpError(404, "transaction not found on Horizon (check network and hash)"); throw e; }
      const payments = await paymentsInTx(tx, base);
      const out = { hash: tx.hash, successful: tx.successful, ledger: tx.ledger,
        createdAt: tx.created_at, feeStroops: tx.fee_charged, memoType: tx.memo_type,
        memoHex: memoHexOf(tx),
        payments: payments.map((p) => ({ ...p, amountXlm: core.stroopsToXlm(p.amountStroops) })),
        explorer: `${core.NETWORKS[tokenNet].explorer}/tx/${tx.hash}`, network: tokenNet };
      const token = url.searchParams.get("r");
      if (token) {
        const { receipt, participantMemos } = decodeAndCheck(token);
        const status = await scanStatus(receipt, participantMemos, 2000);
        const countedKeys = status.countedPayments.map((p) => `${p.txHash}:${p.opId}`);
        const inStatus = status.countedPayments.some((p) => p.txHash === hash);
        out.receipt = receipt;
        out.classification = core.classifyTx(receipt, participantMemos, payments, inStatus ? [] : countedKeys);
        out.countedInStatus = inStatus;
        out.status = status;
      }
      return json(res, 200, out);
    }
    if (req.method === "POST" && url.pathname === "/api/void") {
      const input = await body(req);
      const { receipt, receiptMemo } = decodeAndCheck(input.r || input.token);
      let voided;
      try {
        voided = core.voidReceipt(receipt, receiptMemo, input.reason,
          input.voidedAt && Date.parse(input.voidedAt) > 0 ? new Date(input.voidedAt).toISOString() : undefined);
        if (input.signer || input.signature) {
          if (!input.signer || !input.signature)
            throw new Error("signer and signature must be provided together");
          voided = core.attachVoidSignature(voided, input.signer, input.signature);
          const auth = verifyVoid(voided);
          if (!auth.valid)
            throw httpError(400, "void signature does not verify for the organizer account (" +
              auth.expectedSigner + ") — sign the exact voidSigningMessage with that account");
        }
      } catch (e) { throw e.status ? e : httpError(400, e.message); }
      const view = receiptView(voided, origin);
      return json(res, 201, { ...view, voided: true,
        voidSigningMessage: core.voidSigningMessage(voided),
        note: (view.voidAuth.valid
          ? "Organizer-signed void link minted (SEP-53 signature verified). "
          : "UNSIGNED void link minted: anyone holding the bill can mint one; sign voidSigningMessage with the organizer account and re-POST signer+signature+voidedAt for an authoritative void. ") +
          "Share it in place of the original; counted payments are listed by GET /api/status refundPlan as SEP-7 refunds for the collector to sign. Classic refunds never move automatically; the Soroban escrow registry (docs/SOROBAN-ROADMAP.md) refunds contributors on-chain for escrow bills." });
    }
    if (req.method === "GET" && url.pathname === "/api/refund-plan") {
      const { receipt, participantMemos } = decodeAndCheck(url.searchParams.get("r"));
      const status = await scanStatus(receipt, participantMemos);
      return json(res, 200, { receipt, network: core.networkOf(receipt), ...refundView(receipt, status) });
    }
    if (req.method === "GET" && url.pathname === "/api/escrow-status") {
      const bill = url.searchParams.get("bill") || "";
      if (!/^\d{1,19}$/.test(bill) || BigInt(bill) > 18446744073709551615n)
        throw httpError(400, "bill must be a non-negative integer bill id");
      const contractId = url.searchParams.get("contract") || defaultEscrowContract();
      if (!core.isContractId(contractId || ""))
        throw httpError(400, "contract must be a Soroban C... registry id");
      let receipt = null;
      if (url.searchParams.get("r")) receipt = decodeAndCheck(url.searchParams.get("r")).receipt;
      if (receipt && core.networkOf(receipt) !== "testnet")
        throw httpError(400, "escrow registry is testnet-only in this build (mainnet stays read-only)");
      const source = url.searchParams.get("source") || (receipt && (receipt.organizer || receipt.destination));
      if (!core.isAddress(source || ""))
        throw httpError(400, "pass ?r=<receipt token> or ?source=<funded testnet G...> to simulate the read");
      const view = await escrowStatus(contractId, bill, source, receipt,
        url.searchParams.get("contributions") === "1");
      return json(res, 200, view);
    }
    if (req.method === "GET" && url.pathname === "/api/escrow-plan") {
      const { receipt } = decodeAndCheck(url.searchParams.get("r"));
      const contractId = url.searchParams.get("contract") || defaultEscrowContract();
      const plan = core.escrowPlan(receipt, contractId);
      const bill = url.searchParams.get("bill");
      plan.shares = receipt.participants.map((p, i) => ({ index: i, name: p.name,
        shareStroops: p.shareStroops, share: core.stroopsToXlm(p.shareStroops),
        muxId: bill != null && /^\d+$/.test(bill) ? core.escrowMuxId(bill, i) : null,
        wAddress: bill != null && /^\d+$/.test(bill) && core.isContractId(contractId || "")
          ? StellarSdk.encodeMuxedContractAddress(contractId, core.escrowMuxId(bill, i)) : null }));
      plan.usdcDemo = receipt.asset === "USDC" ? core.usdcDemoPlan(receipt, 0) : null;
      plan.statusApi = `/api/escrow-status?bill=<billId>&r=<receipt token>&contributions=1`;
      return json(res, 200, plan);
    }
    if (req.method === "GET" && url.pathname === "/api/bare-transfers") {
      const contractId = url.searchParams.get("contract") || defaultEscrowContract();
      if (!core.isContractId(contractId || ""))
        throw httpError(400, "contract must be a Soroban C... registry id");
      let receipt = null;
      if (url.searchParams.get("r")) receipt = decodeAndCheck(url.searchParams.get("r")).receipt;
      if (receipt && core.networkOf(receipt) !== "testnet")
        throw httpError(400, "escrow registry is testnet-only in this build (mainnet stays read-only)");
      const bill = url.searchParams.get("bill");
      const indexRaw = url.searchParams.get("index");
      if (bill != null && !/^\d{1,19}$/.test(bill))
        throw httpError(400, "bill must be a non-negative integer bill id");
      if (indexRaw != null && !/^\d{1,2}$/.test(indexRaw))
        throw httpError(400, "index must be a participant index 0-63");
      const out = await bareTransfers(contractId, receipt, bill,
        indexRaw == null ? null : Number(indexRaw),
        url.searchParams.get("fromLedger"), Number(url.searchParams.get("window")) || null);
      return json(res, 200, out);
    }
    if (req.method === "GET" && url.pathname === "/api/escrow-reconcile") {
      const contractId = url.searchParams.get("contract") || defaultEscrowContract();
      if (!core.isContractId(contractId || ""))
        throw httpError(400, "contract must be a Soroban C... registry id");
      let receipt = null;
      if (url.searchParams.get("r")) receipt = decodeAndCheck(url.searchParams.get("r")).receipt;
      if (receipt && core.networkOf(receipt) !== "testnet")
        throw httpError(400, "escrow registry is testnet-only in this build (mainnet stays read-only)");
      const source = url.searchParams.get("source") || (receipt && (receipt.organizer || receipt.destination));
      if (!core.isAddress(source || ""))
        throw httpError(400, "pass ?r=<receipt token> or ?source=<funded testnet G...> to simulate the read");
      return json(res, 200, await escrowReconcile(contractId, receipt, source));
    }
    if (req.method === "GET" && url.pathname === "/api/reminder.ics") {
      const { receipt, participantMemos } = decodeAndCheck(url.searchParams.get("r"));
      const shareUrl = `${origin}/?r=${url.searchParams.get("r")}`;
      res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'attachment; filename="orbit-receipt-deadline.ics"',
        ...SECURITY_HEADERS });
      return res.end(core.icsEvent(receipt, shareUrl));
    }
    if (req.method === "GET" && url.pathname === "/api/price") {
      const asset = url.searchParams.get("asset") === "USDC" ? "USDC" : "XLM";
      const price = await fetchPrice(asset);
      if (!price) return json(res, 502, { error: "price source unavailable (CoinGecko); settlement is unaffected" });
      return json(res, 200, { ...price, indicative: true,
        note: "Indicative only — settlement is always in the receipt asset." });
    }
    if (req.method === "POST" && url.pathname === "/api/webhook-event") {
      const input = await body(req);
      const token = input.r || input.token;
      const { receipt, participantMemos, receiptMemo } = decodeAndCheck(token);
      const built = await buildWebhook(receipt, participantMemos, receiptMemo, origin, token,
        input.previousSettledStroops);
      return json(res, 200, { ...built, rawBody: undefined,
        signatureHeaderName: "X-Orbit-Signature",
        eventBytes: Buffer.byteLength(built.rawBody) });
    }
    if (req.method === "POST" && url.pathname === "/api/webhook/deliver") {
      const input = await body(req);
      if (!webhookSecret())
        throw httpError(501, "webhook delivery disabled: operator must set ORBIT_WEBHOOK_SECRET (>=16 chars); unsigned delivery is never sent");
      const token = input.r || input.token;
      const { receipt, participantMemos, receiptMemo } = decodeAndCheck(token);
      const built = await buildWebhook(receipt, participantMemos, receiptMemo, origin, token,
        input.previousSettledStroops);
      const delivery = await deliverWebhook(input.callbackUrl, built);
      return json(res, delivery.delivered ? 200 : 502,
        { event: built.event, idempotencyKey: built.idempotencyKey, delivery });
    }

    if (req.method === "POST" && url.pathname === "/api/parse-bill") {
      const input = await body(req);
      if (typeof input.text !== "string" || !input.text.trim())
        throw httpError(400, "text is required, e.g. {\"text\":\"Team dinner 10 XLM split Ana, Ben\"}");
      const plan = core.parseBillRequest(input.text, { destination: input.destination || undefined });
      return json(res, plan.ok ? 200 : 422, plan);
    }
    if (req.method === "GET" && url.pathname === "/api/receipt.csv") {
      const { receipt, participantMemos } = decodeAndCheck(url.searchParams.get("r"));
      const status = await scanStatus(receipt, participantMemos, Number(url.searchParams.get("scan")));
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="orbit-receipt.csv"', ...SECURITY_HEADERS, ...CORS_HEADERS });
      return res.end(core.receiptCsv(receipt, status));
    }

    if (req.method === "GET" && url.pathname === "/api/badge.svg") {
      const { receipt, participantMemos } = decodeAndCheck(url.searchParams.get("r"));
      const status = await scanStatus(receipt, participantMemos, Number(url.searchParams.get("scan")));
      res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "public, max-age=60", ...SECURITY_HEADERS, ...CORS_HEADERS });
      return res.end(core.badgeSvg(receipt, status));
    }
    if (req.method === "GET" && url.pathname === "/api/series") {
      const { receipt } = decodeAndCheck(url.searchParams.get("r"));
      const series = core.recurringSeries(receipt, {
        count: Number(url.searchParams.get("count") || 3),
        intervalDays: Number(url.searchParams.get("intervalDays") || 30) });
      if (!series) throw httpError(400, "count must be 1-24 and intervalDays 1-366; voided bills have no series");
      return json(res, 200, { ok: true, count: series.length,
        periods: series.map((x) => ({ period: x.period, ...receiptView(x.receipt, origin) })),
        note: "Each period is its own stateless link with its own memos — paying period 1 never settles period 2." });
    }
    if (req.method === "GET" && url.pathname === "/api/payout-plan") {
      const { receipt, participantMemos } = decodeAndCheck(url.searchParams.get("r"));
      const to = String(url.searchParams.get("to") || "").split(",").map((x) => x.trim()).filter(Boolean)
        .map((x) => { const [address, percent] = x.split(":"); return { address, percent }; });
      const status = await scanStatus(receipt, participantMemos, Number(url.searchParams.get("scan")));
      const plan = core.payoutPlan(receipt, status, to);
      if (!plan) throw httpError(400, "to must be G...:percent pairs (1-20 recipients, percents sum to 100), e.g. to=G...:60,G...:40");
      // Unsigned XDR preview from the collector account's live sequence;
      // built, never signed, never submitted by this server.
      let xdr = null, sep7Tx = null, xdrNote = null;
      try {
        const base = core.networkInfo(receipt).horizon;
        const acct = await horizonJson("/accounts/" + receipt.destination, base);
        const info = core.assetInfo(receipt);
        const asset = info.code === "XLM" ? StellarSdk.Asset.native()
          : new StellarSdk.Asset(info.code, info.issuer);
        const builder = new StellarSdk.TransactionBuilder(
          new StellarSdk.Account(receipt.destination, acct.sequence),
          { fee: String(100 * Math.max(1, plan.operations.length)),
            networkPassphrase: core.networkInfo(receipt).passphrase });
        for (const op of plan.operations)
          if (BigInt(op.amountStroops) > 0n)
            builder.addOperation(StellarSdk.Operation.payment(
              { destination: op.address, asset, amount: op.amount }));
        builder.setTimeout(300);
        const tx = builder.build();
        xdr = tx.toXDR();
        sep7Tx = "web+stellar:tx?xdr=" + encodeURIComponent(xdr) +
          "&network_passphrase=" + encodeURIComponent(core.networkInfo(receipt).passphrase);
      } catch (e) { xdrNote = "XDR preview unavailable (" + e.message + "); the plan above is still exact."; }
      return json(res, 200, { ok: true, plan, xdr, sep7Tx, xdrNote,
        warning: "Unsigned — review every recipient/amount in your wallet before signing. Sequence expires quickly; rebuild if stale." });
    }
    if (req.method === "GET" && url.pathname === "/api/diagnostics")
      return json(res, 200, await diagnostics());
    if (req.method === "POST" && url.pathname === "/requests") {
      const input = await body(req);
      const receipt = buildReceipt({ title: input.title, totalXlm: input.amount,
        destination: input.destination, participants: [{ name: "Payer" }] });
      const view = receiptView(receipt, origin);
      pruneLegacy();
      const id = crypto.randomBytes(6).toString("hex");
      const entry = { id, title: receipt.title, amount: core.stroopsToXlm(receipt.totalStroops),
        destination: receipt.destination, memoHash: view.participants[0].memoHash,
        createdAt: receipt.createdAt, status: "open", token: view.token, shareUrl: view.shareUrl };
      legacyRequests.set(id, entry);
      return json(res, 201, { ...entry, payHint: `Send ${entry.amount} XLM to ${entry.destination} with memo hash ${entry.memoHash}` });
    }
    const mReq = url.pathname.match(/^\/requests\/([a-f0-9]+)$/);
    if (req.method === "GET" && mReq) {
      const entry = legacyRequests.get(mReq[1]);
      return entry ? json(res, 200, entry) : json(res, 404, { error: "not found" });
    }
    const mTx = url.pathname.match(/^\/verify\/([a-fA-F0-9]{64})$/);
    if (req.method === "GET" && mTx) {
      const hash = mTx[1].toLowerCase();
      let tx;
      try { tx = await horizonJson(`/transactions/${hash}`); }
      catch (e) { if (e.status === 404) throw httpError(404, "transaction not found on Horizon"); throw e; }
      const payments = await paymentsInTx(tx);
      let matched = null;
      for (const r of legacyRequests.values()) if (memoHexOf(tx) === r.memoHash) matched = r;
      const paid = payments.filter((p) => matched && p.to === matched.destination && p.asset === "native")
        .reduce((s, p) => s + BigInt(p.amountStroops), 0n);
      const due = matched ? core.xlmToStroops(matched.amount) : null;
      const settled = !!(matched && tx.successful && due != null && paid >= due);
      if (settled) matched.status = "settled";
      return json(res, 200, { hash: tx.hash, successful: tx.successful, settled,
        settlementReason: !matched ? "no matching request in this process — use /api/verify/:hash?r=<receipt link token> for stateless verification"
          : !tx.successful ? "transaction was not successful"
          : paid === 0n ? "no native XLM payment to the request destination"
          : paid < due ? "payment is below the requested amount"
          : "memo, destination, asset and amount match",
        paidStroops: matched ? String(paid) : null, dueStroops: due != null ? String(due) : null,
        ledger: tx.ledger, createdAt: tx.created_at, memoType: tx.memo_type,
        payments: payments.map((p) => ({ from: p.from, to: p.to, amount: core.stroopsToXlm(p.amountStroops), asset: p.asset })),
        matchedRequest: matched ? matched.id : null,
        explorer: `https://stellar.expert/explorer/${NETWORK_NAME}/tx/${tx.hash}` });
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    return json(res, e.status || 502, { error: e.message || "internal error" });
  }
});

// Behind a hosting proxy, keep sockets alive longer than the proxy idle
// timeout so a reused connection is never reset mid-request.
app.keepAliveTimeout = 65000;
app.headersTimeout = 66000;
if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Orbit Receipt on http://localhost:${port} (${NETWORK_NAME}, ${HORIZON})`));
}
module.exports = { app, core, buildReceipt, receiptView, decodeAndCheck, memosFor, scanStatus, refundView, verifyVoid, fetchPrice, escrowStatus, defaultEscrowContract, bareTransfers, escrowReconcile, sacIdFor, originFor, OPENAPI, signWebhook, verifyWebhook, isPrivateIp, assertPublicCallback, buildWebhook, deliverWebhook, diagnostics,
  xlmToStroops: core.xlmToStroops, NETWORK, HORIZON };
