// Orbit Receipt core — shared by the Node server, the static browser app,
// the demo CLI and the tests. No dependencies, no custody, no storage:
// a receipt lives entirely inside its share link, and every participant
// payment carries a memo hash derived from the whole receipt, so anyone
// holding the link can recompute the memos and verify settlement from
// Horizon alone — no server needs to remember anything.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OrbitCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var MAX_STROOPS = 9223372036854775807n; // int64 max, Stellar amount ceiling
  var STROOPS_PER_XLM = 10000000n;
  // Circle testnet USDC issuer (developers.circle.com / developers.stellar.org).
  var ASSETS = { XLM: { code: "XLM", issuer: null },
    USDC: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" } };
  // Circle USDC issuer differs per network; matching is always issuer-exact.
  var USDC_ISSUERS = {
    testnet: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    mainnet: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  };
  var NETWORKS = {
    testnet: { name: "testnet", horizon: "https://horizon-testnet.stellar.org",
      explorer: "https://stellar.expert/explorer/testnet", readOnly: false,
      passphrase: "Test SDF Network ; September 2015" },
    // Mainnet is read-only in this build: status/verify reads only, no
    // demo payer, no Friendbot, no signing path, no funds ever move here.
    mainnet: { name: "mainnet", horizon: "https://horizon.stellar.org",
      explorer: "https://stellar.expert/explorer/public", readOnly: true,
      passphrase: "Public Global Stellar Network ; September 2015" },
  };
  function networkOf(receipt) { return receipt && receipt.network === "mainnet" ? "mainnet" : "testnet"; }
  function networkInfo(receipt) { return NETWORKS[networkOf(receipt)]; }
  function assetInfo(receipt) {
    var code = receipt && ASSETS[receipt.asset] ? receipt.asset : "XLM";
    return { code: code, issuer: code === "USDC" ? USDC_ISSUERS[networkOf(receipt)] : null };
  }

  // ---- exact money (integer stroops, never floats) ----
  function xlmToStroops(amount) {
    var text = String(amount == null ? "" : amount).trim();
    if (!/^\d+(\.\d{1,7})?$/.test(text)) return null;
    var parts = text.split(".");
    var stroops = BigInt(parts[0]) * STROOPS_PER_XLM +
      BigInt((parts[1] || "").padEnd(7, "0"));
    return stroops > 0n && stroops <= MAX_STROOPS ? stroops : null;
  }
  function stroopsToXlm(stroops) {
    var s = BigInt(stroops);
    var sign = s < 0n ? "-" : "";
    if (s < 0n) s = -s;
    var whole = s / STROOPS_PER_XLM;
    var frac = String(s % STROOPS_PER_XLM).padStart(7, "0").replace(/0+$/, "");
    return sign + whole.toString() + (frac ? "." + frac : "");
  }

  // Equal split with deterministic remainder: the first `remainder`
  // participants owe one extra stroop, so shares always sum to the total.
  function splitEqual(totalStroops, count) {
    var total = BigInt(totalStroops);
    if (!Number.isInteger(count) || count < 1 || count > 64) return null;
    if (total <= 0n || total > MAX_STROOPS) return null;
    var base = total / BigInt(count);
    var rem = total % BigInt(count);
    var shares = [];
    for (var i = 0; i < count; i++)
      shares.push((base + (BigInt(i) < rem ? 1n : 0n)).toString());
    return shares;
  }

  // ---- receipt schema ----
  // {v:2,title,totalStroops,destination,asset:"XLM",
  //  participants:[{name,address?,shareStroops}],nonce,createdAt,expiresAt?}
  function isAddress(a) { return typeof a === "string" && /^G[A-Z2-7]{55}$/.test(a); }

  function validateReceipt(r) {
    var errors = [];
    if (!r || typeof r !== "object") return ["receipt must be an object"];
    if (r.v !== 2) errors.push("unsupported receipt version");
    if (typeof r.title !== "string" || !r.title.trim() || r.title.trim().length > 120)
      errors.push("title must be 1-120 characters");
    if (!isAddress(r.destination)) errors.push("destination must be a Stellar G... address");
    if (!ASSETS[r.asset]) errors.push("asset must be XLM or testnet USDC");
    var total;
    try { total = BigInt(r.totalStroops); } catch (e) { total = 0n; }
    if (total <= 0n || total > MAX_STROOPS) errors.push("total must be a positive stroop amount");
    if (!Array.isArray(r.participants) || r.participants.length < 1 || r.participants.length > 64)
      errors.push("participants must be 1-64 people");
    else {
      var sum = 0n;
      r.participants.forEach(function (p, i) {
        if (!p || typeof p.name !== "string" || !p.name.trim() || p.name.trim().length > 40)
          errors.push("participant " + (i + 1) + " needs a name (1-40 chars)");
        if (p && p.address != null && p.address !== "" && !isAddress(p.address))
          errors.push("participant " + (i + 1) + " address must be a Stellar G... address");
        var share;
        try { share = BigInt(p && p.shareStroops); } catch (e) { share = 0n; }
        if (share <= 0n) errors.push("participant " + (i + 1) + " share must be positive");
        sum += share;
      });
      if (errors.length === 0 && sum !== total)
        errors.push("shares sum to " + sum + " stroops but total is " + total);
    }
    if (typeof r.nonce !== "string" || !/^[a-f0-9]{8,64}$/.test(r.nonce))
      errors.push("nonce must be 8-64 lowercase hex chars");
    if (r.expiresAt != null && !(Date.parse(r.expiresAt) > 0))
      errors.push("expiresAt must be an ISO timestamp");
    if (r.network != null && r.network !== "testnet" && r.network !== "mainnet")
      errors.push("network must be testnet or mainnet");
    if (r.voidedAt != null && !(Date.parse(r.voidedAt) > 0))
      errors.push("voidedAt must be an ISO timestamp");
    if (r.voidReason != null && (typeof r.voidReason !== "string" || r.voidReason.length > 200))
      errors.push("voidReason must be at most 200 characters");
    if (r.supersedes != null && !/^[a-f0-9]{64}$/.test(r.supersedes))
      errors.push("supersedes must be a receipt memo hash");
    if (r.organizer != null && r.organizer !== "" && !isAddress(r.organizer))
      errors.push("organizer must be a Stellar G... address");
    if (r.voidSigner != null && !isAddress(r.voidSigner))
      errors.push("voidSigner must be a Stellar G... address");
    if (r.voidSignature != null && (typeof r.voidSignature !== "string" ||
        !/^[A-Za-z0-9+/]{86}==$/.test(r.voidSignature)))
      errors.push("voidSignature must be a base64 Ed25519 signature (64 bytes)");
    if ((r.voidSigner == null) !== (r.voidSignature == null))
      errors.push("voidSigner and voidSignature must appear together");
    if (r.voidSignature != null && !r.voidedAt)
      errors.push("a signed void needs voidedAt");
    return errors;
  }

  function normalizeReceipt(r) {
    var out = {
      v: 2,
      title: String(r.title).trim(),
      totalStroops: BigInt(r.totalStroops).toString(),
      destination: r.destination,
      asset: ASSETS[r.asset] ? r.asset : "XLM",
      participants: r.participants.map(function (p) {
        var o = { name: String(p.name).trim(), shareStroops: BigInt(p.shareStroops).toString() };
        if (p.address) o.address = p.address;
        return o;
      }),
      nonce: r.nonce,
      createdAt: r.createdAt || new Date().toISOString(),
      expiresAt: r.expiresAt || null,
      network: r.network === "mainnet" ? "mainnet" : "testnet",
    };
    if (r.organizer) out.organizer = r.organizer;
    if (r.voidedAt) {
      out.voidedAt = r.voidedAt;
      out.voidReason = String(r.voidReason || "").trim().slice(0, 200) || null;
      if (r.supersedes) out.supersedes = r.supersedes;
      if (r.voidSigner && r.voidSignature) {
        out.voidSigner = r.voidSigner; out.voidSignature = r.voidSignature;
      }
    }
    return out;
  }

  // Canonical byte string that the memo hashes bind. Field order is fixed
  // here, never left to JSON key order of whoever built the object.
  function canonical(r) {
    var n = normalizeReceipt(r);
    var base = ["orbit-receipt:v2", n.title, n.totalStroops, n.destination, n.asset,
      n.participants.map(function (p) {
        return p.name + "=" + p.shareStroops + (p.address ? "@" + p.address : "");
      }).join(","),
      n.nonce, n.createdAt, n.expiresAt || ""].join("\n");
    // Extension lines only when non-default, so every pre-existing testnet
    // receipt (incl. the recorded proof) keeps its exact memo hashes.
    if (n.network !== "testnet") base += "\nnetwork:" + n.network;
    if (n.organizer) base += "\norganizer:" + n.organizer;
    return base;
  }
  // Participant i pays with memo sha256(canonical + "\npayer:" + i), so a
  // payment proves both "for this exact bill" and "for this person's share".
  function participantMemoInput(r, i) { return canonical(r) + "\npayer:" + i; }
  // The receipt (integrity) memo also binds the void stamp, while payer
  // memos deliberately do not: payments made against the original link
  // must still match when read through its voided superseding link, or
  // the refund plan could not see them.
  function receiptMemoInput(r) {
    var n = normalizeReceipt(r);
    var base = canonical(r);
    if (n.voidedAt) base += "\nvoided:" + n.voidedAt + "\nvoid-reason:" + (n.voidReason || "") +
      "\nsupersedes:" + (n.supersedes || "") +
      (n.voidSigner ? "\nvoid-signer:" + n.voidSigner + "\nvoid-signature:" + n.voidSignature : "");
    return base + "\nreceipt";
  }

  // ---- share-link token (base64url of UTF-8 JSON, integrity-checked) ----
  function b64urlEncode(text) {
    var bytes = new TextEncoder().encode(text);
    var bin = "";
    bytes.forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64urlDecode(token) {
    var b64 = String(token).replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  // payload: {r: receipt, m: receiptMemoHex} — m is recomputed on decode;
  // any tampering with title/amount/people breaks the integrity check.
  function encodeToken(receipt, receiptMemoHex) {
    return b64urlEncode(JSON.stringify({ r: normalizeReceipt(receipt), m: receiptMemoHex }));
  }
  function decodeToken(token) {
    if (typeof token !== "string" || token.length < 10 || token.length > 8192)
      throw new Error("receipt link token is missing or too large");
    var payload;
    try { payload = JSON.parse(b64urlDecode(token)); }
    catch (e) { throw new Error("receipt link token is not valid"); }
    if (!payload || !payload.r || typeof payload.m !== "string")
      throw new Error("receipt link token is malformed");
    var errors = validateReceipt(payload.r);
    if (errors.length) throw new Error("receipt in link is invalid: " + errors.join("; "));
    return { receipt: normalizeReceipt(payload.r), memo: payload.m };
  }

  // ---- SEP-7 payment URIs (share payment and refund payment) ----
  function sep7Payment(opts) {
    var params = new URLSearchParams({
      destination: opts.destination,
      amount: stroopsToXlm(opts.amountStroops),
      memo: opts.memoHex,
      memo_type: "MEMO_HASH",
      msg: String(opts.msg || "Orbit Receipt").slice(0, 28),
    });
    if (opts.asset && opts.asset !== "XLM") {
      params.set("asset_code", opts.asset);
      params.set("asset_issuer", opts.issuer);
    }
    return "web+stellar:pay?" + params.toString();
  }
  function sep7Uri(receipt, index, memoHex) {
    var p = receipt.participants[index];
    var info = assetInfo(receipt);
    return sep7Payment({ destination: receipt.destination, amountStroops: p.shareStroops,
      asset: info.code, issuer: info.issuer, memoHex: memoHex,
      msg: receipt.title + " — " + p.name });
  }

  // ---- settlement matching (pure; payments come from Horizon) ----
  // payment: {txHash,opId,from,to,amountStroops,asset,memoHex,successful,createdAt,ledger,type}
  function matchPayments(receipt, participantMemos, payments) {
    var memoToIndex = {};
    participantMemos.forEach(function (m, i) { memoToIndex[m] = i; });
    var seen = {};
    var duplicates = [], rejected = [], counted = [];
    var paid = receipt.participants.map(function () { return 0n; });
    var sorted = payments.slice().sort(function (a, b) {
      return String(a.createdAt || "").localeCompare(String(b.createdAt || "")) ||
        String(a.txHash).localeCompare(String(b.txHash));
    });
    sorted.forEach(function (pay) {
      var key = pay.txHash + ":" + (pay.opId || pay.type || "payment");
      if (seen[key]) { duplicates.push(pay); return; } // replay guard
      seen[key] = true;
      var idx = memoToIndex[pay.memoHex];
      if (idx == null) { rejected.push({ payment: pay, reason: "memo does not match this receipt" }); return; }
      if (!pay.successful) { rejected.push({ payment: pay, reason: "transaction failed" }); return; }
      if (pay.to !== receipt.destination) { rejected.push({ payment: pay, reason: "paid to a different destination" }); return; }
      var info = assetInfo(receipt);
      var expectedAsset = info.code === "XLM" ? "native" : info.code + ":" + info.issuer;
      if (pay.asset !== expectedAsset) { rejected.push({ payment: pay, reason: "not " + receipt.asset + " (wrong asset or issuer)" }); return; }
      var amount;
      try { amount = BigInt(pay.amountStroops); } catch (e) { amount = 0n; }
      if (amount <= 0n) { rejected.push({ payment: pay, reason: "amount is not positive" }); return; }
      paid[idx] += amount;
      counted.push(Object.assign({}, pay, { participantIndex: idx,
        late: !!(receipt.expiresAt && pay.createdAt && pay.createdAt > receipt.expiresAt) }));
    });
    var totalPaid = paid.reduce(function (a, b) { return a + b; }, 0n);
    var totalDue = BigInt(receipt.totalStroops);
    var participants = receipt.participants.map(function (p, i) {
      var due = BigInt(p.shareStroops);
      var status = paid[i] === 0n ? "unpaid" : paid[i] < due ? "partial"
        : paid[i] === due ? "paid" : "overpaid";
      return {
        name: p.name, address: p.address || null, index: i,
        dueStroops: due.toString(), dueXlm: stroopsToXlm(due),
        paidStroops: paid[i].toString(), paidXlm: stroopsToXlm(paid[i]),
        remainingStroops: (due > paid[i] ? due - paid[i] : 0n).toString(),
        overStroops: (paid[i] > due ? paid[i] - due : 0n).toString(),
        status: status,
      };
    });
    return {
      participants: participants,
      totalDueStroops: totalDue.toString(), totalDueXlm: stroopsToXlm(totalDue),
      totalPaidStroops: totalPaid.toString(), totalPaidXlm: stroopsToXlm(totalPaid),
      remainingStroops: (totalDue > totalPaid ? totalDue - totalPaid : 0n).toString(),
      overStroops: (totalPaid > totalDue ? totalPaid - totalDue : 0n).toString(),
      settled: totalPaid >= totalDue,
      exact: totalPaid === totalDue,
      voided: !!receipt.voidedAt,
      countedPayments: counted, duplicates: duplicates, rejected: rejected,
    };
  }

  // Classify one transaction against a receipt (under/exact/over/duplicate…).
  function classifyTx(receipt, participantMemos, paymentsInTx, alreadyCountedKeys) {
    var result = matchPayments(receipt, participantMemos, paymentsInTx);
    if (result.countedPayments.length === 0)
      return { verdict: "no-match", detail: result.rejected.map(function (r) { return r.reason; }) };
    var keys = result.countedPayments.map(function (p) { return p.txHash + ":" + (p.opId || p.type || "payment"); });
    if (alreadyCountedKeys && keys.every(function (k) { return alreadyCountedKeys.indexOf(k) >= 0; }))
      return { verdict: "duplicate", detail: ["already counted toward this receipt"] };
    var p = result.participants[result.countedPayments[0].participantIndex];
    var verdict = p.status === "partial" ? "underpaid" : p.status === "overpaid" ? "overpaid" : "exact";
    return { verdict: verdict, participant: p.name, paidStroops: p.paidStroops, dueStroops: p.dueStroops };
  }

  // ---- lifecycle, stateless and honest ----
  // There is no escrow and no server, so nothing here can move money back
  // by itself. Voiding mints a superseding receipt link (same bill, void
  // stamp bound into its memo hashes, pointing at the original receipt
  // memo); the refund plan turns overpayments — or, on a voided receipt,
  // every counted payment — into exact SEP-7 refund payments back to the
  // account that actually paid, for the collector's wallet to sign.
  function voidReceipt(receipt, supersedesMemoHex, reason, atIso) {
    if (receipt.voidedAt) throw new Error("receipt is already voided");
    var out = normalizeReceipt(receipt);
    out.voidedAt = atIso || new Date().toISOString();
    out.voidReason = String(reason || "").trim().slice(0, 200) || null;
    if (supersedesMemoHex) out.supersedes = supersedesMemoHex;
    var errors = validateReceipt(out);
    if (errors.length) throw new Error(errors.join("; "));
    return out;
  }
  function refundMemoInput(receipt, participantIndex, toAddress, amountStroops) {
    return canonical(receipt) + "\nrefund:" + participantIndex + ":" + toAddress + ":" + amountStroops;
  }
  function refundPlan(receipt, status) {
    var info = assetInfo(receipt);
    var entries = [];
    status.participants.forEach(function (p, i) {
      var dueBack = receipt.voidedAt ? BigInt(p.paidStroops) : BigInt(p.overStroops);
      if (dueBack <= 0n) return;
      var mine = status.countedPayments.filter(function (pay) { return pay.participantIndex === i; });
      // Refund the most recent payer(s) first: walk payments newest-first
      // until the amount owed back is allocated, exact to the stroop.
      var left = dueBack;
      for (var k = mine.length - 1; k >= 0 && left > 0n; k--) {
        var take = BigInt(mine[k].amountStroops) < left ? BigInt(mine[k].amountStroops) : left;
        entries.push({
          participantIndex: i, participant: p.name, to: mine[k].from,
          amountStroops: take.toString(), amountXlm: stroopsToXlm(take),
          asset: info.code, issuer: info.issuer,
          reason: receipt.voidedAt ? "voided receipt — return counted payment" : "overpayment excess",
          sourceTxHash: mine[k].txHash,
          memoInput: refundMemoInput(receipt, i, mine[k].from, take.toString()),
        });
        left -= take;
      }
    });
    return { voided: !!receipt.voidedAt, automatic: false,
      note: "No escrow: each entry is a SEP-7 refund payment for the collector to sign in their wallet. Nothing moves until they sign.",
      totalRefundStroops: entries.reduce(function (a, e) { return a + BigInt(e.amountStroops); }, 0n).toString(),
      entries: entries };
  }
  function expiryState(receipt, nowMs) {
    if (!receipt.expiresAt) return { state: "none", expiresAt: null, msRemaining: null };
    var ms = Date.parse(receipt.expiresAt) - (nowMs == null ? Date.now() : nowMs);
    return { state: ms <= 0 ? "expired" : ms < 86400000 ? "closing" : "active",
      expiresAt: receipt.expiresAt, msRemaining: ms };
  }
  // Share / reminder copy in English and Indonesian. Pure text: the caller
  // sends it through whatever channel the group already uses.
  function shareMessage(receipt, status, url, lang) {
    var id = lang === "id";
    var lines = [];
    if (receipt.voidedAt) {
      lines.push(id ? "⛔ Tagihan dibatalkan: " + receipt.title : "⛔ Bill cancelled: " + receipt.title);
      if (receipt.voidReason) lines.push((id ? "Alasan: " : "Reason: ") + receipt.voidReason);
      lines.push(id ? "Jangan bayar link ini. Pembayaran yang sudah masuk akan dikembalikan ke akun pembayar."
        : "Do not pay this link. Payments already made are refunded to the paying account.");
    } else {
      lines.push((id ? "🧾 Patungan: " : "🧾 Split bill: ") + receipt.title + " — " +
        stroopsToXlm(receipt.totalStroops) + " " + receipt.asset);
      receipt.participants.forEach(function (p, i) {
        var st = status ? status.participants[i] : null;
        var mark = !st ? "" : st.status === "paid" ? " ✅" : st.status === "overpaid" ? " ✅+"
          : st.status === "partial" ? " ◐ " + st.paidXlm + "/" + st.dueXlm : " ⏳";
        lines.push("• " + p.name + ": " + stroopsToXlm(p.shareStroops) + " " + receipt.asset + mark);
      });
      var ex = expiryState(receipt);
      if (ex.state === "expired") lines.push(id ? "⏰ Sudah lewat tenggat — pembayaran tetap tercatat sebagai terlambat."
        : "⏰ Past the deadline — payments still count, flagged late.");
      else if (ex.expiresAt) lines.push((id ? "⏰ Tenggat: " : "⏰ Deadline: ") + ex.expiresAt);
      lines.push(id ? "Bayar bagianmu + bukti siapa sudah bayar, langsung dari Stellar:"
        : "Pay your share + see who already paid, straight from Stellar:");
    }
    if (url) lines.push(url);
    return lines.join("\n");
  }
  function reminderMessage(receipt, status, index, url, lang) {
    var id = lang === "id";
    var p = status.participants[index];
    var remaining = stroopsToXlm(p.remainingStroops);
    var head = id
      ? "Hai " + p.name + ", pengingat patungan \"" + receipt.title + "\": sisa bagianmu " +
        remaining + " " + receipt.asset + (p.status === "partial" ? " (sudah masuk " + p.paidXlm + ")" : "") + "."
      : "Hi " + p.name + ", reminder for \"" + receipt.title + "\": your remaining share is " +
        remaining + " " + receipt.asset + (p.status === "partial" ? " (" + p.paidXlm + " already in)" : "") + ".";
    return head + (url ? "\n" + url : "");
  }

  // ---- organizer-signed void (SEP-53 message signing) ----
  // The organizer is the account allowed to void authoritatively; when no
  // organizer is named, that is the destination (collector) account. The
  // signature is over a human-readable message a wallet shows verbatim, so
  // signing never moves funds and works on mainnet too. Verification is
  // injected (Stellar SDK Keypair.verifyMessage) to keep core dependency-free.
  function expectedVoidSigner(receipt) { return receipt.organizer || receipt.destination; }
  function voidSigningMessage(receipt) {
    if (!receipt.voidedAt) throw new Error("voidSigningMessage needs a voided receipt");
    return [
      "Orbit Receipt — void this bill",
      "Network: " + networkOf(receipt),
      "Title: " + receipt.title,
      "Total: " + stroopsToXlm(receipt.totalStroops) + " " + receipt.asset,
      "Destination: " + receipt.destination,
      "Organizer: " + expectedVoidSigner(receipt),
      "Supersedes receipt memo: " + (receipt.supersedes || ""),
      "Voided at: " + receipt.voidedAt,
      "Reason: " + (receipt.voidReason || ""),
      "Signing this message does not send a transaction or move funds.",
    ].join("\n");
  }
  function attachVoidSignature(receipt, signer, signatureBase64) {
    var out = normalizeReceipt(receipt);
    out.voidSigner = signer; out.voidSignature = signatureBase64;
    var errors = validateReceipt(out);
    if (errors.length) throw new Error(errors.join("; "));
    return out;
  }
  // verifyFn(signerAddress, message, signatureBase64) -> boolean
  function voidAuth(receipt, verifyFn) {
    if (!receipt.voidedAt) return { state: "not-voided", signed: false, valid: false,
      expectedSigner: expectedVoidSigner(receipt) };
    if (!receipt.voidSigner || !receipt.voidSignature)
      return { state: "unsigned", signed: false, valid: false,
        expectedSigner: expectedVoidSigner(receipt),
        note: "Unsigned void link: anyone holding the bill can mint one. Treat it as authoritative only if the group trusts the sender." };
    var signerOk = receipt.voidSigner === expectedVoidSigner(receipt);
    var sigOk = false;
    if (signerOk && typeof verifyFn === "function") {
      try { sigOk = !!verifyFn(receipt.voidSigner, voidSigningMessage(receipt), receipt.voidSignature); }
      catch (e) { sigOk = false; }
    }
    return { state: signerOk && sigOk ? "organizer-signed" : "invalid-signature",
      signed: true, valid: signerOk && sigOk, signer: receipt.voidSigner,
      expectedSigner: expectedVoidSigner(receipt),
      note: signerOk && sigOk
        ? "Void signed by the organizer account (SEP-53); signature verified."
        : "Void signature does not verify for the organizer account — do not trust this void." };
  }

  // ---- indicative fiat (sourced, timestamped, never settlement) ----
  var PRICE_IDS = { XLM: "stellar", USDC: "usd-coin" };
  function priceUrl(asset) {
    return "https://api.coingecko.com/api/v3/simple/price?ids=" +
      (PRICE_IDS[asset] || "stellar") + "&vs_currencies=usd,idr&include_last_updated_at=true";
  }
  function parsePrice(data, asset, fetchedAtMs) {
    var row = data && data[PRICE_IDS[asset] || "stellar"];
    if (!row || !(row.usd > 0) || !(row.idr > 0)) return null;
    var updatedMs = row.last_updated_at ? row.last_updated_at * 1000 : (fetchedAtMs || null);
    return { asset: asset || "XLM", usd: row.usd, idr: row.idr, source: "CoinGecko",
      updatedAt: updatedMs ? new Date(updatedMs).toISOString() : null,
      stale: updatedMs ? (Date.now() - updatedMs > 600000) : true };
  }
  function formatFiat(stroops, price, currency) {
    if (!price || !(price[currency] > 0)) return null;
    var value = Number(stroopsToXlm(stroops)) * price[currency];
    if (!isFinite(value)) return null;
    try {
      return new Intl.NumberFormat(currency === "idr" ? "id-ID" : "en-US",
        { style: "currency", currency: currency.toUpperCase(),
          maximumFractionDigits: currency === "idr" ? 0 : 2 }).format(value);
    } catch (e) { return (currency === "idr" ? "Rp" : "$") + value.toFixed(currency === "idr" ? 0 : 2); }
  }
  function fiatLine(receipt, price) {
    if (!price) return null;
    var usd = formatFiat(receipt.totalStroops, price, "usd");
    var idr = formatFiat(receipt.totalStroops, price, "idr");
    if (!usd || !idr) return null;
    return "total ≈ " + usd + " / " + idr + " indicative (" + price.source + " " +
      receipt.asset + "/USD $" + price.usd + ", " + receipt.asset + "/IDR Rp" +
      Math.round(price.idr).toLocaleString("id-ID") +
      (price.updatedAt ? ", updated " + price.updatedAt : "") +
      (price.stale ? ", STALE" : "") + "; settlement is in " + receipt.asset + ")";
  }

  // ---- efficient Horizon scan (payments endpoint, early stop) ----
  // Scanning /payments?join=transactions returns only payment/create_account
  // operations with their transaction memo attached — far fewer records than
  // /transactions for a busy destination, and no per-transaction follow-up
  // request. Pages are newest-first; once a page is older than the receipt
  // creation (minus a 1-hour clock/precompute buffer) no counted payment can
  // exist beyond it, because the memo nonce did not exist before creation.
  var SCAN_MAX = 10000;
  function memoHexFromBase64(b64) {
    if (!b64) return null;
    try {
      var bin = atob(b64), hex = "";
      for (var i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, "0");
      return hex;
    } catch (e) { return null; }
  }
  function paymentFromHorizon(op) {
    if (!op || (op.type !== "payment" && op.type !== "create_account")) return null;
    var tx = op.transaction || {};
    var amount = op.type === "payment" ? op.amount : op.starting_balance;
    return {
      txHash: op.transaction_hash || tx.hash, opId: op.id, type: op.type,
      from: op.type === "payment" ? op.from : op.funder,
      to: op.type === "payment" ? op.to : op.account,
      amountStroops: String(xlmToStroops(amount) || 0n),
      asset: op.type === "create_account" || op.asset_type === "native" ? "native"
        : op.asset_code + ":" + op.asset_issuer,
      memoHex: tx.memo_type === "hash" ? memoHexFromBase64(tx.memo) : null,
      successful: op.transaction_successful != null ? op.transaction_successful : tx.successful,
      createdAt: op.created_at || tx.created_at, ledger: tx.ledger || null,
    };
  }
  function scanShouldStop(receipt, records, scanned, limit, seenTopId) {
    if (!records || records.length === 0) return { stop: true, complete: true, reason: "no more records" };
    if (seenTopId && records.some(function (r) { return r.id === seenTopId; }))
      return { stop: true, complete: true, reason: "reached previously scanned payment (incremental)" };
    var oldest = records[records.length - 1].created_at;
    var floor = Date.parse(receipt.createdAt) - 3600000;
    if (oldest && Date.parse(oldest) < floor)
      return { stop: true, complete: true, reason: "page older than receipt creation" };
    if (scanned >= Math.min(limit || SCAN_MAX, SCAN_MAX))
      return { stop: true, complete: false, reason: "scan limit reached" };
    return { stop: false, complete: false, reason: "more pages" };
  }

  // ---- local reminders (no server push; honest by design) ----
  // There is no push server and no account, so reminders are local:
  // a Notification while the app is open, plus a calendar (.ics) event that
  // fires even when it is closed. Nothing here claims server push.
  function reminderPlan(receipt, status, nowMs) {
    var now = nowMs == null ? Date.now() : nowMs;
    var unpaid = status ? status.participants.filter(function (p) {
      return BigInt(p.remainingStroops) > 0n; }) : [];
    var expiryMs = receipt.expiresAt ? Date.parse(receipt.expiresAt) : null;
    var at = expiryMs ? Math.max(now + 60000, expiryMs - 3600000) : now + 3600000;
    var schedule = expiryMs
      ? [{ at: expiryMs - 86400000, label: "1 day before expiry" },
         { at: expiryMs - 3600000, label: "1 hour before expiry" }]
          .filter(function (x) { return x.at > now; })
          .map(function (x) { return { at: new Date(x.at).toISOString(), label: x.label }; })
      : [{ at: new Date(at).toISOString(), label: "1 hour from now" }];
    if (expiryMs && expiryMs <= now) schedule = [];
    return { unpaidCount: unpaid.length,
      snoozeOptions: [{ label: "1 hour", at: new Date(now + 3600000).toISOString() },
        { label: "tomorrow", at: new Date(now + 86400000).toISOString() }]
        .filter(function (x) { return !expiryMs || Date.parse(x.at) < expiryMs; }),
      unpaid: unpaid.map(function (p) { return { index: p.index, name: p.name,
        remainingStroops: p.remainingStroops }; }),
      // Never a past reminder: first future schedule entry, else null.
      remindAt: schedule.length ? schedule[0].at : null, schedule: schedule,
      expiresAt: receipt.expiresAt || null,
      channel: "local-notification + calendar file (no server push)" };
  }
  function icsEvent(receipt, url) {
    var start = receipt.expiresAt ? new Date(receipt.expiresAt) : new Date(Date.now() + 3600000);
    var stamp = function (d) { return d.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z"; };
    var escIcs = function (t) { return String(t).replace(/\\/g, "\\\\").replace(/;/g, "\\;")
      .replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n"); };
    // RFC 5545: content lines fold at 75 octets (continuation = CRLF+space).
    var fold = function (line) {
      var out = [], s = String(line);
      while (s.length > 73) { out.push(s.slice(0, 73)); s = " " + s.slice(73); }
      out.push(s); return out.join("\r\n");
    };
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Orbit Receipt//EN", "BEGIN:VEVENT",
      "UID:orbit-receipt-" + receipt.nonce + "@orbit-receipt",
      "DTSTAMP:" + stamp(new Date()), "DTSTART:" + stamp(start),
      "DTEND:" + stamp(new Date(start.getTime() + 1800000)),
      "SUMMARY:" + escIcs("Split bill due: " + receipt.title + " (" +
        stroopsToXlm(receipt.totalStroops) + " " + receipt.asset + ")"),
      "DESCRIPTION:" + escIcs("Pay your share and verify who paid: " + (url || "")),
      "URL:" + (url || ""),
      "BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY",
      "DESCRIPTION:" + escIcs("Split bill due tomorrow: " + receipt.title), "END:VALARM",
      "BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY",
      "DESCRIPTION:" + escIcs("Split bill reminder: " + receipt.title), "END:VALARM",
      "END:VEVENT", "END:VCALENDAR"].map(fold).join("\r\n");
  }

  // ---- wallet (Freighter) payment plan, network-guarded ----
  function walletPayPlan(receipt, index, remainingStroops, memoHex) {
    var info = assetInfo(receipt);
    var net = networkInfo(receipt);
    return { destination: receipt.destination,
      amountStroops: String(remainingStroops), amount: stroopsToXlm(remainingStroops),
      asset: info.code, issuer: info.issuer, memoHex: memoHex,
      network: networkOf(receipt), networkPassphrase: net.passphrase,
      // Mainnet stays read-only in this build even with a wallet connected:
      // the wallet may sign messages (void) but this app never builds or
      // submits a mainnet payment transaction.
      canSubmit: !net.readOnly && !receipt.voidedAt && BigInt(remainingStroops) > 0n,
      participant: receipt.participants[index] ? receipt.participants[index].name : null };
  }


  // ---- Soroban escrow registry + CAP-0084 muxed share addresses ----
  // One deployed registry contract escrows many bills. Share (bill, index)
  // has mux id bill*64+index; its W... address is derived by the Stellar
  // SDK (encodeMuxedContractAddress) in app.js. Pure helpers here so the
  // id math and guards are unit-tested without a chain.
  var ESCROW_RPC = "https://soroban-testnet.stellar.org";
  var ESCROW_MAX_PARTICIPANTS = 64;
  function escrowMuxId(billId, index) {
    var b = typeof billId === "bigint" ? billId : (/^\d+$/.test(String(billId)) ? BigInt(billId) : null);
    if (b == null || b < 0n || !Number.isInteger(index) || index < 0 || index >= ESCROW_MAX_PARTICIPANTS) return null;
    var id = b * 64n + BigInt(index);
    return id <= 18446744073709551615n ? id.toString() : null;
  }
  function escrowMuxDecode(id) {
    if (!/^\d+$/.test(String(id))) return null;
    var v = BigInt(id);
    if (v > 18446744073709551615n) return null;
    return { billId: (v / 64n).toString(), index: Number(v % 64n) };
  }
  function isContractId(s) { return typeof s === "string" && /^C[A-Z2-7]{55}$/.test(s); }
  // Plan for turning a classic receipt into an escrow bill. Testnet only:
  // mainnet stays read-only in this build, escrow included.
  function escrowPlan(receipt, contractId) {
    var organizer = receipt.organizer || receipt.destination;
    var expiry = receipt.expiresAt ? Math.floor(Date.parse(receipt.expiresAt) / 1000) : 0;
    return { contractId: contractId || null, organizer: organizer,
      destination: receipt.destination, asset: receipt.asset,
      issuer: assetInfo(receipt).issuer,
      sharesStroops: receipt.participants.map(function (p) { return p.shareStroops; }),
      totalStroops: receipt.totalStroops, expiry: expiry,
      rpc: ESCROW_RPC, network: networkOf(receipt),
      canCreate: networkOf(receipt) === "testnet" && !receipt.voidedAt && isContractId(contractId || ""),
      reason: networkOf(receipt) !== "testnet" ? "mainnet is read-only in this build (escrow included)"
        : receipt.voidedAt ? "receipt is voided"
        : !isContractId(contractId || "") ? "escrow registry contract id not loaded yet" : null };
  }
  // Last-in excess attribution mirror of the contract: given contributions
  // [{payer, amountStroops}] in first-payment order and the share, who gets
  // the overpayment back. Pure; used for UI preview + tests.
  function excessRefunds(contributions, shareStroops) {
    var paid = contributions.reduce(function (a, c) { return a + BigInt(c.amountStroops); }, 0n);
    var excess = paid - BigInt(shareStroops);
    if (excess <= 0n) return [];
    var out = [];
    for (var i = contributions.length - 1; i >= 0 && excess > 0n; i--) {
      var amt = BigInt(contributions[i].amountStroops);
      if (amt <= 0n) continue;
      var back = amt < excess ? amt : excess;
      out.push({ payer: contributions[i].payer, amountStroops: back.toString() });
      excess -= back;
    }
    return out;
  }


  // Stateless scan continuation: Horizon paging cursors are opaque ids;
  // only a plain numeric cursor is ever accepted back, so a caller can
  // walk older pages past the 10,000-payment window without the server
  // remembering anything (and without SSRF-shaped input).
  function scanCursorFromNext(nextHref) {
    if (typeof nextHref !== "string") return null;
    var m = nextHref.match(/[?&]cursor=(\d{1,32})(?:&|$)/);
    return m ? m[1] : null;
  }
  function isScanCursor(c) { return typeof c === "string" && /^\d{1,32}$/.test(c); }

  // Official testnet-USDC demo path (Stellar/Circle docs): Friendbot XLM,
  // changeTrust to the Circle testnet issuer, then the Circle faucet
  // (human captcha, ~20 USDC/request). There is no captcha-free official
  // faucet, so the demo payer prepares everything except that one human
  // step, then pays the share itself. Never a look-alike asset.
  var CIRCLE_FAUCET = "https://faucet.circle.com/";
  var STELLAR_LAB_FUND = "https://lab.stellar.org/account/fund";
  function usdcDemoPlan(receipt, index) {
    var info = assetInfo(receipt);
    var share = receipt.participants[index] ? receipt.participants[index].shareStroops : null;
    return { asset: info.code, issuer: info.issuer, network: networkOf(receipt),
      participant: receipt.participants[index] ? receipt.participants[index].name : null,
      shareStroops: share, share: share ? stroopsToXlm(share) : null,
      destination: receipt.destination,
      destinationNeedsTrustline: true,
      faucetUrl: CIRCLE_FAUCET, labFundUrl: STELLAR_LAB_FUND,
      steps: ["demo payer creates a throwaway testnet account (Friendbot XLM)",
        "demo payer opens a USDC trustline to the Circle testnet issuer",
        "you paste the demo payer address into the official Circle faucet (Stellar Testnet) and solve its captcha",
        "click again: the demo payer checks its USDC balance and pays this share with the receipt memo"],
      humanStep: "Circle faucet captcha (no official captcha-free USDC faucet exists)",
      faucetRequestsNeeded: share ? Number((BigInt(share) + 200000000n - 1n) / 200000000n) : null,
      faucetNote: share && BigInt(share) > 200000000n
        ? "share exceeds ~20 USDC per faucet request: repeat the faucet step or pay from Freighter/SEP-7"
        : "one faucet request (~20 USDC) covers this share",
      preflight: { demoPayerXlmReserve: "0.5 XLM base reserve for the USDC trustline (Friendbot covers it)",
        collectorTrustline: "destination must hold a USDC trustline to the same Circle issuer before it can receive",
        faucetAmount: "about 20 testnet USDC per faucet request (Circle docs) — enough for shares up to that",
        verifyBeforePay: ["demo payer USDC balance >= share (Horizon account balances)",
          "destination trustline to Circle testnet issuer exists",
          "asset issuer matches exactly, never a look-alike USDC"] },
      alternative: "Pay from Freighter / SEP-7 QR with your own testnet USDC" };
  }

  // Pure view of a Soroban escrow status tuple, shared by the JSON API
  // and tests. raw = {paid:[stroops], totalPaid, totalDue, settled,
  // voided, released}; receipt may be null (bill-only query).
  function escrowStatusView(receipt, billId, contractId, raw) {
    var paid = (raw.paid || []).map(String);
    var participants = receipt ? receipt.participants.map(function (p, i) {
      var due = BigInt(p.shareStroops), got = BigInt(paid[i] || "0");
      return { index: i, name: p.name, shareStroops: p.shareStroops,
        share: stroopsToXlm(due), paidStroops: String(got), paid: stroopsToXlm(got),
        remainingStroops: String(got >= due ? 0n : due - got),
        overStroops: String(got > due ? got - due : 0n),
        state: raw.voided ? "voided" : got > due ? "overpaid" : got === due ? "paid"
          : got > 0n ? "partial" : "unpaid",
        muxId: escrowMuxId(billId, i) };
    }) : null;
    return { contractId: contractId, billId: String(billId), network: "testnet",
      rpc: ESCROW_RPC, asset: receipt ? receipt.asset : null,
      paidStroops: paid, totalPaidStroops: String(raw.totalPaid),
      totalPaid: stroopsToXlm(raw.totalPaid), totalDueStroops: String(raw.totalDue),
      totalDue: stroopsToXlm(raw.totalDue),
      settled: !!raw.settled, voided: !!raw.voided, released: !!raw.released,
      participants: participants,
      note: "Read by simulating status() on Soroban testnet RPC; no transaction is submitted and no funds move. pay_muxed is the trustless path; a bare SAC transfer to a W... address is detectable via its to_muxed_id event and recoverable via dual-attested claim_bare (organizer+payer, capped by unaccounted excess, evidence single-use) — never auto-attributed." };
  }

  // ---- bare SAC transfer detection + claim plan (recovery path) ----
  // A bare SAC transfer to a share W... address does not run escrow code,
  // but the SAC event data is {amount, to_muxed_id} (CAP-0084). The event
  // scan (server /api/bare-transfers, browser RPC getEvents) normalizes
  // events to {txHash, ledger, from, to, amountStroops, muxId, sac}; this
  // pure planner validates one against a bill/share and produces the exact
  // claim_bare arguments plus the honest trust label. It never claims the
  // transfer is already credited.
  function isEventCursor(c) { return typeof c === "string" && /^\d{1,20}-\d{1,10}$/.test(c); }
  // Evidence for claim_bare/recover_bare is sha256 of this input, NOT the
  // bare tx hash alone: one transaction can carry several bare transfers
  // (batch), and each SAC event must be claimable exactly once.
  function bareEvidenceInput(txHash, eventId) {
    if (!/^[a-fA-F0-9]{64}$/.test(txHash || "")) return null;
    var id = eventId == null ? "" : String(eventId);
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return null;
    return "orbit-bare-evidence:v1:" + txHash.toLowerCase() + ":" + id;
  }
  // RPC event-retention planning for bare scans: clamp the requested
  // start into the retained range and say honestly when part of the
  // requested window is already pruned (never silently scan less).
  function eventRetentionPlan(requestedFrom, oldestLedger, latestLedger, windowLedgers) {
    var latest = Number(latestLedger), oldest = Number(oldestLedger);
    var win = Math.min(Math.max(Number(windowLedgers) || 20000, 100), 120000);
    var wanted = requestedFrom != null && /^\d+$/.test(String(requestedFrom))
      ? Number(requestedFrom) : Math.max(1, latest - win);
    var start = Math.max(wanted, oldest || 1, 1);
    return { requestedFromLedger: wanted, startLedger: start, latestLedger: latest,
      oldestRetainedLedger: oldest || null,
      prunedLedgers: Math.max(0, start - wanted),
      complete: start === wanted,
      note: start === wanted
        ? "scan window fully inside RPC event retention"
        : "RPC retention pruned " + (start - wanted) + " requested ledgers; bare transfers before ledger " +
          start + " are no longer detectable via getEvents (funds, if any, stay recoverable only with organizer+payer evidence from another indexer)" };
  }
  function bareClaimPlan(receipt, billId, index, event, contractId) {
    var errors = [];
    if (!event || typeof event !== "object") errors.push("event is required");
    var mux = event ? escrowMuxDecode(event.muxId) : null;
    if (!mux) errors.push("event has no valid to_muxed_id");
    else {
      if (mux.billId !== String(billId)) errors.push("to_muxed_id names bill " + mux.billId + ", not bill " + billId);
      if (mux.index !== index) errors.push("to_muxed_id names share " + mux.index + ", not share " + index);
    }
    if (event && contractId && event.to && event.to !== contractId)
      errors.push("event destination is not this escrow registry");
    var amount = null;
    try { amount = BigInt(event && event.amountStroops); } catch (e) { amount = null; }
    if (amount == null || amount <= 0n) errors.push("event amount must be positive stroops");
    if (!event || !isAddress(event.from || "")) errors.push("event sender must be a G... account (the payer who co-signs the claim)");
    if (!event || !/^[a-fA-F0-9]{64}$/.test(event.txHash || "")) errors.push("evidence tx hash must be 64 hex characters");
    if (receipt && networkOf(receipt) !== "testnet") errors.push("escrow claim is testnet-only in this build");
    if (receipt && receipt.voidedAt) errors.push("receipt is voided — do not claim into it");
    var organizer = receipt ? (receipt.organizer || receipt.destination) : null;
    if (event && organizer && event.from === organizer)
      errors.push("payer is the organizer: dual attestation would collapse to one person (contract rejects it) — organizers pay via pay_muxed");
    var evidenceInput = event ? bareEvidenceInput(event.txHash, event.eventId || event.id) : null;
    if (event && !evidenceInput) errors.push("event id required for evidence derivation (txHash:eventId)");
    return { ok: errors.length === 0, errors: errors,
      billId: String(billId), index: index,
      participant: receipt && receipt.participants[index] ? receipt.participants[index].name : null,
      payer: event ? event.from : null, organizer: organizer,
      amountStroops: amount == null ? null : amount.toString(),
      amount: amount == null ? null : stroopsToXlm(amount),
      evidenceTxHash: event && event.txHash ? event.txHash.toLowerCase() : null,
      evidenceInput: evidenceInput,
      evidence: event && event.evidence ? event.evidence : null,
      ledger: event ? (event.ledger || null) : null,
      muxId: event ? String(event.muxId) : null,
      contractCall: "claim_bare(bill_id, index, payer, amount, sha256(evidenceInput))",
      signers: ["organizer", "payer"],
      trust: "dual-attested recovery: organizer+payer co-sign (never the same account), amount capped on-chain by unaccounted excess (reconcile), evidence sha256(txHash:eventId) single-use; the contract cannot verify RPC event history, so verify this event before co-signing. pay_muxed stays the trustless path.",
      credited: false };
  }
  // Plan for recover_bare: bare transfer to a bill that is already
  // released/voided/expired. Funds return to the payer; a still-open
  // bill must use claim_bare instead (contract enforces both).
  function recoverBarePlan(receipt, billId, index, event, contractId, billState) {
    var plan = bareClaimPlan(receipt, billId, index, event, contractId);
    var errors = plan.errors.filter(function (e) { return e.indexOf("receipt is voided") !== 0; });
    var closed = !!(billState && (billState.released || billState.voided || billState.expired));
    if (!closed) errors.push("bill is still open — use claim_bare to credit the share, recover_bare is only for released/voided/expired bills");
    plan.ok = errors.length === 0; plan.errors = errors;
    plan.contractCall = "recover_bare(bill_id, index, payer, amount, sha256(evidenceInput))";
    plan.returnsTo = plan.payer;
    plan.trust = "dual-attested recovery to payer: organizer+payer co-sign (never the same account), capped by unaccounted excess, evidence single-use; accounted escrow is never touched.";
    return plan;
  }
  // Pure reconcile view: balance vs accounted liabilities vs excess.
  function reconcileView(balanceStroops, accountedStroops) {
    var bal = BigInt(balanceStroops), acc = BigInt(accountedStroops);
    var excess = bal - acc;
    return { balanceStroops: bal.toString(), balance: stroopsToXlm(bal),
      accountedStroops: acc.toString(), accounted: stroopsToXlm(acc),
      excessStroops: excess.toString(), excess: stroopsToXlm(excess < 0n ? -excess : excess),
      excessNegative: excess < 0n,
      state: excess > 0n ? "bare-funds-present" : excess === 0n ? "fully-accounted" : "UNDER-ACCOUNTED-BUG",
      note: excess > 0n
        ? "Unaccounted excess backs claim_bare up to this amount; accounted escrow cannot be touched by claims."
        : excess === 0n ? "Every stroop held is accounted to a bill."
        : "Balance below accounted liabilities — accounting bug or hostile token; do not trust this registry." };
  }


  // ---- signed webhook, stateless and honest ----
  // There is no subscription registry and no server memory: an integrator
  // (their cron, their backend, or the button in this UI) asks the server
  // to recompute settlement from Horizon *now*, build this event, sign it
  // HMAC-SHA256 with the operator's secret, and POST it once to their
  // callback. Retries are driven by the caller's schedule (retryPlan);
  // the idempotency key is deterministic per (receipt, type, settled
  // amount, counted tx set), so a redelivery of the same state is safe
  // to dedupe receiver-side and a changed state always gets a new key.
  function webhookEvent(receipt, status, opts) {
    opts = opts || {};
    var info = assetInfo(receipt);
    var totalDue = BigInt(receipt.totalStroops);
    var settled = BigInt(status.totalPaidStroops);
    var prev = null;
    try { prev = opts.previousSettledStroops == null ? null : BigInt(opts.previousSettledStroops); } catch (e) { prev = null; }
    var expiry = expiryState(receipt, opts.nowMs);
    var type = receipt.voidedAt ? "receipt.voided"
      : settled > totalDue ? "receipt.overpaid"
      : settled === totalDue && totalDue > 0n ? "receipt.settled"
      : expiry.state === "expired" ? "receipt.expired"
      : settled > 0n ? "receipt.partially_paid" : "receipt.unpaid";
    var counted = (status.countedPayments || []).map(function (pay) {
      return { txHash: pay.txHash, participantIndex: pay.participantIndex,
        amountStroops: String(pay.amountStroops), late: !!pay.late };
    }).sort(function (a, b) { return a.txHash.localeCompare(b.txHash); });
    var reminder = reminderPlan(receipt, status, opts.nowMs);
    var event = {
      type: type,
      createdAt: new Date(opts.nowMs == null ? Date.now() : opts.nowMs).toISOString(),
      receiptMemo: opts.receiptMemo || null,
      shareUrl: opts.shareUrl || null,
      data: {
        title: receipt.title, network: networkOf(receipt),
        asset: info.code, issuer: info.issuer, destination: receipt.destination,
        organizer: receipt.organizer || null, voided: !!receipt.voidedAt,
        totalStroops: totalDue.toString(), total: stroopsToXlm(totalDue),
        settledStroops: settled.toString(), settled: stroopsToXlm(settled),
        remainingStroops: (totalDue > settled ? totalDue - settled : 0n).toString(),
        overStroops: (settled > totalDue ? settled - totalDue : 0n).toString(),
        previousSettledStroops: prev == null ? null : prev.toString(),
        changed: prev == null ? null : prev !== settled,
        participants: status.participants.map(function (x) {
          return { index: x.index, name: x.name, status: x.status,
            dueStroops: x.dueStroops, paidStroops: x.paidStroops,
            remainingStroops: x.remainingStroops, overStroops: x.overStroops };
        }),
        countedPayments: counted,
        scan: { complete: status.scanComplete == null ? null : !!status.scanComplete,
          nextCursor: status.scanNextCursor || null,
          scannedPayments: status.scannedPayments == null ? null : status.scannedPayments },
        expiry: expiry,
        reminder: { unpaidCount: reminder.unpaidCount, remindAt: reminder.remindAt,
          schedule: reminder.schedule },
      },
      delivery: { stateless: true, subscriptionStored: false,
        note: "Recomputed from Horizon at trigger time; nothing was stored. " +
          "Drive retries from your own cron with the same idempotency key until your receiver returns 2xx." },
    };
    event.idempotencyInput = webhookIdempotencyInput(event);
    return event;
  }
  function webhookIdempotencyInput(event) {
    var d = event.data || {};
    return ["orbit-webhook:v1", event.type, event.receiptMemo || "",
      d.settledStroops || "", d.totalStroops || "",
      (d.countedPayments || []).map(function (x) { return x.txHash; }).join(",")].join(":");
  }
  // Signature scheme (Stripe-shaped): header "t=<unix>,v1=<hex hmac>"
  // over the string "<t>.<rawBody>". Receivers must verify over the raw
  // bytes, reject stale timestamps, and compare in constant time.
  function webhookSigningPayload(timestamp, rawBody) { return timestamp + "." + rawBody; }
  function parseWebhookSignature(header) {
    var out = { t: null, v1: null };
    String(header || "").split(",").forEach(function (part) {
      var kv = part.trim().split("=");
      if (kv[0] === "t" && /^\d{1,12}$/.test(kv[1] || "")) out.t = Number(kv[1]);
      if (kv[0] === "v1" && /^[a-f0-9]{64}$/.test(kv[1] || "")) out.v1 = kv[1];
    });
    return out.t != null && out.v1 ? out : null;
  }
  function webhookRetryPlan() {
    return { maxAttempts: 5, delaysSeconds: [0, 30, 120, 600, 1800],
      driver: "caller cron/scheduler (stateless server stores no subscription and no retry queue)",
      success: "receiver HTTP 2xx", dedupe: "X-Orbit-Idempotency-Key" };
  }
  // Pure URL policy; the server additionally resolves DNS and rejects
  // private/loopback/link-local answers before connecting (SSRF guard).
  function webhookUrlPolicy(raw) {
    var u;
    try { u = new URL(String(raw || "")); } catch (e) { return { ok: false, error: "callbackUrl must be a valid URL" }; }
    if (u.protocol !== "https:") return { ok: false, error: "callbackUrl must be https (signed payloads never go over plain http)" };
    if (u.username || u.password) return { ok: false, error: "callbackUrl must not embed credentials" };
    var host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))
      return { ok: false, error: "callbackUrl host is local/internal" };
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.indexOf(":") >= 0)
      return { ok: false, error: "callbackUrl must use a DNS hostname, not an IP literal" };
    if (u.port && u.port !== "443") return { ok: false, error: "callbackUrl port must be 443" };
    return { ok: true, url: u.toString(), host: host };
  }


  // ---- bill assistant: deterministic EN/ID parsing, confirm-before-create ----
  // No model, no network, no key: the same sentence always yields the same
  // preview, and the UI/CLI must show it for confirmation before minting a
  // link. Ambiguity is reported in errors[], never guessed into a bill.
  function parseBillRequest(text, opts) {
    opts = opts || {};
    var raw = String(text || "").trim().replace(/\s+/g, " ");
    var errors = [], warnings = [];
    if (!raw) return { ok: false, errors: ["describe the bill, e.g. 'Team dinner 10 XLM split Ana, Ben, Citra'"], warnings: [] };
    if (raw.length > 500) errors.push("request is too long (max 500 characters)");
    var destMatch = raw.match(/\bG[A-Z2-7]{55}\b/);
    var destination = destMatch ? destMatch[0] : (opts.destination || null);
    if (destination && !isAddress(destination)) { errors.push("destination is not a valid G... account"); destination = null; }
    var work = raw.replace(/\bG[A-Z2-7]{55}\b/g, " ").replace(/\s+/g, " ").trim();
    var asset = /\busdc\b/i.test(work) ? "USDC" : "XLM";
    var network = /\bmainnet\b/i.test(work) ? "mainnet" : "testnet";
    if (network === "mainnet") warnings.push("mainnet receipts are read-only here: status/verify only, no signing path");
    // expiry phrases (EN + ID), relative to opts.nowMs for deterministic tests
    var now = opts.nowMs == null ? Date.now() : opts.nowMs;
    var expiresAt = null, expiryLabel = null;
    var dayMatch = work.match(/\b(?:in|dalam)\s+(\d{1,3})\s*(?:days?|hari)\b/i) || work.match(/\b(\d{1,3})\s*(?:days?|hari)\s+(?:from now|lagi)\b/i);
    if (/\b(tomorrow|besok)\b/i.test(work)) { expiresAt = new Date(now + 86400000).toISOString(); expiryLabel = "tomorrow"; }
    else if (dayMatch) { var d = Number(dayMatch[1]); if (d >= 1 && d <= 365) { expiresAt = new Date(now + d * 86400000).toISOString(); expiryLabel = "in " + d + " days"; } }
    else if (/\b(next week|minggu depan)\b/i.test(work)) { expiresAt = new Date(now + 7 * 86400000).toISOString(); expiryLabel = "next week"; }
    // total: first "<amount> XLM|USDC" (comma decimal accepted for ID input)
    var totalMatch = work.match(/(\d+(?:[.,]\d{1,7})?)\s*(?:xlm|usdc)\b/i);
    var totalStroops = totalMatch ? xlmToStroops(totalMatch[1].replace(",", ".")) : null;
    if (!totalMatch) errors.push("no total found — include an amount like '10 XLM' or '25 USDC'");
    else if (totalStroops == null) errors.push("total '" + totalMatch[1] + "' is not a valid positive amount (max 7 decimals)");
    // people segment: after split/bagi/for/antara/with, else after the total
    var seg = work;
    var marker = work.match(/\b(?:split|divided?|bagi|dibagi|for|untuk|antara|between|with|bersama)\b\s*:?\s*(.+)$/i);
    if (marker) seg = marker[1];
    else if (totalMatch) seg = work.slice(work.indexOf(totalMatch[0]) + totalMatch[0].length);
    seg = seg.replace(/\b(?:due|expires?|deadline|jatuh tempo|tomorrow|besok|next week|minggu depan|in \d+ (?:days?|hari)|dalam \d+ (?:days?|hari)|\d+ (?:days?|hari) (?:from now|lagi)|mainnet|testnet)\b/gi, " ")
      .replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");

    // percent shares: "Ana 60%, Ben 40%" (EN/ID, decimals ok, must sum 100)
    var pctParts = [], pm, pctRe = /([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*(?: [A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*)?)\s+(\d+(?:[.,]\d{1,2})?)\s*%/g;
    while ((pm = pctRe.exec(seg)) !== null)
      pctParts.push({ name: pm[1].trim().replace(/^(?:and|dan)\s+/i, ""), percent: pm[2] });
    // custom shares: "Ana 60, Ben 40" (amounts without asset word)
    var custom = [], cm, customRe = /([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*(?: [A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*)?)\s+(\d+(?:[.,]\d{1,7})?)(?=\s*(?:,|;|\band\b|\bdan\b|$))/gi;
    var segNoAsset = seg.replace(/\b(?:xlm|usdc)\b/gi, " ");
    while ((cm = customRe.exec(segNoAsset)) !== null) {
      var nm = cm[1].trim().replace(/^(?:and|dan)\s+/i, "");
      if (/^(?:in|dalam|due|total)$/i.test(nm)) continue;
      custom.push({ name: nm, shareStroops: xlmToStroops(cm[2].replace(",", ".")) });
    }
    var participants = [], mode = "equal";
    if (pctParts.length >= 2 && totalStroops != null) {
      var pctShares = splitPercent(totalStroops, pctParts.map(function (x) { return x.percent; }));
      if (!pctShares) errors.push("percent shares must each be >0 and sum to exactly 100% — nothing was created");
      else { mode = "percent";
        participants = pctParts.map(function (x, i) { return { name: x.name, shareStroops: pctShares[i], percent: Number(x.percent.replace(",", ".")) }; }); }
    } else if (custom.length >= 2 && custom.every(function (c) { return c.shareStroops != null; })) {
      mode = "custom";
      participants = custom.map(function (c) { return { name: c.name, shareStroops: c.shareStroops.toString() }; });
      var sum = custom.reduce(function (a, c) { return a + c.shareStroops; }, 0n);
      if (totalStroops != null && sum !== totalStroops)
        errors.push("custom shares sum to " + stroopsToXlm(sum) + " " + asset + ", not the total " + stroopsToXlm(totalStroops) + " — fix one of them, nothing was created");
    } else {
      var names = segNoAsset.split(/\s*(?:,|;|\band\b|\bdan\b|&|\+)\s*/i)
        .flatMap(function (part) { return part.trim().split(/\s+/); })
        .map(function (n) { return n.replace(/[^A-Za-zÀ-ÿ'’.-]/g, ""); })
        .filter(function (n) { return n.length >= 2 && !/^(?:xlm|usdc|split|bagi|the|a|an)$/i.test(n); });
      // de-dupe preserving order; a repeated name is almost always a typo
      var seen = {}, uniq = [];
      names.forEach(function (n) { var k = n.toLowerCase(); if (!seen[k]) { seen[k] = 1; uniq.push(n); } else warnings.push("duplicate name '" + n + "' kept once — rename if they are two people"); });
      if (uniq.length && totalStroops != null) {
        var shares = splitEqual(totalStroops, uniq.length);
        if (!shares) errors.push("participant count must be 1-64");
        else participants = uniq.map(function (n, i) { return { name: n, shareStroops: shares[i] }; });
      } else if (!uniq.length) errors.push("no participants found — name them, e.g. 'split Ana, Ben, Citra'");
    }
    if (participants.length > 64) errors.push("at most 64 participants per bill");
    // title: text before the total, minus command verbs
    var title = totalMatch ? work.slice(0, work.indexOf(totalMatch[0])).trim() : "";
    title = title.replace(/^(?:please\s+)?(?:create|make|split|buatkan|buat|bagi)\s+(?:a\s+)?(?:bill\s+for\s+|tagihan\s+)?/i, "")
      .replace(/\s+(?:for|untuk)$/i, "").replace(/[:,-]+$/, "").trim();
    if (!title) { title = asset + " split bill"; warnings.push("no title found — using '" + title + "', edit before creating"); }
    if (title.length > 120) title = title.slice(0, 120);
    return { ok: errors.length === 0, errors: errors, warnings: warnings,
      confirmBeforeCreate: true, createsNothing: true,
      title: title, asset: asset, network: network, mode: mode,
      totalStroops: totalStroops == null ? null : totalStroops.toString(),
      total: totalStroops == null ? null : stroopsToXlm(totalStroops),
      participants: participants.map(function (x) { var o = { name: x.name, shareStroops: x.shareStroops, share: stroopsToXlm(x.shareStroops) }; if (x.percent != null) o.percent = x.percent; return o; }),
      destination: destination, needsDestination: !destination,
      expiresAt: expiresAt, expiryLabel: expiryLabel,
      note: "Deterministic local parse (EN/ID) — review this preview; no link exists until you confirm." };
  }
  // ---- accounting CSV: RFC 4180 + spreadsheet formula-injection guard ----
  function csvCell(v) {
    var s = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function receiptCsv(receipt, status) {
    var info = assetInfo(receipt);
    var rows = [["bill_title","network","asset","issuer","destination","participant_index","participant","share","share_stroops","paid","paid_stroops","remaining","over","status","tx_hash","ledger","tx_amount","late"]];
    var byIndex = {};
    (status && status.countedPayments || []).forEach(function (pay) {
      (byIndex[pay.participantIndex] = byIndex[pay.participantIndex] || []).push(pay);
    });
    receipt.participants.forEach(function (p, i) {
      var st = status && status.participants ? status.participants[i] : null;
      var base = [receipt.title, networkOf(receipt), info.code, info.issuer || "", receipt.destination, i, p.name,
        stroopsToXlm(p.shareStroops), p.shareStroops,
        st ? stroopsToXlm(st.paidStroops) : "", st ? st.paidStroops : "",
        st ? stroopsToXlm(st.remainingStroops) : "", st ? stroopsToXlm(st.overStroops) : "",
        st ? st.status : "unknown"];
      var pays = byIndex[i] || [];
      if (!pays.length) rows.push(base.concat(["", "", "", ""]));
      else pays.forEach(function (pay) {
        rows.push(base.concat([pay.txHash, pay.ledger == null ? "" : pay.ledger,
          stroopsToXlm(pay.amountStroops), pay.late ? "true" : "false"]));
      });
    });
    return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n") + "\r\n";
  }
  // Which pay actions a share card may offer: a settled share must never
  // invite another payment (premium-state rule, tested).
  function shareCardState(statusParticipant, receipt) {
    if (receipt && receipt.voidedAt) return { showPay: false, label: "voided", note: "This bill was voided — counted payments are refundable below, do not pay." };
    if (!statusParticipant) return { showPay: true, label: "loading", note: "" };
    var remaining = BigInt(statusParticipant.remainingStroops || "0");
    if (remaining <= 0n) return { showPay: false, label: statusParticipant.status,
      note: statusParticipant.status === "overpaid" ? "Overpaid — excess is refundable below. No further payment needed." : "Settled — no further payment needed." };
    return { showPay: true, label: statusParticipant.status, note: "" };
  }


  // ---- iter11: percent splits, recurring series, payout plan, live badge ----
  // Percent shares in basis points (2 decimals), largest-remainder exact:
  // shares always sum to the total stroop-for-stroop, ties break by order.
  function percentToBps(v) {
    var t = String(v == null ? "" : v).trim().replace(",", ".").replace(/%$/, "");
    if (!/^\d+(?:\.\d{1,2})?$/.test(t)) return null;
    var p = t.split(".");
    var bps = Number(p[0]) * 100 + Number((p[1] || "").padEnd(2, "0"));
    return bps > 0 && bps <= 10000 ? bps : null;
  }
  function splitPercent(totalStroops, percents) {
    var total;
    try { total = BigInt(totalStroops); } catch (e) { return null; }
    if (!Array.isArray(percents) || percents.length < 1 || percents.length > 64) return null;
    if (total <= 0n || total > MAX_STROOPS) return null;
    var bps = percents.map(percentToBps);
    if (bps.some(function (b) { return b == null; })) return null;
    if (bps.reduce(function (a, b) { return a + b; }, 0) !== 10000) return null;
    var floors = bps.map(function (b) { return total * BigInt(b) / 10000n; });
    var rems = bps.map(function (b, i) { return { i: i, r: total * BigInt(b) % 10000n }; });
    var left = total - floors.reduce(function (a, b) { return a + b; }, 0n);
    rems.sort(function (a, b) { return a.r === b.r ? a.i - b.i : (a.r > b.r ? -1 : 1); });
    for (var k = 0; left > 0n; k++, left--) floors[rems[k % rems.length].i] += 1n;
    if (floors.some(function (f) { return f <= 0n; })) return null;
    return floors.map(function (f) { return f.toString(); });
  }
  // Recurring series: N stateless receipts from one template. Each period
  // gets its own nonce suffix + created/expiry offset, so memos never
  // collide across periods and period 2 cannot be paid with period 1's memo.
  function recurringSeries(receipt, opts) {
    opts = opts || {};
    var count = opts.count == null ? 3 : Number(opts.count);
    var intervalDays = opts.intervalDays == null ? 30 : Number(opts.intervalDays);
    if (!Number.isInteger(count) || count < 1 || count > 24) return null;
    if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 366) return null;
    var base = normalizeReceipt(receipt);
    if (base.voidedAt) return null;
    var created = Date.parse(base.createdAt) || Date.now();
    var out = [];
    for (var i = 0; i < count; i++) {
      var r = JSON.parse(JSON.stringify(base));
      r.title = (base.title + " #" + (i + 1)).slice(0, 120);
      r.nonce = (base.nonce + (i + 1).toString(16).padStart(4, "0")).slice(0, 64);
      r.createdAt = new Date(created + i * intervalDays * 86400000).toISOString();
      r.expiresAt = base.expiresAt
        ? new Date(Date.parse(base.expiresAt) + i * intervalDays * 86400000).toISOString() : null;
      if (validateReceipt(r).length) return null;
      out.push({ period: i + 1, receipt: normalizeReceipt(r) });
    }
    return out;
  }
  // Payout plan: once collected, split the settled amount OUT to recipients
  // by percent (unsigned ops only — collector signs; excess refunds stay
  // separate so overpayment is never silently paid out as revenue).
  function payoutPlan(receipt, status, recipients) {
    if (!Array.isArray(recipients) || recipients.length < 1 || recipients.length > 20) return null;
    for (var i = 0; i < recipients.length; i++)
      if (!recipients[i] || !isAddress(recipients[i].address)) return null;
    var total = BigInt(receipt.totalStroops);
    var paid = status && status.totalPaidStroops != null ? BigInt(status.totalPaidStroops) : 0n;
    var distributable = paid < total ? paid : total;
    var excess = paid > total ? paid - total : 0n;
    var shares = distributable > 0n
      ? splitPercent(distributable, recipients.map(function (x) { return x.percent; })) : null;
    if (distributable > 0n && !shares) return null;
    var info = assetInfo(receipt);
    return { asset: info.code, issuer: info.issuer, network: networkOf(receipt),
      source: receipt.destination, settled: paid >= total, exact: paid === total,
      distributableStroops: distributable.toString(), distributable: stroopsToXlm(distributable),
      excessStroops: excess.toString(), excess: stroopsToXlm(excess),
      excessNote: excess > 0n ? "Excess is refundable to overpayers (refund plan), never part of payout." : null,
      operations: recipients.map(function (x, j) {
        return { name: String(x.name || ("Recipient " + (j + 1))).slice(0, 40),
          address: x.address, percent: Number(String(x.percent).replace(",", ".").replace(/%$/, "")),
          amountStroops: shares ? shares[j] : "0", amount: shares ? stroopsToXlm(shares[j]) : "0" };
      }),
      unsigned: true, note: "Unsigned plan — the collector reviews and signs; this app never signs a payout." };
  }
  function xmlEscape(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  // Live status badge (SVG) for README/website embeds: recomputed from
  // Horizon at request time by the server; the badge itself stores nothing.
  function badgeSvg(receipt, status) {
    var total = BigInt(receipt.totalStroops);
    var paid = status && status.totalPaidStroops != null ? BigInt(status.totalPaidStroops) : 0n;
    var pct = total > 0n ? Number(paid * 10000n / total) / 100 : 0;
    var label = receipt.voidedAt ? "voided" : paid >= total ? "settled " + stroopsToXlm(total) + " " + assetInfo(receipt).code
      : stroopsToXlm(paid) + " / " + stroopsToXlm(total) + " " + assetInfo(receipt).code + " (" + pct + "%)";
    var color = receipt.voidedAt ? "#b91c1c" : paid >= total ? "#059669" : paid > 0n ? "#7c5cff" : "#64748b";
    var left = "orbit receipt", w = 118 + Math.max(90, label.length * 7);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="28" role="img" aria-label="' +
      xmlEscape(left + ": " + label) + '"><rect width="' + w + '" height="28" rx="6" fill="#0b1020"/>' +
      '<circle cx="15" cy="14" r="5" fill="' + color + '"/>' +
      '<text x="27" y="18" font-family="Verdana,sans-serif" font-size="11" fill="#a5b4fc">' + xmlEscape(left) + '</text>' +
      '<text x="118" y="18" font-family="Verdana,sans-serif" font-size="11" font-weight="bold" fill="#f8fafc">' +
      xmlEscape(label) + '</text></svg>';
  }
  function embedSnippet(origin, token) {
    var base = String(origin || "").replace(/\/?$/, "/");
    return { markdown: "[![Orbit Receipt](" + base + "api/badge.svg?r=" + token + ")](" + base + "?r=" + token + ")",
      html: '<a href="' + base + "?r=" + token + '"><img alt="Orbit Receipt status" src="' + base + "api/badge.svg?r=" + token + '"></a>' };
  }


  return {
    MAX_STROOPS: MAX_STROOPS, ASSETS: ASSETS, USDC_ISSUERS: USDC_ISSUERS, NETWORKS: NETWORKS,
    networkOf: networkOf, networkInfo: networkInfo, assetInfo: assetInfo,
    xlmToStroops: xlmToStroops, stroopsToXlm: stroopsToXlm,
    splitEqual: splitEqual, isAddress: isAddress, validateReceipt: validateReceipt,
    normalizeReceipt: normalizeReceipt, canonical: canonical,
    participantMemoInput: participantMemoInput, receiptMemoInput: receiptMemoInput,
    encodeToken: encodeToken, decodeToken: decodeToken, sep7Uri: sep7Uri, sep7Payment: sep7Payment,
    matchPayments: matchPayments, classifyTx: classifyTx,
    voidReceipt: voidReceipt, refundPlan: refundPlan, refundMemoInput: refundMemoInput,
    expectedVoidSigner: expectedVoidSigner, voidSigningMessage: voidSigningMessage,
    attachVoidSignature: attachVoidSignature, voidAuth: voidAuth,
    PRICE_IDS: PRICE_IDS, priceUrl: priceUrl, parsePrice: parsePrice,
    formatFiat: formatFiat, fiatLine: fiatLine,
    SCAN_MAX: SCAN_MAX, memoHexFromBase64: memoHexFromBase64,
    paymentFromHorizon: paymentFromHorizon, scanShouldStop: scanShouldStop,
    reminderPlan: reminderPlan, icsEvent: icsEvent, walletPayPlan: walletPayPlan,
    expiryState: expiryState, shareMessage: shareMessage, reminderMessage: reminderMessage,
    ESCROW_RPC: ESCROW_RPC, escrowMuxId: escrowMuxId, escrowMuxDecode: escrowMuxDecode,
    isContractId: isContractId, escrowPlan: escrowPlan, excessRefunds: excessRefunds,
    scanCursorFromNext: scanCursorFromNext, isScanCursor: isScanCursor,
    CIRCLE_FAUCET: CIRCLE_FAUCET, STELLAR_LAB_FUND: STELLAR_LAB_FUND,
    usdcDemoPlan: usdcDemoPlan, escrowStatusView: escrowStatusView,
    isEventCursor: isEventCursor, bareClaimPlan: bareClaimPlan, reconcileView: reconcileView,
    bareEvidenceInput: bareEvidenceInput, recoverBarePlan: recoverBarePlan,
    eventRetentionPlan: eventRetentionPlan,
    webhookEvent: webhookEvent, webhookIdempotencyInput: webhookIdempotencyInput,
    webhookSigningPayload: webhookSigningPayload, parseWebhookSignature: parseWebhookSignature,
    webhookRetryPlan: webhookRetryPlan, webhookUrlPolicy: webhookUrlPolicy,
    parseBillRequest: parseBillRequest, receiptCsv: receiptCsv, csvCell: csvCell, shareCardState: shareCardState,
    percentToBps: percentToBps, splitPercent: splitPercent, recurringSeries: recurringSeries,
    payoutPlan: payoutPlan, badgeSvg: badgeSvg, embedSnippet: embedSnippet, xmlEscape: xmlEscape,
  };
});
