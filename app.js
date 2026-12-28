// Orbit Receipt browser app — fully static. Creates receipts locally,
// reads settlement from Horizon directly, and can pay a share with a
// throwaway Friendbot-funded testnet demo payer (keys stay in page memory).
(function () {
  "use strict";
  var core = window.OrbitCore;
  var HORIZON = "https://horizon-testnet.stellar.org"; // default; per-receipt network wins
  var LANG = (function () { try { return localStorage.getItem("orbit-lang") || (navigator.language || "en").slice(0, 2); } catch (e) { return "en"; } })();
  if (LANG !== "id") LANG = "en";
  var STR = {
    en: { create: "Create a split bill", demo: "Try the 60-second demo bill", verify: "Verify a transaction",
      receipt: "Receipt", how: "How verification works", testnet: "Stellar testnet", mainnetRo: "Mainnet · read-only",
      voided: "VOIDED — do not pay", voidBtn: "Void this receipt…", shareBtn: "Share bill summary",
      copyReminder: "Copy reminder", refundTitle: "Refund plan (collector signs, no escrow)",
      offline: "You are offline — the shell is cached, but settlement status needs Horizon and is never cached.",
      expired: "expired", closing: "closing soon", remaining: "remaining" },
    id: { create: "Buat patungan", demo: "Coba demo 60 detik", verify: "Verifikasi transaksi",
      receipt: "Kuitansi", how: "Cara verifikasi bekerja", testnet: "Stellar testnet", mainnetRo: "Mainnet · hanya-baca",
      voided: "DIBATALKAN — jangan bayar", voidBtn: "Batalkan kuitansi ini…", shareBtn: "Bagikan ringkasan tagihan",
      copyReminder: "Salin pengingat", refundTitle: "Rencana refund (penagih menandatangani, tanpa escrow)",
      offline: "Kamu offline — tampilan tersimpan, tetapi status pelunasan butuh Horizon dan tidak pernah di-cache.",
      expired: "lewat tenggat", closing: "segera berakhir", remaining: "tersisa" },
  };
  function t(k) { return (STR[LANG] && STR[LANG][k]) || STR.en[k] || k; }
  function applyLang() {
    document.documentElement.lang = LANG === "id" ? "id" : "en";
    document.querySelectorAll("[data-i18n]").forEach(function (el) { el.textContent = t(el.dataset.i18n); });
    var btn = $("lang-toggle"); if (btn) btn.textContent = LANG === "id" ? "EN" : "ID";
    try { localStorage.setItem("orbit-lang", LANG); } catch (e) {}
  }
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var state = { receipt: null, token: null, memos: null, status: null, poll: null, demoDest: null, demoDestKey: null, refundSep7: [], wallet: null, price: null, scanCache: null, escrow: { contractId: null, billId: null, status: null, note: "" } };

  function sha256Hex(text) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function (buf) {
      return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    });
  }
  function memosFor(receipt) {
    return Promise.all([sha256Hex(core.receiptMemoInput(receipt))].concat(
      receipt.participants.map(function (_, i) { return sha256Hex(core.participantMemoInput(receipt, i)); })
    )).then(function (all) { return { receiptMemo: all[0], participantMemos: all.slice(1) }; });
  }
  function loadScript(src, integrity) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script"); s.src = src;
      if (integrity) { s.integrity = integrity; s.crossOrigin = "anonymous"; }
      s.onload = resolve; s.onerror = function () { reject(new Error("could not load " + src)); };
      document.head.appendChild(s);
    });
  }
  var sdkPromise = null;
  function loadSdk() {
    if (window.StellarSdk) return Promise.resolve(window.StellarSdk);
    if (!sdkPromise) sdkPromise = loadScript("https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@17.5.0/dist/stellar-sdk.min.js", "sha384-aNdKfB2RHoGc/Ywyjf+Uuen9CehQ/YPSLNiD8kYm1EyaTmGwXOwKeou7PYdo1rqm")
      .then(function () { return window.StellarSdk; });
    return sdkPromise;
  }
  var freighterPromise = null;
  function loadFreighter() {
    if (window.freighterApi) return Promise.resolve(window.freighterApi);
    if (!freighterPromise) freighterPromise = loadScript(
      "https://cdn.jsdelivr.net/npm/@stellar/freighter-api@6.0.1/build/index.min.js",
      "sha384-PBwq0JVfqy16Z6jvKJPx93jpStXbwF2oWvsRTODkvE/3hOX5zmLvAuMiKgAaxe2b")
      .then(function () {
        if (!window.freighterApi) throw new Error("Freighter API did not initialise");
        return window.freighterApi;
      });
    return freighterPromise;
  }
  function freighterError(r, fallback) {
    if (r && r.error) return new Error((r.error.message || r.error) + "");
    return new Error(fallback);
  }
  // Connect only ever reads the public address; keys never leave Freighter.
  function connectWallet() {
    return loadFreighter().then(function (api) {
      return api.isConnected().then(function (c) {
        if (c.error || !c.isConnected)
          throw new Error("Freighter extension not detected — install Freighter or pay by SEP-7 QR instead.");
        return api.requestAccess();
      }).then(function (access) {
        if (access.error || !access.address) throw freighterError(access, "Freighter access was declined.");
        return api.getNetworkDetails().then(function (net) {
          state.wallet = { address: access.address,
            networkPassphrase: net && net.networkPassphrase, network: net && net.network };
          var note = $("wallet-note");
          if (note) note.textContent = "Freighter connected: " + access.address.slice(0, 8) + "…" +
            access.address.slice(-4) + " (" + (state.wallet.network || "network unknown") + "). " +
            "This page never sees your secret key.";
          var btn = $("wallet-btn"); if (btn) btn.textContent = "Freighter connected ✓";
          return state.wallet;
        });
      });
    });
  }
  function requireWalletNetwork(receipt) {
    var want = core.networkInfo(receipt).passphrase;
    if (!state.wallet) throw new Error("Connect Freighter first.");
    if (state.wallet.networkPassphrase && state.wallet.networkPassphrase !== want)
      throw new Error("Freighter is on a different network (" + (state.wallet.network || "?") +
        ") than this receipt (" + core.networkOf(receipt) + ") — switch Freighter network and reconnect.");
  }
  var qrPromise = null;
  function drawQr(el, text) {
    var render = function () {
      try { el.innerHTML = ""; new window.QRCode(el, { text: text, width: 148, height: 148, correctLevel: window.QRCode.CorrectLevel.M }); }
      catch (e) { el.textContent = "QR unavailable — use the wallet link below."; }
    };
    if (window.QRCode) return render();
    if (!qrPromise) qrPromise = loadScript("https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js", "sha512-CNgIRecGo7nphbeZ04Sc13ka07paqdeTu0WR1IM4kNcpmBAUSHSQX0FslNhTDadL4O5SAGapGt4FodqL8My0mA==");
    qrPromise.then(render).catch(function () { el.textContent = "QR unavailable offline — use the wallet link below."; });
  }
  function copyText(text, btn) {
    var done = function () { var old = btn.textContent; btn.textContent = "Copied"; setTimeout(function () { btn.textContent = old; }, 1400); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
    else { var ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); } catch (e) {} ta.remove(); done(); }
  }

  // ---------- create form ----------
  function personRow(name, share) {
    var div = document.createElement("div"); div.className = "person";
    div.innerHTML = '<div><label>Name</label><input class="p-name" maxlength="40" aria-label="Participant name" value="' + esc(name || "") + '"></div>' +
      '<div><label>Stellar address (optional)</label><input class="p-addr mono" aria-label="Participant Stellar address (optional)" placeholder="G..."></div>' +
      '<div class="p-share-wrap" style="display:none"><label>Share (XLM)</label><input class="p-share" inputmode="decimal" aria-label="Participant share amount" value="' + esc(share || "") + '"></div>' +
      '<button type="button" class="icon-btn p-remove" aria-label="Remove person">×</button>';
    div.querySelector(".p-remove").onclick = function () { div.remove(); syncMode(); };
    return div;
  }
  function syncMode() {
    var mode = $("f-mode").value;
    document.querySelectorAll(".p-share-wrap").forEach(function (el) {
      el.style.display = mode === "equal" ? "none" : "";
      var lab = el.querySelector("label");
      if (lab) lab.textContent = mode === "percent" ? "Share (%)" : "Share (XLM)";
    });
  }
  ["Ana", "Ben", "Citra", "Dimas"].forEach(function (n) { $("people").appendChild(personRow(n)); });
  $("add-person").onclick = function () { $("people").appendChild(personRow("")); syncMode(); };
  $("f-mode").onchange = syncMode;

  $("demo-dest-btn").onclick = function () {
    if ($("f-network") && $("f-network").value === "mainnet") {
      $("demo-dest-note").textContent = "Mainnet is read-only here: paste your own mainnet destination; this page never creates or funds mainnet accounts.";
      return;
    }
    var btn = this; btn.disabled = true; $("demo-dest-note").textContent = "Funding a fresh testnet account…";
    loadSdk().then(function (Sdk) {
      var kp = Sdk.Keypair.random();
      return fetch("https://friendbot.stellar.org?addr=" + encodeURIComponent(kp.publicKey()))
        .then(function (r) { if (!r.ok) throw new Error("Friendbot returned " + r.status); return kp; });
    }).then(function (kp) {
      state.demoDest = kp.publicKey(); state.demoDestKey = kp;
      $("f-destination").value = kp.publicKey();
      if ($("f-organizer") && !$("f-organizer").value) $("f-organizer").value = kp.publicKey();
      $("demo-dest-note").textContent = "Ready — throwaway testnet destination (key in page memory only, can sign a demo void), no real funds.";
    }).catch(function (e) { $("demo-dest-note").textContent = "Failed: " + e.message; })
      .finally(function () { btn.disabled = false; });
  };

  function buildReceiptFromForm() {
    var rows = Array.from(document.querySelectorAll("#people .person"));
    var people = rows.map(function (row) { return {
      name: row.querySelector(".p-name").value.trim(),
      address: row.querySelector(".p-addr").value.trim() || undefined,
      shareXlm: row.querySelector(".p-share").value.trim(),
    }; });
    if (!people.length) throw new Error("Add at least one participant.");
    var total = core.xlmToStroops($("f-total").value);
    var shares;
    if ($("f-mode").value === "percent") {
      if (total == null) throw new Error("Total must be a positive XLM amount (max 7 decimals).");
      shares = (core.splitPercent(total, people.map(function (p) { return p.shareXlm; })) || []).map(BigInt);
      if (!shares.length) throw new Error("Percent shares must each be >0 and sum to exactly 100.");
    } else if ($("f-mode").value === "custom") {
      shares = people.map(function (p) { return core.xlmToStroops(p.shareXlm); });
      if (shares.some(function (s) { return s == null; })) throw new Error("Every custom share must be a positive XLM amount (max 7 decimals).");
      var sum = shares.reduce(function (a, b) { return a + b; }, 0n);
      if (total == null) total = sum;
      if (sum !== total) throw new Error("Custom shares sum to " + core.stroopsToXlm(sum) + " XLM but total is " + core.stroopsToXlm(total) + " XLM.");
    } else {
      if (total == null) throw new Error("Total must be a positive XLM amount (max 7 decimals).");
      shares = (core.splitEqual(total, people.length) || []).map(BigInt);
    }
    var expiry = $("f-expiry").value ? new Date($("f-expiry").value).toISOString() : null;
    var receipt = core.normalizeReceipt({
      v: 2, title: $("f-title").value, totalStroops: total.toString(),
      destination: $("f-destination").value.trim(), asset: $("f-asset").value,
      participants: people.map(function (p, i) { return { name: p.name, address: p.address, shareStroops: shares[i].toString() }; }),
      nonce: Array.from(crypto.getRandomValues(new Uint8Array(8))).map(function (b) { return b.toString(16).padStart(2, "0"); }).join(""),
      createdAt: new Date().toISOString(), expiresAt: expiry,
      network: ($("f-network") && $("f-network").value) || "testnet",
      organizer: ($("f-organizer") && $("f-organizer").value.trim()) || undefined,
    });
    var errors = core.validateReceipt(receipt);
    if (errors.length) throw new Error(errors.join("; "));
    return receipt;
  }

  $("create-form").addEventListener("submit", function (ev) {
    ev.preventDefault(); $("create-error").textContent = "";
    var receipt;
    try { receipt = buildReceiptFromForm(); } catch (e) { $("create-error").textContent = e.message; return; }
    memosFor(receipt).then(function (memos) {
      var token = core.encodeToken(receipt, memos.receiptMemo);
      showReceipt(receipt, token, memos, true);
      var url = location.origin + location.pathname + "?r=" + token;
      var box = $("create-result");
      box.className = "result show";
      box.innerHTML = "<h3>Receipt link ready — this link <em>is</em> the bill</h3>" +
        '<div class="share-line"><input class="mono" readonly value="' + esc(url) + '"><button class="btn btn-ghost btn-small" id="copy-share" type="button">Copy link</button></div>' +
        '<p class="note">Share it with the group. Each person opens it, pays their share by QR or demo payer, and the receipt below updates from Horizon. <a href="#receipt-panel">Jump to receipt ↓</a></p>';
      $("copy-share").onclick = function () { copyText(url, this); };
      history.replaceState(null, "", "?r=" + token);
    });
  });

  $("demo-bill-btn").onclick = function () {
    var btn = this; btn.disabled = true; btn.textContent = "Preparing demo destination…";
    loadSdk().then(function (Sdk) {
      var kp = Sdk.Keypair.random();
      state.demoDestKey = kp;
      return fetch("https://friendbot.stellar.org?addr=" + encodeURIComponent(kp.publicKey()))
        .then(function (r) { if (!r.ok) throw new Error("Friendbot returned " + r.status); return kp.publicKey(); });
    }).then(function (dest) {
      $("f-title").value = "Team dinner (demo)"; $("f-total").value = "10";
      $("f-destination").value = dest;
      if ($("f-organizer")) $("f-organizer").value = dest;
      $("f-mode").value = "equal"; syncMode();
      $("create-form").requestSubmit();
      document.getElementById("receipt-panel").scrollIntoView({ behavior: "smooth" });
    }).catch(function (e) { $("create-error").textContent = "Demo setup failed: " + e.message; })
      .finally(function () { btn.disabled = false; btn.textContent = "Try the 60-second demo bill"; });
  };


  // ---------- bill assistant: preview first, confirm fills the form ----------
  function renderAssistant() {
    var plan = core.parseBillRequest($("f-assistant").value,
      { destination: $("f-destination").value.trim() || undefined });
    var box = $("assistant-result");
    if (!plan.ok) {
      box.innerHTML = '<p class="note err" role="alert">' + plan.errors.map(esc).join("<br>") + "</p>" +
        (plan.warnings.length ? '<p class="note">' + plan.warnings.map(esc).join("<br>") + "</p>" : "");
      return;
    }
    box.innerHTML = '<div class="result show"><h3>' + esc(plan.title) + " — " + esc(plan.total) + " " + plan.asset +
      (plan.network === "mainnet" ? " · mainnet read-only" : " · testnet") +
      (plan.expiryLabel ? " · due " + esc(plan.expiryLabel) : "") + "</h3>" +
      plan.participants.map(function (x) {
        return '<div class="r-row" style="color:var(--muted)"><span>' + esc(x.name) +
          (x.percent != null ? " · " + x.percent + "%" : "") + "</span><strong>" +
          esc(x.share) + " " + plan.asset + "</strong></div>";
      }).join("") +
      (plan.warnings.length ? '<p class="note">' + plan.warnings.map(esc).join("<br>") + "</p>" : "") +
      '<p class="note">' + (plan.needsDestination
        ? "No destination yet — confirm fills the form, then generate a funded testnet destination or paste your G... account."
        : "Destination from the form will collect.") + " Nothing exists until you create the link.</p>" +
      '<p style="margin-top:10px"><button class="btn btn-primary btn-small" type="button" id="assistant-confirm">Confirm — fill the form</button></p></div>';
    $("assistant-confirm").onclick = function () {
      $("f-title").value = plan.title; $("f-total").value = plan.total;
      $("f-asset").value = plan.asset; $("f-network").value = plan.network;
      $("f-mode").value = plan.mode; syncMode();
      var people = $("people"); people.innerHTML = "";
      plan.participants.forEach(function (x) { people.appendChild(personRow(x.name, plan.mode === "percent" ? String(x.percent) : x.share)); });
      syncMode();
      if (plan.expiresAt) {
        var d = new Date(plan.expiresAt);
        $("f-expiry").value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      }
      if (plan.destination) $("f-destination").value = plan.destination;
      $("create-error").textContent = "";
      ($("f-destination").value ? $("create-btn") : $("demo-dest-btn")).focus();
      $("assistant-note").textContent = "Form filled from your sentence — review every field, then Create receipt link.";
    };
  }
  if ($("assistant-btn")) $("assistant-btn").onclick = renderAssistant;
  if ($("assistant-example")) $("assistant-example").onclick = function () {
    $("f-assistant").value = "Makan malam 10 XLM bagi Ana, Ben, Citra, Dimas besok";
    renderAssistant();
  };
  if ($("diagnostics-btn")) $("diagnostics-btn").onclick = function () {
    var btn = this, note = $("diagnostics-result");
    btn.disabled = true; note.textContent = "Checking Horizon (testnet + mainnet read) and Soroban RPC…";
    var viaApi = fetch("api/diagnostics").then(function (r) { if (!r.ok) throw new Error("api"); return r.json(); });
    var direct = function () {
      var one = function (name, url, opts) {
        var t0 = Date.now();
        return fetch(url, opts).then(function (r) {
          return { name: name, ok: r.ok, status: r.status, latencyMs: Date.now() - t0 };
        }).catch(function (e) { return { name: name, ok: false, error: e.message, latencyMs: Date.now() - t0 }; });
      };
      return Promise.all([
        one("horizon-testnet", "https://horizon-testnet.stellar.org/"),
        one("horizon-mainnet-readonly", "https://horizon.stellar.org/"),
        one("soroban-testnet-rpc", core.ESCROW_RPC, { method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }) }),
      ]).then(function (checks) { return { ok: checks.every(function (c) { return c.ok; }), checks: checks }; });
    };
    viaApi.catch(direct).then(function (d) {
      note.innerHTML = d.checks.map(function (c) {
        return (c.ok ? '<span class="ok">✓ ' : '<span class="err">✗ ') + esc(c.name) + "</span> " +
          (c.ok ? c.latencyMs + " ms" + (c.ledger ? " · ledger " + c.ledger : "") +
            (c.latestLedger ? " · ledger " + c.latestLedger : "")
            : esc(c.error || ("HTTP " + c.status)));
      }).join(" &nbsp;·&nbsp; ") +
        '<br>Settlement truth is Horizon/RPC; this only reports reachability + latency.';
    }).finally(function () { btn.disabled = false; });
  };

  // ---------- receipt view + Horizon status ----------
  function horizonBase() { return state.receipt ? core.networkInfo(state.receipt).horizon : HORIZON; }
  function horizonJson(path, base) {
    return fetch((base || horizonBase()) + path, { headers: { Accept: "application/json" } }).then(function (r) {
      if (r.status === 404) { var e = new Error("not found"); e.status = 404; throw e; }
      if (!r.ok) throw new Error("Horizon returned " + r.status);
      return r.json();
    });
  }
  function memoHexOf(tx) {
    if (tx.memo_type !== "hash" || !tx.memo) return null;
    var bin = atob(tx.memo), hex = "";
    for (var i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, "0");
    return hex;
  }
  function paymentsInTx(tx) {
    return horizonJson("/transactions/" + tx.hash + "/operations?limit=200").then(function (ops) {
      return (ops._embedded.records || []).flatMap(function (o) {
        if (o.type === "payment") return [{ txHash: tx.hash, opId: o.id, type: o.type, from: o.from, to: o.to,
          amountStroops: String(core.xlmToStroops(o.amount) || 0n),
          asset: o.asset_type === "native" ? "native" : o.asset_code + ":" + o.asset_issuer,
          memoHex: memoHexOf(tx), successful: tx.successful, createdAt: tx.created_at, ledger: tx.ledger }];
        if (o.type === "create_account") return [{ txHash: tx.hash, opId: o.id, type: o.type, from: o.funder, to: o.account,
          amountStroops: String(core.xlmToStroops(o.starting_balance) || 0n), asset: "native",
          memoHex: memoHexOf(tx), successful: tx.successful, createdAt: tx.created_at, ledger: tx.ledger }];
        return [];
      });
    });
  }
  // Payments-endpoint scan: only payment/create_account ops, memo attached
  // via join=transactions, newest-first, early stop once a page predates the
  // receipt, up to 10,000 payments. Polls after the first are incremental:
  // they stop at the newest payment already seen and merge.
  function fetchStatus(receipt, memos) {
    var wanted = {};
    memos.participantMemos.forEach(function (m) { wanted[m] = true; });
    var cache = state.scanCache && state.scanCache.token === state.token ? state.scanCache : null;
    var seenTopId = cache ? cache.topId : null;
    var fresh = [], scanned = 0, pages = 0, complete = false, topId = null;
    function page(path) {
      return horizonJson(path).then(function (data) {
        var records = data._embedded.records || [];
        pages++; scanned += records.length;
        if (!topId && records.length) topId = records[0].id;
        records.forEach(function (op) {
          var pay = core.paymentFromHorizon(op);
          if (pay && wanted[pay.memoHex]) fresh.push(pay);
        });
        var decision = core.scanShouldStop(receipt, records, scanned, core.SCAN_MAX, seenTopId);
        if (decision.stop) { complete = decision.complete; return null; }
        var next = data._links && data._links.next && data._links.next.href;
        if (!next) { complete = true; return null; }
        return page(next.replace(horizonBase(), ""));
      });
    }
    return page("/accounts/" + receipt.destination +
        "/payments?order=desc&limit=200&include_failed=true&join=transactions")
      .then(function () {
        var byKey = {};
        (cache ? cache.payments : []).concat(fresh).forEach(function (pay) {
          byKey[pay.txHash + ":" + pay.opId] = pay;
        });
        var payments = Object.values(byKey);
        state.scanCache = { token: state.token, topId: topId || seenTopId, payments: payments };
        var result = core.matchPayments(receipt, memos.participantMemos, payments);
        result.destinationFunded = true;
        result.scannedTransactions = scanned; result.scannedPayments = scanned;
        result.scanPages = pages; result.scanComplete = complete;
        result.incremental = !!cache;
        if (!complete) result.note = "Scan stopped at " + core.SCAN_MAX +
          " destination payments; older payments may be out of view.";
        return result;
      }).catch(function (e) {
        if (e.status === 404) {
          var empty = core.matchPayments(receipt, memos.participantMemos, []);
          empty.destinationFunded = false; empty.scannedTransactions = 0;
          empty.scannedPayments = 0; empty.scanComplete = true;
          empty.note = "Destination does not exist on " + core.networkOf(receipt) + " yet — the first payment must create it (minimum 1 XLM).";
          return empty;
        }
        throw e;
      });
  }
  function showReceipt(receipt, token, memos, scroll) {
    state.receipt = receipt; state.token = token; state.memos = memos;
    state.voidAuth = core.voidAuth(receipt, null);
    if (receipt.voidedAt && receipt.voidSignature) {
      loadSdk().then(function (Sdk) {
        state.voidAuth = core.voidAuth(receipt, function (signer, message, sigB64) {
          var bin = atob(sigB64), bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return Sdk.Keypair.fromPublicKey(signer).verifyMessage(message, bytes);
        });
        if (state.receipt === receipt && state.status) renderReceipt(state.status);
      }).catch(function () { /* stays unverified-signed, never shown as valid */ });
    }
    var net = core.networkInfo(receipt);
    var pill = $("network-pill"); if (pill) pill.innerHTML = '<span class="dot"></span>' +
      (net.readOnly ? t("mainnetRo") : t("testnet"));
    var ex = core.expiryState(receipt);
    $("receipt-sub").textContent = (receipt.voidedAt ? "⛔ " + t("voided") + " · " : "") +
      receipt.title + " · " + core.stroopsToXlm(receipt.totalStroops) +
      " " + receipt.asset + " to " + receipt.destination.slice(0, 8) + "…" + receipt.destination.slice(-4) +
      " · " + core.networkOf(receipt) + (net.readOnly ? " (read-only: status/verify only, no signing path)" : "") +
      (receipt.expiresAt ? " · expires " + new Date(receipt.expiresAt).toLocaleString() +
        (ex.state === "expired" ? " (" + t("expired") + ")" : ex.state === "closing" ? " (" + t("closing") + ")" : "") : "") +
      (receipt.voidReason ? " · void reason: " + receipt.voidReason : "") +
      " · integrity ✓ (memo hashes recomputed from this link)";
    renderReceipt(null);
    state.scanCache = null; state.price = null;
    fetch(core.priceUrl(receipt.asset))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        state.price = core.parsePrice(d, receipt.asset, Date.now());
        var line = core.fiatLine(receipt, state.price);
        if (line && state.receipt === receipt) {
          $("receipt-sub").textContent += " · " + line;
          if (state.status) renderReceipt(state.status);
        }
      }).catch(function () { /* indicative only; settlement unaffected */ });
    refreshStatus(); renderEscrow();
    clearInterval(state.poll);
    state.poll = setInterval(refreshStatus, 15000);
    if (scroll) document.getElementById("receipt-panel").scrollIntoView({ behavior: "smooth" });
  }
  function refreshStatus() {
    if (!state.receipt) return;
    fetchStatus(state.receipt, state.memos).then(function (status) {
      state.status = status; renderReceipt(status);
    }).catch(function (e) {
      // Fallback: same-origin API (when hosted with the Node server) reads
      // Horizon server-side; on a static host this 404s and we show one
      // deduped error instead of stacking a line per poll.
      fetch("api/status?r=" + encodeURIComponent(state.token || ""))
        .then(function (r) { if (!r.ok) throw new Error("api"); return r.json(); })
        .then(function (d) {
          if (!d || !d.participants) throw new Error("api shape");
          d.note = "Direct Horizon read failed in this browser; status via same-origin API fallback.";
          state.status = d; renderReceipt(d);
        }).catch(function () {
          var old = document.getElementById("horizon-error"); if (old) old.remove();
          $("receipt-view").insertAdjacentHTML("afterbegin",
            '<p class="note err" id="horizon-error">Horizon read failed (' + esc(e.message) + ') — retrying automatically.</p>');
        });
    });
  }
  function renderReceipt(status) {
    // Preserve per-share pay notes across status-poll re-renders (a paid
    // confirmation must not vanish when the badge refreshes).
    state.payNotes = state.payNotes || {};
    document.querySelectorAll("[data-pay-note]").forEach(function (el) {
      if (el.innerHTML) state.payNotes[el.getAttribute("data-pay-note")] = el.innerHTML;
    });
    // Preserve payout/series/badge interaction across status-poll re-renders.
    var pn = $("payout-note"); if (pn && pn.innerHTML && !pn.dataset.pristine) state.payoutNote = pn.innerHTML;
    var pt = $("payout-to"); if (pt && pt.value) state.payoutTo = pt.value;
    var sr = $("series-result"); if (sr && sr.innerHTML) state.seriesHtml = sr.innerHTML;
    var receipt = state.receipt; if (!receipt) return;
    if (status) {
      var live = status.totalPaidXlm + " of " + status.totalDueXlm + " " + receipt.asset +
        (status.settled ? " collected — settled." : " collected, " +
          core.stroopsToXlm(status.remainingStroops) + " remaining.");
      var liveEl = $("receipt-live");
      if (liveEl && liveEl.textContent !== live) liveEl.textContent = live;
    }
    var pct = status ? Math.min(100, Number(BigInt(status.totalPaidStroops) * 10000n / BigInt(status.totalDueStroops)) / 100) : 0;
    var html = "";
    if (status) {
      html += '<p><strong>' + esc(status.totalPaidXlm) + " / " + esc(status.totalDueXlm) + " " + receipt.asset + ' collected</strong> ' +
        (status.settled ? '<span class="badge b-paid">' + (status.exact ? "Settled exactly" : "Settled (overpaid)") + "</span>"
          : '<span class="badge b-partial">' + esc(core.stroopsToXlm(status.remainingStroops)) + " " + receipt.asset + " remaining</span>") +
        ' <span class="note">scanned ' + (status.scannedPayments != null ? status.scannedPayments : status.scannedTransactions) +
        " destination payments" + (status.scanPages ? " in " + status.scanPages + " page(s)" : "") +
        (status.incremental ? " (incremental poll)" : "") +
        (status.scanComplete === false ? " — scan window full" : "") +
        (status.duplicates.length ? " · " + status.duplicates.length + " duplicate/replay ignored" : "") + "</span></p>" +
        '<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(pct) + '" aria-label="Collected progress"><i style="width:' + pct + '%"></i></div>' +
        (status.note ? '<p class="note">' + esc(status.note) + "</p>" : "");
    } else html += '<p class="note">Reading Horizon…</p>';
    if (receipt.voidedAt) {
      var va = state.voidAuth;
      html += '<p class="note">' + (va && va.valid
        ? '<span class="ok">✓ Organizer-signed void</span> — SEP-53 signature by ' +
          esc(va.signer.slice(0, 8)) + "…" + esc(va.signer.slice(-4)) + " verified in this browser."
        : va && va.signed
          ? '<span class="err">✗ Void signature invalid</span> — do not trust this void.'
          : '<span class="err">Unsigned void</span> — anyone holding the bill can mint one; ' +
            "only trust it if the group trusts the sender. Organizer: " +
            esc(core.expectedVoidSigner(receipt).slice(0, 8)) + "…") + "</p>";
    }
    if (receipt.organizer) html += '<p class="note">Organizer (may void authoritatively): <span class="mono">' +
      esc(receipt.organizer.slice(0, 8)) + "…" + esc(receipt.organizer.slice(-4)) + "</span></p>";
    html += '<div class="cards">';
    receipt.participants.forEach(function (p, i) {
      var st = status ? status.participants[i] : null;
      var sep7 = core.sep7Uri(receipt, i, state.memos.participantMemos[i]);
      var cardState = core.shareCardState(st, receipt);
      html += '<div class="card' + (cardState.showPay ? "" : " settled") + '"><h4>' + esc(p.name) + (st ? ' <span class="badge b-' + st.status + '">' + st.status + "</span>" : "") + "</h4>" +
        '<p class="share">' + esc(core.stroopsToXlm(p.shareStroops)) + ' <small>' + receipt.asset + '</small></p>' +
        (state.price ? '<p class="note">≈ ' + esc(core.formatFiat(p.shareStroops, state.price, "usd")) +
          " / " + esc(core.formatFiat(p.shareStroops, state.price, "idr")) +
          " indicative (" + esc(state.price.source) + (state.price.stale ? ", stale" : "") + ")</p>" : "") +
        (st ? '<p class="note">Paid ' + esc(st.paidXlm) + " " + receipt.asset +
          (BigInt(st.remainingStroops) > 0n ? " · " + esc(core.stroopsToXlm(st.remainingStroops)) + " remaining" : "") +
          (BigInt(st.overStroops) > 0n ? " · " + esc(core.stroopsToXlm(st.overStroops)) + " over" : "") + "</p>" : "") +
        (cardState.showPay
          ? '<div class="qr" data-qr="' + i + '" role="img" aria-label="SEP-7 payment QR code for ' + esc(p.name) + '">Loading QR…</div>'
          : '<div class="settled-mark" role="img" aria-label="' + esc(cardState.note) + '">✓</div><p class="note" style="text-align:center">' + esc(cardState.note) + "</p>") +
        '<div class="actions">' + (cardState.showPay
          ? '<a class="btn btn-primary btn-small" href="' + esc(sep7) + '">Open in wallet (SEP-7)</a>' +
            '<button class="btn btn-ghost btn-small" data-copy-sep7="' + i + '" type="button">Copy SEP-7 URI</button>' +
            '<button class="btn btn-ghost btn-small" data-demo-pay="' + i + '" type="button">Pay with demo payer</button>' +
            '<button class="btn btn-ghost btn-small" data-freighter-pay="' + i + '" type="button" aria-label="Pay ' +
              esc(p.name) + ' share with Freighter wallet">Pay with Freighter</button>'
          : "") +
        (st && BigInt(st.remainingStroops) > 0n && !receipt.voidedAt
          ? '<button class="btn btn-ghost btn-small" data-remind="' + i + '" type="button">' + t("copyReminder") + "</button>" : "") +
        "</div>" +
        '<p class="note mono">memo hash ' + esc(state.memos.participantMemos[i].slice(0, 16)) + "…</p>" +
        '<p class="note" data-pay-note="' + i + '">' + ((state.payNotes || {})[i] || "") + "</p></div>";
    });
    html += "</div>";
    if (status && status.countedPayments.length) {
      html += "<table><thead><tr><th>Person</th><th>Amount</th><th>Ledger</th><th>Transaction</th></tr></thead><tbody>" +
        status.countedPayments.map(function (pay) {
          return "<tr><td>" + esc(receipt.participants[pay.participantIndex].name) + (pay.late ? " (late)" : "") +
            "</td><td>" + esc(core.stroopsToXlm(pay.amountStroops)) + " " + receipt.asset + "</td><td>" + esc(pay.ledger) +
            '</td><td class="mono"><a href="' + core.networkInfo(receipt).explorer + '/tx/' + esc(pay.txHash) + '" target="_blank" rel="noopener">' +
            esc(pay.txHash.slice(0, 12)) + "…</a></td></tr>";
        }).join("") + "</tbody></table>";
    }
    if (status) {
      var plan = core.refundPlan(receipt, status);
      if (plan.entries.length) {
        html += "<h3 style=\"margin-top:20px\">" + t("refundTitle") + "</h3>" +
          '<p class="note">' + esc(plan.note) + " Total back: <strong>" +
          esc(core.stroopsToXlm(plan.totalRefundStroops)) + " " + receipt.asset + "</strong></p>" +
          "<table><caption class=\"note\">Exact refund payments back to the account that paid</caption>" +
          "<thead><tr><th>Person</th><th>Refund to</th><th>Amount</th><th>Why</th><th></th></tr></thead><tbody>" +
          plan.entries.map(function (e, k) {
            return "<tr><td>" + esc(e.participant) + '</td><td class="mono">' + esc(e.to.slice(0, 8)) + "…" + esc(e.to.slice(-4)) +
              "</td><td>" + esc(e.amountXlm) + " " + receipt.asset + "</td><td>" + esc(e.reason) +
              '</td><td><button class="btn btn-ghost btn-small" data-refund="' + k + '" type="button">Copy refund SEP-7</button></td></tr>';
          }).join("") + "</tbody></table>";
        state.refundEntries = plan.entries;
      } else state.refundEntries = [];
    }
    var shareUrl = location.origin + location.pathname + "?r=" + state.token;
    html += '<div class="actions" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px">' +
      '<button class="btn btn-ghost btn-small" id="copy-receipt-link" type="button">Copy receipt link</button>' +
      '<button class="btn btn-ghost btn-small" id="export-json" type="button">Download receipt JSON</button>' +
      '<button class="btn btn-ghost btn-small" id="export-csv" type="button">Download accounting CSV</button>' +
      '<button class="btn btn-ghost btn-small" id="print-receipt" type="button">Print receipt</button>' +
      '<button class="btn btn-ghost btn-small" id="refresh-status" type="button">Refresh from Horizon</button>' +
      '<button class="btn btn-ghost btn-small" id="share-summary" type="button">' + t("shareBtn") + "</button>" +
      '<button class="btn btn-ghost btn-small" id="local-reminder" type="button">Remind me locally</button>' +
      '<button class="btn btn-ghost btn-small" id="ics-reminder" type="button">Add deadline to calendar (.ics)</button>' +
      (receipt.voidedAt ? "" : '<button class="btn btn-ghost btn-small" id="void-receipt" type="button">' + t("voidBtn") + "</button>") +
      '<button class="btn btn-ghost btn-small" id="share-card" type="button">Download share card (PNG)</button>' +
      '<button class="btn btn-ghost btn-small" id="series-links" type="button">Recurring: 3 period links</button>' +
      '</div><div class="badge-embed"><img id="live-badge" alt="Live settlement badge" src="api/badge.svg?r=' + esc(state.token) + '">' +
      '<button class="btn btn-ghost btn-small" id="copy-badge" type="button">Copy badge embed (Markdown)</button>' +
      '<span class="note">Live badge recomputes from Horizon — paste it in a README or group page.</span></div>' +
      '<div style="margin-top:14px"><label for="payout-to">Payout split-out when collected (G…:percent, comma-separated)</label>' +
      '<div class="share-line"><input class="mono" id="payout-to" value="' + esc(state.payoutTo || (receipt.destination + ":100")) + '">' +
      '<button class="btn btn-ghost btn-small" id="payout-btn" type="button">Unsigned payout plan</button></div>' +
      '<p class="note" id="payout-note" aria-live="polite">' + (state.payoutNote || "Collector signs in their own wallet; overpayment excess stays refundable, never paid out as revenue.") + '</p></div>' +
      '<p class="note" id="void-note"></p><div id="series-result">' + (state.seriesHtml || "") + '</div>';
    $("receipt-view").innerHTML = html;
    receipt.participants.forEach(function (p, i) {
      var qrEl = document.querySelector('[data-qr="' + i + '"]');
      if (qrEl) drawQr(qrEl, core.sep7Uri(receipt, i, state.memos.participantMemos[i]));
    });
    document.querySelectorAll("[data-copy-sep7]").forEach(function (btn) {
      btn.onclick = function () { copyText(core.sep7Uri(receipt, Number(btn.dataset.copySep7), state.memos.participantMemos[Number(btn.dataset.copySep7)]), btn); };
    });
    document.querySelectorAll("[data-demo-pay]").forEach(function (btn) {
      btn.onclick = function () { demoPay(Number(btn.dataset.demoPay), btn); };
    });
    document.querySelectorAll("[data-freighter-pay]").forEach(function (btn) {
      btn.onclick = function () { freighterPay(Number(btn.dataset.freighterPay), btn); };
    });
    var lr = $("local-reminder"); if (lr) lr.onclick = enableLocalReminder;
    var ics = $("ics-reminder"); if (ics) ics.onclick = function () {
      var blob = new Blob([core.icsEvent(receipt, shareUrl)], { type: "text/calendar" });
      var a = document.createElement("a"); a.href = URL.createObjectURL(blob);
      a.download = "orbit-receipt-deadline.ics"; a.click(); URL.revokeObjectURL(a.href);
    };
    var csvBtn = $("export-csv"); if (csvBtn) csvBtn.onclick = function () {
      var blob = new Blob([core.receiptCsv(receipt, state.status)], { type: "text/csv;charset=utf-8" });
      var a = document.createElement("a"); a.href = URL.createObjectURL(blob);
      a.download = "orbit-receipt.csv"; a.click(); URL.revokeObjectURL(a.href);
    };

    var badgeBtn = $("copy-badge"); if (badgeBtn) badgeBtn.onclick = function () {
      copyText(core.embedSnippet(location.origin + location.pathname, state.token).markdown, badgeBtn); };
    var seriesBtn = $("series-links"); if (seriesBtn) seriesBtn.onclick = function () {
      var series = core.recurringSeries(receipt, { count: 3, intervalDays: 30 });
      var box = $("series-result"); if (!series || !box) return;
      Promise.all(series.map(function (x) {
        return memosFor(x.receipt).then(function (m) {
          return { period: x.period, title: x.receipt.title,
            url: location.origin + location.pathname + "?r=" + core.encodeToken(x.receipt, m.receiptMemo) };
        });
      })).then(function (rows) {
        box.innerHTML = '<div class="result show"><h3>Recurring period links (30 days apart)</h3>' +
          rows.map(function (r) { return '<p class="note">' + esc(r.title) + ' — <a href="' + esc(r.url) + '">' +
            esc(r.url.slice(0, 72)) + "…</a></p>"; }).join("") +
          '<p class="note">Each period has its own memos: paying period 1 never settles period 2.</p></div>';
      });
    };
    var payoutBtn = $("payout-btn"); if (payoutBtn) payoutBtn.onclick = function () {
      var note = $("payout-note");
      var to = $("payout-to").value.split(",").map(function (x) { return x.trim(); }).filter(Boolean)
        .map(function (x) { var p = x.split(":"); return { address: p[0], percent: p[1] }; });
      if (!state.status) { note.textContent = "Settlement status is still loading from Horizon — try again in a few seconds."; return; }
      var plan = core.payoutPlan(receipt, state.status, to);
      if (!plan) { note.textContent = "Use G…:percent pairs summing to exactly 100 (1–20 recipients)."; return; }
      note.innerHTML = "<strong>" + esc(plan.distributable) + " " + receipt.asset + " distributable</strong> · " +
        plan.operations.map(function (o) { return esc(o.address.slice(0, 6)) + "… " + o.percent + "% = " + esc(o.amount); }).join(" · ") +
        (plan.excessNote ? " · " + esc(plan.excessNote) : "") + " Building unsigned XDR preview…";
      fetch("api/payout-plan?r=" + encodeURIComponent(state.token) + "&to=" +
        encodeURIComponent($("payout-to").value.trim()))
        .then(function (r) { if (!r.ok) throw new Error("api"); return r.json(); })
        .then(function (d) {
          note.innerHTML += d.sep7Tx
            ? ' <a href="' + esc(d.sep7Tx) + '">Open unsigned payout in wallet (SEP-7 tx)</a> — review every amount before signing.'
            : " " + esc(d.xdrNote || "XDR unavailable on this host; plan above is exact.");
        }).catch(function () {
          note.innerHTML += " Static host: plan above is exact; build/sign the payout in your wallet.";
        });
    };
    var cardBtn = $("share-card"); if (cardBtn) cardBtn.onclick = function () {
      var c = document.createElement("canvas"); c.width = 1200; c.height = 630;
      var g = c.getContext("2d");
      var grad = g.createLinearGradient(0, 0, 1200, 630);
      grad.addColorStop(0, "#0b1020"); grad.addColorStop(1, "#1b1145");
      g.fillStyle = grad; g.fillRect(0, 0, 1200, 630);
      g.fillStyle = "#f5f0e1"; g.beginPath(); g.roundRect(640, 90, 470, 450, 18); g.fill();
      g.fillStyle = "#a5b4fc"; g.font = "700 26px sans-serif"; g.fillText("ORBIT RECEIPT", 70, 110);
      g.fillStyle = "#f8fafc"; g.font = "850 64px sans-serif";
      g.fillText("Split the bill.", 70, 200); g.fillStyle = "#38bdf8"; g.fillText("Link = receipt.", 70, 275);
      g.fillStyle = "#cbd5e1"; g.font = "28px sans-serif";
      var paidTxt = state.status ? state.status.totalPaidXlm + " / " + state.status.totalDueXlm : core.stroopsToXlm(receipt.totalStroops);
      g.fillText(receipt.title.slice(0, 34), 70, 360);
      g.font = "850 54px sans-serif"; g.fillStyle = "#f8fafc";
      g.fillText(paidTxt + " " + receipt.asset, 70, 440);
      g.font = "24px sans-serif"; g.fillStyle = "#94a3b8";
      g.fillText(state.status && state.status.settled ? "Settled — verified on Stellar" : "Verified live from Horizon", 70, 495);
      g.fillStyle = "#111827"; g.font = "700 24px sans-serif"; g.fillText(receipt.title.slice(0, 30), 680, 150);
      receipt.participants.slice(0, 8).forEach(function (p, i) {
        var st = state.status ? state.status.participants[i] : null;
        g.fillStyle = st && st.status === "paid" ? "#059669" : st && st.status === "overpaid" ? "#7c5cff" : "#64748b";
        g.beginPath(); g.arc(695, 205 + i * 42, 8, 0, 7); g.fill();
        g.fillStyle = "#111827"; g.font = "26px sans-serif";
        g.fillText(p.name.slice(0, 18), 720, 214 + i * 42);
        g.textAlign = "right";
        g.fillText(core.stroopsToXlm(p.shareStroops) + " " + receipt.asset + (st ? " · " + st.status : ""), 1070, 214 + i * 42);
        g.textAlign = "left";
      });
      var a = document.createElement("a");
      a.href = c.toDataURL("image/png"); a.download = "orbit-receipt-share-card.png"; a.click();
    };
    $("copy-receipt-link").onclick = function () { copyText(shareUrl, this); };
    $("print-receipt").onclick = function () { window.print(); };
    $("refresh-status").onclick = refreshStatus;
    document.querySelectorAll("[data-remind]").forEach(function (btn) {
      btn.onclick = function () {
        var i = Number(btn.dataset.remind);
        copyText(core.reminderMessage(receipt, state.status, i, shareUrl + "&p=" + i, LANG), btn);
      };
    });
    document.querySelectorAll("[data-refund]").forEach(function (btn) {
      btn.onclick = function () {
        var e = state.refundEntries[Number(btn.dataset.refund)];
        sha256Hex(e.memoInput).then(function (memoHex) {
          copyText(core.sep7Payment({ destination: e.to, amountStroops: e.amountStroops,
            asset: e.asset, issuer: e.issuer, memoHex: memoHex, msg: "Refund " + receipt.title }), btn);
        });
      };
    });
    var shareBtn = $("share-summary");
    if (shareBtn) shareBtn.onclick = function () {
      var text = core.shareMessage(receipt, state.status, shareUrl, LANG);
      if (navigator.share) navigator.share({ title: receipt.title, text: text, url: shareUrl }).catch(function () { copyText(text, shareBtn); });
      else copyText(text, shareBtn);
    };
    var voidBtn = $("void-receipt");
    if (voidBtn) voidBtn.onclick = function () {
      var reason = window.prompt("Void this receipt? A superseding void link is created; the original link still verifies history, and counted payments become refundable. Reason (optional):", "");
      if (reason === null) return;
      var unsigned = core.voidReceipt(receipt, state.memos.receiptMemo, reason);
      var message = core.voidSigningMessage(unsigned);
      var expected = core.expectedVoidSigner(receipt);
      var finish = function (finalReceipt, how) {
        memosFor(finalReceipt).then(function (memos) {
          var token = core.encodeToken(finalReceipt, memos.receiptMemo);
          var url = location.origin + location.pathname + "?r=" + token;
          showReceipt(finalReceipt, token, memos, false);
          history.replaceState(null, "", "?r=" + token);
          var note = $("void-note");
          if (note) note.innerHTML = '<span class="err">Void link created (' + esc(how) +
            ') — share this instead of the original:</span> <span class="mono">' + esc(url) + "</span>";
        });
      };
      // 1) Demo destination key still in page memory signs immediately.
      if (state.demoDestKey && state.demoDestKey.publicKey() === expected) {
        var sig = state.demoDestKey.signMessage(message);
        var b64 = btoa(String.fromCharCode.apply(null, Array.from(sig)));
        finish(core.attachVoidSignature(unsigned, expected, b64), "organizer-signed, demo key");
        return;
      }
      // 2) Freighter signs the SEP-53 message; no transaction, no funds move.
      var tryFreighter = function () {
        return connectWallet().then(function (wallet) {
          requireWalletNetwork(receipt);
          if (wallet.address !== expected)
            throw new Error("Connected Freighter account is not the organizer (" +
              expected.slice(0, 8) + "…); switch account in Freighter.");
          return loadFreighter().then(function (api) {
            return api.signMessage(message, { address: expected,
              networkPassphrase: core.networkInfo(receipt).passphrase });
          });
        }).then(function (r) {
          if (r.error || !r.signedMessage) throw freighterError(r, "Freighter declined to sign.");
          var signed = typeof r.signedMessage === "string" ? r.signedMessage
            : btoa(String.fromCharCode.apply(null, Array.from(r.signedMessage)));
          if (r.signerAddress && r.signerAddress !== expected)
            throw new Error("Freighter signed with a different account than the organizer.");
          finish(core.attachVoidSignature(unsigned, expected, signed), "organizer-signed via Freighter");
        });
      };
      tryFreighter().catch(function (e) {
        var ok = window.confirm("Could not get an organizer signature (" + e.message + ").\n\n" +
          "Create an UNSIGNED void link instead? Anyone holding the bill can mint one, " +
          "so the group should only trust it from you directly.");
        if (ok) finish(unsigned, "UNSIGNED — not organizer-verified");
      });
    };
    $("export-json").onclick = function () {
      var blob = new Blob([JSON.stringify({ receipt: receipt, token: state.token, shareUrl: shareUrl,
        participantMemos: state.memos.participantMemos, status: state.status }, null, 2)], { type: "application/json" });
      var a = document.createElement("a"); a.href = URL.createObjectURL(blob);
      a.download = "orbit-receipt.json"; a.click(); URL.revokeObjectURL(a.href);
    };
  }

  function makePayNote(index) {
    // Writes survive status-poll re-renders: state is the source of truth,
    // the live DOM node (if present) is updated too.
    var obj = {};
    function set(html) {
      state.payNotes = state.payNotes || {};
      state.payNotes[index] = html;
      var el = document.querySelector('[data-pay-note="' + index + '"]');
      if (el) el.innerHTML = html;
    }
    Object.defineProperty(obj, "textContent", { set: function (v) { set(esc(v)); } });
    Object.defineProperty(obj, "innerHTML", { set: set });
    return obj;
  }

  function freighterPay(index, btn) {
    var receipt = state.receipt;
    var note = makePayNote(index);
    var remaining = state.status ? BigInt(state.status.participants[index].remainingStroops)
      : BigInt(receipt.participants[index].shareStroops);
    var plan = core.walletPayPlan(receipt, index, remaining, state.memos.participantMemos[index]);
    if (receipt.voidedAt) { note.textContent = "This receipt is voided — do not pay it."; return; }
    if (!plan.canSubmit) {
      note.textContent = core.networkOf(receipt) === "mainnet"
        ? "Mainnet is read-only in this build: Freighter may sign messages (void) but this page never builds or submits a mainnet payment. Use the SEP-7 QR in your own wallet if you choose to pay."
        : "This share is already settled.";
      return;
    }
    btn.disabled = true; note.textContent = "Connecting Freighter…";
    Promise.all([connectWallet(), loadSdk(), loadFreighter()]).then(function (all) {
      var wallet = all[0], Sdk = all[1], api = all[2];
      requireWalletNetwork(receipt);
      var server = new Sdk.Horizon.Server(core.networkInfo(receipt).horizon);
      return server.loadAccount(wallet.address).then(function (account) {
        var destFunded = !state.status || state.status.destinationFunded !== false;
        if (!destFunded && remaining < 10000000n)
          throw new Error("Destination is unfunded and this share is under the 1 XLM account minimum.");
        var asset = plan.asset === "XLM" ? Sdk.Asset.native()
          : new Sdk.Asset(plan.asset, plan.issuer);
        var op = destFunded
          ? Sdk.Operation.payment({ destination: plan.destination, asset: asset, amount: plan.amount })
          : Sdk.Operation.createAccount({ destination: plan.destination, startingBalance: plan.amount });
        var tx = new Sdk.TransactionBuilder(account,
            { fee: Sdk.BASE_FEE, networkPassphrase: plan.networkPassphrase })
          .addOperation(op)
          .addMemo(Sdk.Memo.hash(BufferFromHex(plan.memoHex)))
          .setTimeout(180).build();
        note.textContent = "Review in Freighter: pay " + plan.amount + " " + plan.asset +
          " to " + plan.destination.slice(0, 8) + "… with the receipt memo hash. Nothing is signed until you approve there.";
        return api.signTransaction(tx.toXDR(), { address: wallet.address,
          networkPassphrase: plan.networkPassphrase }).then(function (r) {
          if (r.error || !r.signedTxXdr) throw freighterError(r, "Freighter declined to sign.");
          if (r.signerAddress && r.signerAddress !== wallet.address)
            throw new Error("Freighter signed with a different account; not submitting.");
          // Re-verify the signed transaction matches the plan before submit.
          var signed = Sdk.TransactionBuilder.fromXDR(r.signedTxXdr, plan.networkPassphrase);
          var ops = signed.operations || [];
          var memoOk = signed.memo && signed.memo.type === "hash" &&
            BufferFromHex(plan.memoHex).every(function (b, i) {
              return signed.memo.value && signed.memo.value[i] === b; });
          var opOk = ops.length === 1 &&
            (ops[0].destination === plan.destination || ops[0].account === plan.destination) &&
            core.xlmToStroops(ops[0].amount || ops[0].startingBalance) === remaining;
          if (!memoOk || !opOk || signed.source !== wallet.address)
            throw new Error("Signed transaction does not match this share; not submitting.");
          note.textContent = "Submitting your Freighter-signed payment to Stellar testnet…";
          return server.submitTransaction(signed);
        });
      });
    }).then(function (result) {
      note.innerHTML = '<span class="ok">Paid via Freighter.</span> <a href="' +
        core.networkInfo(receipt).explorer + "/tx/" + esc(result.hash) +
        '" target="_blank" rel="noopener">View transaction</a> — status refreshes in a few seconds.';
      setTimeout(refreshStatus, 4000); setTimeout(refreshStatus, 9000);
    }).catch(function (e) {
      note.innerHTML = '<span class="err">Freighter payment not completed:</span> ' + esc(e.message || e);
    }).finally(function () { btn.disabled = false; });
  }

  // Local reminder: Notification while the app is open + persisted schedule
  // checked on load. No server push exists (no account, no push server);
  // the .ics button covers reminders while the app is closed.
  function enableLocalReminder() {
    var receipt = state.receipt; if (!receipt) return;
    var plan = core.reminderPlan(receipt, state.status);
    if (!plan.remindAt) { window.alert("This bill has already expired — no future reminder to set. The calendar (.ics) file still records the deadline."); return; }
    var url = location.origin + location.pathname + "?r=" + state.token;
    var save = function () {
      try {
        var all = JSON.parse(localStorage.getItem("orbit-reminders") || "[]");
        all = all.filter(function (r) { return r.token !== state.token; });
        // keep at most 20 entries overall (2 slots per receipt)
        (plan.schedule || [{ at: plan.remindAt }]).forEach(function (slot) {
          all.push({ token: state.token, title: receipt.title, url: url,
            at: slot.at, unpaid: plan.unpaidCount }); });
        localStorage.setItem("orbit-reminders", JSON.stringify(all.slice(-20)));
      } catch (e) {}
      scheduleLocalReminders();
      window.alert("Local reminder set for " + new Date(plan.remindAt).toLocaleString() +
        " (" + plan.unpaidCount + " unpaid). It fires while this app is open; " +
        "use the calendar (.ics) button for a reminder while it is closed. No server push is used.");
    };
    if ("Notification" in window && Notification.permission === "default")
      Notification.requestPermission().then(save, save);
    else save();
  }
  var reminderTimers = [];
  function scheduleLocalReminders() {
    reminderTimers.forEach(clearTimeout); reminderTimers = [];
    var all = [];
    try { all = JSON.parse(localStorage.getItem("orbit-reminders") || "[]"); } catch (e) {}
    all.forEach(function (r) {
      var delay = Date.parse(r.at) - Date.now();
      var fire = function () {
        var title = "Split bill reminder: " + r.title;
        var body = (r.unpaid ? r.unpaid + " share(s) were unpaid. " : "") +
          "Open the receipt to see who paid.";
        if ("serviceWorker" in navigator && navigator.serviceWorker.controller)
          navigator.serviceWorker.controller.postMessage(
            { type: "SHOW_NOTIFICATION", title: title, body: body, url: r.url,
              tag: "orbit-reminder-" + String(r.token || "").slice(0, 16) + "-" + r.at });
        else if ("Notification" in window && Notification.permission === "granted")
          new Notification(title, { body: body });
      };
      if (delay <= 0) { if (delay > -86400000) fire(); }
      else if (delay < 2147483647) reminderTimers.push(setTimeout(fire, delay));
    });
  }

  function demoPay(index, btn) {
    var receipt = state.receipt;
    var note = makePayNote(index);
    var remaining = state.status ? BigInt(state.status.participants[index].remainingStroops)
      : BigInt(receipt.participants[index].shareStroops);
    if (receipt.voidedAt) { note.textContent = "This receipt is voided — do not pay it. Counted payments are refundable via the refund plan below."; return; }
    if (core.networkOf(receipt) === "mainnet") { note.textContent = "Mainnet is read-only in this build: no demo payer, no signing path, no funds move here. Pay from your own wallet via the SEP-7 QR if you choose to."; return; }
    if (remaining <= 0n) { note.textContent = "This share is already settled."; return; }
    if (receipt.asset !== "XLM") { usdcGuidedDemo(index, btn, note, remaining); return; }
    btn.disabled = true; note.textContent = "Creating a throwaway testnet payer and funding it with Friendbot…";
    loadSdk().then(function (Sdk) {
      var payer = Sdk.Keypair.random();
      return fetch("https://friendbot.stellar.org?addr=" + encodeURIComponent(payer.publicKey()))
        .then(function (r) { if (!r.ok) throw new Error("Friendbot returned " + r.status); })
        .then(function () {
          var server = new Sdk.Horizon.Server(HORIZON);
          return server.loadAccount(payer.publicKey()).then(function (account) {
            var destFunded = !state.status || state.status.destinationFunded !== false;
            var op = destFunded
              ? Sdk.Operation.payment({ destination: receipt.destination, asset: Sdk.Asset.native(), amount: core.stroopsToXlm(remaining) })
              : Sdk.Operation.createAccount({ destination: receipt.destination, startingBalance: core.stroopsToXlm(remaining) });
            if (!destFunded && remaining < 10000000n)
              throw new Error("Destination is unfunded and this share is under the 1 XLM account minimum — pay a larger share first or fund the destination.");
            var tx = new Sdk.TransactionBuilder(account, { fee: Sdk.BASE_FEE, networkPassphrase: Sdk.Networks.TESTNET })
              .addOperation(op)
              .addMemo(Sdk.Memo.hash(BufferFromHex(state.memos.participantMemos[index])))
              .setTimeout(120).build();
            tx.sign(payer);
            note.textContent = "Submitting payment to Stellar testnet…";
            return server.submitTransaction(tx);
          });
        });
    }).then(function (result) {
      note.innerHTML = '<span class="ok">Paid.</span> <a href="https://stellar.expert/explorer/testnet/tx/' +
        esc(result.hash) + '" target="_blank" rel="noopener">View transaction</a> — status refreshes in a few seconds.';
      $("f-tx").value = result.hash;
      setTimeout(refreshStatus, 4000); setTimeout(refreshStatus, 9000);
    }).catch(function (e) {
      note.innerHTML = '<span class="err">Demo payment failed:</span> ' + esc(e.message || e);
    }).finally(function () { btn.disabled = false; });
  }
  // Official testnet-USDC demo: prepare everything except the one human
  // step no official faucet waives (Circle captcha). Click 1 creates a
  // throwaway payer, Friendbot-funds it and opens the Circle-issuer
  // trustline; the judge pastes its address into faucet.circle.com
  // (Stellar Testnet, ~20 USDC); click 2 checks the balance and pays
  // this share with the receipt memo. Keys stay in page memory.
  function usdcGuidedDemo(index, btn, note, remaining) {
    var receipt = state.receipt;
    var plan = core.usdcDemoPlan(receipt, index);
    btn.disabled = true;
    loadSdk().then(function (Sdk) {
      var server = new Sdk.Horizon.Server(HORIZON);
      var usdc = new Sdk.Asset("USDC", plan.issuer);
      var ready = state.usdcDemo && state.usdcDemo.index === index
        ? Promise.resolve(state.usdcDemo.keypair)
        : (function () {
            note.textContent = "Creating a throwaway USDC demo payer (Friendbot + Circle trustline)…";
            var kp = Sdk.Keypair.random();
            return fetch("https://friendbot.stellar.org?addr=" + encodeURIComponent(kp.publicKey()))
              .then(function (r) { if (!r.ok) throw new Error("Friendbot returned " + r.status); })
              .then(function () { return server.loadAccount(kp.publicKey()); })
              .then(function (account) {
                var tx = new Sdk.TransactionBuilder(account,
                    { fee: Sdk.BASE_FEE, networkPassphrase: Sdk.Networks.TESTNET })
                  .addOperation(Sdk.Operation.changeTrust({ asset: usdc }))
                  .setTimeout(120).build();
                tx.sign(kp);
                return server.submitTransaction(tx);
              })
              .then(function () { state.usdcDemo = { index: index, keypair: kp }; return kp; });
          })();
      return ready.then(function (kp) {
        return server.loadAccount(kp.publicKey()).then(function (account) {
          var bal = (account.balances || []).find(function (b) {
            return b.asset_code === "USDC" && b.asset_issuer === plan.issuer; });
          var have = bal ? core.xlmToStroops(bal.balance) || 0n : 0n;
          if (have < remaining) {
            note.innerHTML = '<strong>One human step left</strong> (official Circle faucet captcha — no captcha-free USDC faucet exists): open ' +
              '<a href="' + plan.faucetUrl + '" target="_blank" rel="noopener">faucet.circle.com</a>, choose <strong>Stellar Testnet</strong>, paste demo payer ' +
              '<span class="mono">' + esc(kp.publicKey()) + '</span> (trustline already open; balance now ' +
              esc(core.stroopsToXlm(have)) + ' USDC, need ' + esc(core.stroopsToXlm(remaining)) +
              '), then click <strong>Pay with demo payer</strong> again. Collector also needs a USDC trustline. Or pay via Freighter/SEP-7 QR.';
            return null;
          }
          return server.loadAccount(receipt.destination).catch(function () { return null; })
            .then(function (dest) {
              var destTrust = dest && (dest.balances || []).some(function (b) {
                return b.asset_code === "USDC" && b.asset_issuer === plan.issuer; });
              if (!destTrust) throw new Error("Collector account has no USDC trustline yet — it must open one (Freighter/Lab) before it can receive USDC.");
              var tx = new Sdk.TransactionBuilder(account,
                  { fee: Sdk.BASE_FEE, networkPassphrase: Sdk.Networks.TESTNET })
                .addOperation(Sdk.Operation.payment({ destination: receipt.destination,
                  asset: usdc, amount: core.stroopsToXlm(remaining) }))
                .addMemo(Sdk.Memo.hash(BufferFromHex(state.memos.participantMemos[index])))
                .setTimeout(120).build();
              tx.sign(kp);
              note.textContent = "Submitting USDC demo payment to Stellar testnet…";
              return server.submitTransaction(tx);
            });
        });
      });
    }).then(function (result) {
      if (!result) return;
      note.innerHTML = '<span class="ok">Paid in testnet USDC.</span> <a href="https://stellar.expert/explorer/testnet/tx/' +
        esc(result.hash) + '" target="_blank" rel="noopener">View transaction</a> — status refreshes in a few seconds.';
      $("f-tx").value = result.hash;
      setTimeout(refreshStatus, 4000); setTimeout(refreshStatus, 9000);
    }).catch(function (e) {
      note.innerHTML = '<span class="err">USDC demo not completed:</span> ' + esc(e.message || e);
    }).finally(function () { btn.disabled = false; });
  }
  function BufferFromHex(hex) {
    var bytes = new Uint8Array(hex.length / 2);
    for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
    return bytes;
  }


  // ---------- Soroban escrow registry (CAP-0084 W... per share) ----------
  function escrowNote(html) {
    state.escrow.note = html;
    var el = $("escrow-note"); if (el) el.innerHTML = html;
  }
  function wAddress(Sdk, contractId, billId, index) {
    return Sdk.encodeMuxedContractAddress(contractId, core.escrowMuxId(billId, index));
  }
  function renderEscrow() {
    var view = $("escrow-view"); if (!view) return;
    var receipt = state.receipt;
    if (!receipt) { view.innerHTML = '<p class="note">Create or open a testnet receipt above, then create its escrow bill here.</p>'; return; }
    var plan = core.escrowPlan(receipt, state.escrow.contractId);
    var billId = state.escrow.billId;
    var st = state.escrow.status;
    var html = "";
    if (!plan.canCreate) html += '<p class="note err">Escrow unavailable for this receipt: ' + esc(plan.reason) + ".</p>";
    else if (billId == null) {
      var demoSigner = state.demoDestKey && state.demoDestKey.publicKey() === plan.organizer;
      html += '<p class="note">Registry <span class="mono">' + esc(plan.contractId.slice(0, 12)) + '…</span> · organizer <span class="mono">' +
        esc(plan.organizer.slice(0, 8)) + '…' + esc(plan.organizer.slice(-4)) + '</span> · collector <span class="mono">' +
        esc(plan.destination.slice(0, 8)) + '…' + esc(plan.destination.slice(-4)) + '</span> · ' +
        esc(core.stroopsToXlm(plan.totalStroops)) + " " + esc(plan.asset) + " in " + plan.sharesStroops.length + " share(s).</p>" +
        '<div class="actions" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
        '<button class="btn btn-primary btn-small" id="escrow-create" type="button">Create escrow bill' +
        (demoSigner ? " (demo organizer key)" : " (Freighter signs as organizer)") + "</button></div>" +
        '<p class="note">One signature creates the bill on the shared registry — no per-bill contract deploy. ' +
        "Each share then gets its own CAP-0084 W… address; nobody types a memo.</p>";
    } else {
      html += '<p><strong>Escrow bill #' + esc(billId) + "</strong> on registry <span class=\"mono\">" +
        esc(String(plan.contractId).slice(0, 12)) + '…</span>' +
        (st ? ' · <strong>' + esc(core.stroopsToXlm(st.totalPaid)) + " / " + esc(core.stroopsToXlm(st.totalDue)) + " " + esc(receipt.asset) + " in escrow</strong>" +
          (st.voided ? ' <span class="badge b-unpaid">voided — contributors refunded</span>'
            : st.released ? ' <span class="badge b-paid">released to collector</span>'
            : st.settled ? ' <span class="badge b-paid">settled — ready to release</span>'
            : ' <span class="badge b-partial">collecting</span>') : ' · <span class="note">reading contract status…</span>') + "</p>";
      var closed = !!(st && (st.released || st.voided));
      var expired = !!(plan.expiry && Date.now() / 1000 >= plan.expiry);
      html += '<div class="cards">';
      receipt.participants.forEach(function (person, i) {
        var paid = st ? BigInt(st.paid[i] || "0") : null;
        var share = BigInt(person.shareStroops);
        var badge = paid == null ? "" : paid > share ? "overpaid" : paid === share ? "paid" : paid > 0n ? "partial" : "unpaid";
        html += '<div class="card"><h4>' + esc(person.name) + (badge ? ' <span class="badge b-' + badge + '">' + badge + "</span>" : "") + "</h4>" +
          '<p class="share">' + esc(core.stroopsToXlm(person.shareStroops)) + " <small>" + esc(receipt.asset) + "</small></p>" +
          (paid != null ? '<p class="note">In escrow: ' + esc(core.stroopsToXlm(paid.toString())) + " " + esc(receipt.asset) +
            (paid < share ? " · " + esc(core.stroopsToXlm((share - paid).toString())) + " remaining" : "") +
            (paid > share ? " · " + esc(core.stroopsToXlm((paid - share).toString())) + " excess refundable" : "") + "</p>" : "") +
          '<p class="note mono" data-w-addr="' + i + '">W… address loads with the Stellar SDK…</p>' +
          '<div class="actions">' +
          '<button class="btn btn-primary btn-small" data-escrow-demo-pay="' + i + '" type="button"' + (closed || expired ? ' disabled title="Bill closed — bare transfers recover via recover_bare"' : "") + ' aria-label="Pay ' + esc(person.name) + ' share into escrow with demo payer">Pay into escrow (demo)</button>' +
          '<button class="btn btn-ghost btn-small" data-escrow-freighter-pay="' + i + '" type="button"' + (closed || expired ? " disabled" : "") + ' aria-label="Pay ' + esc(person.name) + ' share into escrow with Freighter">Pay with Freighter</button>' +
          '<button class="btn btn-ghost btn-small" data-escrow-copy-w="' + i + '" type="button">Copy W… address</button>' +
          '<button class="btn btn-ghost btn-small" data-escrow-bare="' + i + '" type="button" aria-label="Find a bare SAC transfer sent directly to ' + esc(person.name) + ' share W address">Sent bare? Find it</button>' +
          (paid != null && paid > share && !(st && st.voided)
            ? '<button class="btn btn-ghost btn-small" data-escrow-refund="' + i + '" type="button">Refund excess to contributors</button>' : "") +
          "</div></div>";
      });
      html += "</div>" +
        '<div class="actions" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">' +
        '<button class="btn btn-primary btn-small" id="escrow-release" type="button"' + (closed || !(st && (st.settled || expired)) ? ' disabled title="Release opens once settled or expired"' : "") + '>Release to collector</button>' +
        '<button class="btn btn-ghost btn-small" id="escrow-void" type="button"' + (closed || (st && st.settled) ? ' disabled title="Settled/closed bills cannot be voided"' : "") + '>Void escrow (organizer, refunds everyone)</button>' +
        '<button class="btn btn-ghost btn-small" id="escrow-refresh" type="button">Refresh escrow status</button>' +
        '<button class="btn btn-ghost btn-small" id="escrow-copy-link" type="button">Copy escrow receipt link</button></div>' +
        '<p class="note">Pay with the buttons above (one signature calls <span class="mono">pay_muxed</span> with the share W… address — the trustless path). ' +
        "Already sent a bare token transfer straight to a W… address? It is not auto-credited, but it is detectable from the SAC event's to_muxed_id: use “Sent bare? Find it” on that share, then organizer+payer co-sign claim_bare (never the same account, capped by unaccounted excess, evidence sha256(txHash:eventId) single-use) to credit it — or recover_bare to return it if the bill already closed. " +
        "Release is callable by anyone once settled (collector is fixed at creation); void is organizer-only, refunds each contributor exactly, and cannot void a settled bill.</p>";
    }
    html += '<p class="note" id="escrow-note" aria-live="polite">' + (state.escrow.note || "") + "</p>";
    view.innerHTML = html;
    var createBtn = $("escrow-create");
    if (createBtn) createBtn.onclick = function () { escrowCreate(createBtn); };
    if (billId != null && plan.contractId) {
      loadSdk().then(function (Sdk) {
        receipt.participants.forEach(function (_, i) {
          var el = document.querySelector('[data-w-addr="' + i + '"]');
          if (el) el.textContent = wAddress(Sdk, plan.contractId, billId, i);
        });
      }).catch(function () {});
      document.querySelectorAll("[data-escrow-copy-w]").forEach(function (btn) {
        btn.onclick = function () {
          loadSdk().then(function (Sdk) {
            copyText(wAddress(Sdk, plan.contractId, billId, Number(btn.dataset.escrowCopyW)), btn);
          });
        };
      });
      document.querySelectorAll("[data-escrow-demo-pay]").forEach(function (btn) {
        btn.onclick = function () { escrowPay(Number(btn.dataset.escrowDemoPay), "demo", btn); };
      });
      document.querySelectorAll("[data-escrow-freighter-pay]").forEach(function (btn) {
        btn.onclick = function () { escrowPay(Number(btn.dataset.escrowFreighterPay), "freighter", btn); };
      });
      document.querySelectorAll("[data-escrow-refund]").forEach(function (btn) {
        btn.onclick = function () { escrowRefund(Number(btn.dataset.escrowRefund), btn); };
      });
      document.querySelectorAll("[data-escrow-bare]").forEach(function (btn) {
        btn.onclick = function () { escrowFindBare(Number(btn.dataset.escrowBare), btn); };
      });
      var rel = $("escrow-release"); if (rel) rel.onclick = function () { escrowRelease(rel); };
      var vd = $("escrow-void"); if (vd) vd.onclick = function () { escrowVoid(vd); };
      var rf = $("escrow-refresh"); if (rf) rf.onclick = function () { refreshEscrowStatus(true); };
      var cl = $("escrow-copy-link"); if (cl) cl.onclick = function () {
        copyText(location.origin + location.pathname + "?r=" + state.token + "&escrow=" + billId, cl);
      };
      if (!st) refreshEscrowStatus(false);
    }
  }
  // Resolve who signs an escrow invocation. Demo keys stay in page memory;
  // Freighter keys never leave the extension. Testnet only.
  // Source account/sequence comes from Horizon, which sees a freshly
  // Friendbot-funded demo account before Soroban RPC does (RPC account
  // reads lagged >60 s in testing); simulation/submit still go to RPC.
  function sourceAccount(Sdk, address, tries) {
    tries = tries == null ? 12 : tries;
    var server = new Sdk.Horizon.Server(HORIZON);
    return server.loadAccount(address).catch(function (e) {
      if (tries <= 0) throw e;
      return new Promise(function (res) { setTimeout(res, 2000); })
        .then(function () { return sourceAccount(Sdk, address, tries - 1); });
    });
  }
  function escrowSigner(mode, expected) {
    if (mode === "demo-organizer") {
      if (!state.demoDestKey || state.demoDestKey.publicKey() !== expected)
        return Promise.reject(new Error("Demo organizer key is not in page memory for " + expected.slice(0, 8) + "… — use Freighter as organizer."));
      return Promise.resolve({ keypair: state.demoDestKey, address: expected, via: "demo organizer key" });
    }
    if (mode === "demo-payer") {
      return loadSdk().then(function (Sdk) {
        var kp = Sdk.Keypair.random();
        return fetch("https://friendbot.stellar.org?addr=" + encodeURIComponent(kp.publicKey()))
          .then(function (r) { if (!r.ok) throw new Error("Friendbot returned " + r.status); })
          .then(function () { return { keypair: kp, address: kp.publicKey(), via: "demo payer" }; });
      });
    }
    if (mode === "any" && state.demoDestKey)
      return Promise.resolve({ keypair: state.demoDestKey, address: state.demoDestKey.publicKey(), via: "demo key" });
    return connectWallet().then(function (wallet) {
      if (wallet.networkPassphrase && wallet.networkPassphrase !== "Test SDF Network ; September 2015")
        throw new Error("Freighter must be on Stellar testnet for escrow (mainnet is read-only here).");
      if (expected && wallet.address !== expected)
        throw new Error("Connected Freighter account is not the organizer (" + expected.slice(0, 8) + "…); switch account in Freighter.");
      return { freighter: true, address: wallet.address, via: "Freighter" };
    });
  }
  function escrowInvoke(fn, buildArgs, mode, expected, label) {
    var receipt = state.receipt;
    if (!receipt || core.networkOf(receipt) !== "testnet")
      return Promise.reject(new Error("Escrow is testnet-only in this build; mainnet stays read-only."));
    return Promise.all([loadSdk(), escrowSigner(mode, expected)]).then(function (all) {
      var Sdk = all[0], signer = all[1];
      var rpc = new Sdk.rpc.Server(core.ESCROW_RPC);
      return sourceAccount(Sdk, signer.address).then(function (account) {
        var contract = new Sdk.Contract(state.escrow.contractId);
        var tx = new Sdk.TransactionBuilder(account,
            { fee: "1000000", networkPassphrase: Sdk.Networks.TESTNET })
          .addOperation(contract.call.apply(contract, [fn].concat(buildArgs(Sdk))))
          .setTimeout(180).build();
        escrowNote(esc(label) + " — simulating on Soroban RPC…");
        return rpc.prepareTransaction(tx).then(function (prepared) {
          var signIt;
          if (signer.keypair) { prepared.sign(signer.keypair); signIt = Promise.resolve(prepared); }
          else signIt = loadFreighter().then(function (api) {
            escrowNote(esc(label) + " — review and approve in Freighter. Nothing is signed until you approve there.");
            return api.signTransaction(prepared.toXDR(), { address: signer.address,
              networkPassphrase: Sdk.Networks.TESTNET });
          }).then(function (r) {
            if (r.error || !r.signedTxXdr) throw freighterError(r, "Freighter declined to sign.");
            if (r.signerAddress && r.signerAddress !== signer.address)
              throw new Error("Freighter signed with a different account; not submitting.");
            var signed = Sdk.TransactionBuilder.fromXDR(r.signedTxXdr, Sdk.Networks.TESTNET);
            if (signed.source !== signer.address || (signed.operations || []).length !== 1)
              throw new Error("Signed transaction does not match the escrow call; not submitting.");
            return signed;
          });
          return signIt.then(function (signed) {
            escrowNote(esc(label) + " — submitting to Stellar testnet…");
            return rpc.sendTransaction(signed).then(function (sent) {
              if (sent.status === "ERROR") throw new Error("RPC rejected the transaction.");
              var tries = 0;
              var poll = function () {
                return rpc.getTransaction(sent.hash).then(function (got) {
                  if (got.status === "NOT_FOUND" && ++tries < 40)
                    return new Promise(function (res) { setTimeout(res, 1500); }).then(poll);
                  if (got.status !== "SUCCESS") throw new Error("Transaction " + got.status.toLowerCase() + " on testnet.");
                  var retval = null;
                  try { retval = got.returnValue ? Sdk.scValToNative(got.returnValue) : null; } catch (e) {}
                  return { hash: sent.hash, ledger: got.ledger, returnValue: retval, via: signer.via };
                });
              };
              return poll();
            });
          });
        });
      });
    });
  }
  function escrowDone(label, result) {
    escrowNote('<span class="ok">' + esc(label) + ' done</span> via ' + esc(result.via) +
      ' · ledger ' + esc(result.ledger) + ' · <a href="https://stellar.expert/explorer/testnet/tx/' +
      esc(result.hash) + '" target="_blank" rel="noopener">view transaction</a>');
    return refreshEscrowStatus(true);
  }
  function escrowFail(label, e) {
    escrowNote('<span class="err">' + esc(label) + " failed:</span> " + esc(e.message || e));
  }

  // Bare SAC transfer finder: scan Soroban RPC getEvents for SAC transfer
  // events to this registry carrying this share's to_muxed_id, excluding
  // txs that already credited a share (registry paid/bareclaim events).
  // Detection only — crediting needs organizer+payer claim_bare co-sign.
  function escrowFindBare(index, btn) {
    var receipt = state.receipt;
    var billId = state.escrow.billId;
    if (billId == null || !receipt) return;
    btn.disabled = true;
    escrowNote("Scanning Soroban RPC events for a bare transfer to share " + (index + 1) + " W… address…");
    loadSdk().then(function (Sdk) {
      var rpc = new Sdk.rpc.Server(core.ESCROW_RPC);
      var info = core.assetInfo(receipt);
      var asset = info.code === "XLM" ? Sdk.Asset.native()
        : new Sdk.Asset(info.code, core.USDC_ISSUERS.testnet);
      var sac = asset.contractId(Sdk.Networks.TESTNET);
      var sym = Sdk.xdr.ScVal.scvSymbol("transfer").toXDR("base64");
      var toTopic = Sdk.nativeToScVal(state.escrow.contractId, { type: "address" }).toXDR("base64");
      return rpc.getLatestLedger().then(function (latest) {
        var start = Math.max(1, latest.sequence - 20000);
        var scan = function (filters) {
          return rpc.getEvents({ startLedger: start, endLedger: latest.sequence, limit: 1000, filters: filters });
        };
        return Promise.all([
          scan([{ type: "contract", contractIds: [sac], topics: [[sym, "*", toTopic, "*"]] }]),
          scan([{ type: "contract", contractIds: [state.escrow.contractId] }]),
        ]).then(function (all) {
          var credited = {};
          all[1].events.forEach(function (ev) {
            var kind = null;
            try { kind = Sdk.scValToNative(ev.topic[0]); } catch (e) {}
            if (kind === "paid" || kind === "bareclaim" || kind === "barecover") credited[ev.txHash] = true;
          });
          var wantMux = core.escrowMuxId(billId, index);
          var found = [];
          all[0].events.forEach(function (ev) {
            var value = null;
            try { value = Sdk.scValToNative(ev.value); } catch (e) {}
            if (!value || typeof value !== "object" || value.to_muxed_id == null) return;
            if (String(value.to_muxed_id) !== wantMux || credited[ev.txHash]) return;
            var from = null;
            try { from = Sdk.scValToNative(ev.topic[1]); } catch (e) {}
            found.push({ txHash: ev.txHash, eventId: ev.id, ledger: ev.ledger, from: from,
              to: state.escrow.contractId, amountStroops: String(value.amount),
              muxId: String(value.to_muxed_id) });
          });
          // Exclude already-claimed evidence (claim is a later tx, so ask
          // the contract bare_claim_used for each candidate).
          var checkClaimed = function (list) {
            if (!list.length) return Promise.resolve(list);
            return sourceAccount(Sdk, receipt.destination, 2).then(function (account) {
              return Promise.all(list.map(function (ev) {
                var contract = new Sdk.Contract(state.escrow.contractId);
                return sha256Hex(core.bareEvidenceInput(ev.txHash, ev.eventId) || ev.txHash)
                  .then(function (evidenceHex) {
                var bytes = BufferFromHex(evidenceHex);
                var tx = new Sdk.TransactionBuilder(account,
                    { fee: "1000000", networkPassphrase: Sdk.Networks.TESTNET })
                  .addOperation(contract.call("bare_claim_used",
                    Sdk.nativeToScVal(bytes, { type: "bytes" })))
                  .setTimeout(60).build();
                return rpc.simulateTransaction(tx).then(function (sim) {
                  if (Sdk.rpc.Api.isSimulationError(sim)) return ev;
                  return Sdk.scValToNative(sim.result.retval) ? null : ev;
                }).catch(function () { return ev; });
                  });
              })).then(function (checked) { return checked.filter(Boolean); });
            }).catch(function () { return list; });
          };
          return checkClaimed(found).then(function (found) {
          if (!found.length) {
            escrowNote("No bare transfer to this share found in the last 20,000 ledgers (~28 hours of RPC event retention). " +
              "If you sent one earlier, the JSON API /api/bare-transfers?fromLedger=… scans an older retained range. Paying with the buttons above (pay_muxed) credits instantly and trustlessly.");
            return;
          }
          var html = found.map(function (ev) {
            var plan = core.bareClaimPlan(receipt, billId, index, ev, state.escrow.contractId);
            return '<span class="ok">Bare transfer detected</span> (not yet credited): ' +
              esc(plan.amount) + " " + esc(receipt.asset) + " from <span class=\"mono\">" +
              esc(String(ev.from).slice(0, 8)) + "…</span> · ledger " + esc(ev.ledger) +
              ' · <a href="https://stellar.expert/explorer/testnet/tx/' + esc(ev.txHash) +
              '" target="_blank" rel="noopener">evidence tx</a>. ' +
              (plan.ok
                ? "To credit it, organizer " +
                  "<span class=\"mono\">" + esc(String(plan.organizer).slice(0, 8)) + "…</span> and payer co-sign " +
                  '<span class="mono">claim_bare(' + esc(plan.billId) + ", " + esc(plan.index) + ", payer, " +
                  esc(plan.amountStroops) + ", sha256(evidenceInput))</span> — capped by unaccounted excess, " +
                  "evidence sha256(txHash:eventId) single-use. If this bill is already released/voided/expired, " +
                  "the same co-sign calls recover_bare and the funds return to the payer. "
                : '<span class="err">Cannot claim: ' + esc(plan.errors.join("; ")) + "</span> ") +
              "Verify the evidence tx really is your bare transfer before co-signing.";
          }).join("<br>");
          escrowNote(html);
          });
        });
      });
    }).catch(function (e) {
      escrowNote('<span class="err">Bare-transfer scan failed:</span> ' + esc(e.message || e));
    }).finally(function () { btn.disabled = false; });
  }
  function escrowCreate(btn) {
    var receipt = state.receipt;
    var plan = core.escrowPlan(receipt, state.escrow.contractId);
    if (!plan.canCreate) { escrowNote('<span class="err">' + esc(plan.reason) + "</span>"); return; }
    var demo = state.demoDestKey && state.demoDestKey.publicKey() === plan.organizer;
    btn.disabled = true;
    escrowInvoke("create_bill", function (Sdk) {
      var asset = plan.asset === "XLM" ? Sdk.Asset.native() : new Sdk.Asset(plan.asset, plan.issuer);
      return [Sdk.nativeToScVal(plan.organizer, { type: "address" }),
        Sdk.nativeToScVal(asset.contractId(Sdk.Networks.TESTNET), { type: "address" }),
        Sdk.nativeToScVal(plan.destination, { type: "address" }),
        Sdk.xdr.ScVal.scvVec(plan.sharesStroops.map(function (s) {
          return Sdk.nativeToScVal(BigInt(s), { type: "i128" }); })),
        Sdk.nativeToScVal(BigInt(plan.expiry), { type: "u64" })];
    }, demo ? "demo-organizer" : "freighter", plan.organizer, "Create escrow bill")
      .then(function (result) {
        state.escrow.billId = String(result.returnValue);
        state.escrow.status = null;
        history.replaceState(null, "", "?r=" + state.token + "&escrow=" + state.escrow.billId);
        renderEscrow();
        return escrowDone("Escrow bill #" + state.escrow.billId + " created", result);
      }).catch(function (e) { escrowFail("Create escrow bill", e); })
      .finally(function () { btn.disabled = false; });
  }
  function escrowPay(index, mode, btn) {
    var receipt = state.receipt;
    var billId = state.escrow.billId;
    if (billId == null) return;
    if (receipt.voidedAt) { escrowNote('<span class="err">This receipt is voided — do not pay it.</span>'); return; }
    var share = BigInt(receipt.participants[index].shareStroops);
    var paid = state.escrow.status ? BigInt(state.escrow.status.paid[index] || "0") : 0n;
    var remaining = share - paid;
    if (remaining <= 0n) { escrowNote("This share is already covered in escrow."); return; }
    if (mode === "demo" && receipt.asset !== "XLM") {
      escrowNote('<span class="err">USDC into escrow needs Freighter with testnet USDC (official Circle faucet). The classic receipt above has a guided USDC demo payer that prepares the trustline for you.</span>'); return;
    }
    btn.disabled = true;
    escrowPayInner(index, mode, remaining, btn);
  }
  function escrowPayInner(index, mode, remaining, btn) {
    // pay_muxed needs the payer address inside the call, so resolve the
    // signer first, then invoke with that exact payer.
    var receipt = state.receipt;
    var billId = state.escrow.billId;
    var signerPromise = mode === "demo" ? escrowSigner("demo-payer", null)
      : escrowSigner("freighter", null);
    signerPromise.then(function (signer) {
      state.escrow.pendingSigner = signer;
      return escrowInvokeWithSigner("pay_muxed", function (Sdk) {
        var w = wAddress(Sdk, state.escrow.contractId, billId, index);
        return [Sdk.nativeToScVal(signer.address, { type: "address" }),
          Sdk.Address.fromString(w).toScVal(),
          Sdk.nativeToScVal(remaining, { type: "i128" })];
      }, signer, "Pay " + receipt.participants[index].name + " share into escrow (" +
        core.stroopsToXlm(remaining.toString()) + " " + receipt.asset + ", zero memo)");
    }).then(function (result) {
      return escrowDone("Paid into escrow", result);
    }).catch(function (e) { escrowFail("Pay into escrow", e); })
      .finally(function () { btn.disabled = false; });
  }
  function escrowInvokeWithSigner(fn, buildArgs, signer, label) {
    // Same pipeline as escrowInvoke but with a pre-resolved signer (the
    // payer address is an argument of pay_muxed).
    var receipt = state.receipt;
    if (!receipt || core.networkOf(receipt) !== "testnet")
      return Promise.reject(new Error("Escrow is testnet-only in this build."));
    return loadSdk().then(function (Sdk) {
      var rpc = new Sdk.rpc.Server(core.ESCROW_RPC);
      return sourceAccount(Sdk, signer.address).then(function (account) {
        var contract = new Sdk.Contract(state.escrow.contractId);
        var tx = new Sdk.TransactionBuilder(account,
            { fee: "1000000", networkPassphrase: Sdk.Networks.TESTNET })
          .addOperation(contract.call.apply(contract, [fn].concat(buildArgs(Sdk))))
          .setTimeout(180).build();
        escrowNote(esc(label) + " — simulating on Soroban RPC…");
        return rpc.prepareTransaction(tx).then(function (prepared) {
          var signIt;
          if (signer.keypair) { prepared.sign(signer.keypair); signIt = Promise.resolve(prepared); }
          else signIt = loadFreighter().then(function (api) {
            escrowNote(esc(label) + " — review and approve in Freighter.");
            return api.signTransaction(prepared.toXDR(), { address: signer.address,
              networkPassphrase: Sdk.Networks.TESTNET });
          }).then(function (r) {
            if (r.error || !r.signedTxXdr) throw freighterError(r, "Freighter declined to sign.");
            if (r.signerAddress && r.signerAddress !== signer.address)
              throw new Error("Freighter signed with a different account; not submitting.");
            var signed = Sdk.TransactionBuilder.fromXDR(r.signedTxXdr, Sdk.Networks.TESTNET);
            if (signed.source !== signer.address || (signed.operations || []).length !== 1)
              throw new Error("Signed transaction does not match the escrow call; not submitting.");
            return signed;
          });
          return signIt.then(function (signed) {
            escrowNote(esc(label) + " — submitting to Stellar testnet…");
            return rpc.sendTransaction(signed).then(function (sent) {
              if (sent.status === "ERROR") throw new Error("RPC rejected the transaction.");
              var tries = 0;
              var poll = function () {
                return rpc.getTransaction(sent.hash).then(function (got) {
                  if (got.status === "NOT_FOUND" && ++tries < 40)
                    return new Promise(function (res) { setTimeout(res, 1500); }).then(poll);
                  if (got.status !== "SUCCESS") throw new Error("Transaction " + got.status.toLowerCase() + " on testnet.");
                  var retval = null;
                  try { retval = got.returnValue ? Sdk.scValToNative(got.returnValue) : null; } catch (e) {}
                  return { hash: sent.hash, ledger: got.ledger, returnValue: retval, via: signer.via };
                });
              };
              return poll();
            });
          });
        });
      });
    });
  }
  function escrowRelease(btn) {
    btn.disabled = true;
    escrowInvoke("release", function (Sdk) {
      return [Sdk.nativeToScVal(BigInt(state.escrow.billId), { type: "u64" })];
    }, "any", null, "Release escrow to collector")
      .then(function (r) { return escrowDone("Released " + core.stroopsToXlm(String(r.returnValue)) + " " + state.receipt.asset + " to collector", r); })
      .catch(function (e) { escrowFail("Release", e); })
      .finally(function () { btn.disabled = false; });
  }
  function escrowRefund(index, btn) {
    btn.disabled = true;
    escrowInvoke("refund_excess", function (Sdk) {
      return [Sdk.nativeToScVal(BigInt(state.escrow.billId), { type: "u64" }),
        Sdk.nativeToScVal(index, { type: "u32" })];
    }, "any", null, "Refund excess to contributors")
      .then(function (r) { return escrowDone("Refunded excess " + core.stroopsToXlm(String(r.returnValue)) + " " + state.receipt.asset + " to contributors (last-in)", r); })
      .catch(function (e) { escrowFail("Refund excess", e); })
      .finally(function () { btn.disabled = false; });
  }
  function escrowVoid(btn) {
    var plan = core.escrowPlan(state.receipt, state.escrow.contractId);
    if (!window.confirm("Void this escrow bill? Every contributor is refunded exactly what they paid, on-chain. This cannot be undone.")) return;
    var demo = state.demoDestKey && state.demoDestKey.publicKey() === plan.organizer;
    btn.disabled = true;
    escrowInvoke("void", function (Sdk) {
      return [Sdk.nativeToScVal(BigInt(state.escrow.billId), { type: "u64" })];
    }, demo ? "demo-organizer" : "freighter", plan.organizer, "Void escrow (refund everyone)")
      .then(function (r) { return escrowDone("Voided; refunded " + core.stroopsToXlm(String(r.returnValue)) + " " + state.receipt.asset + " to contributors", r); })
      .catch(function (e) { escrowFail("Void escrow", e); })
      .finally(function () { btn.disabled = false; });
  }
  function refreshEscrowStatus(manual) {
    var receipt = state.receipt;
    if (!receipt || state.escrow.billId == null || !state.escrow.contractId) return Promise.resolve();
    if (core.networkOf(receipt) !== "testnet") return Promise.resolve();
    return loadSdk().then(function (Sdk) {
      var rpc = new Sdk.rpc.Server(core.ESCROW_RPC);
      var sources = [receipt.destination, receipt.organizer,
        state.wallet && state.wallet.address,
        state.demoDestKey && state.demoDestKey.publicKey()].filter(Boolean);
      var trySource = function (i) {
        if (i >= sources.length) throw new Error("no funded account available to simulate escrow status");
        return sourceAccount(Sdk, sources[i], 2).catch(function () { return trySource(i + 1); });
      };
      return trySource(0).then(function (account) {
        var contract = new Sdk.Contract(state.escrow.contractId);
        var tx = new Sdk.TransactionBuilder(account,
            { fee: "1000000", networkPassphrase: Sdk.Networks.TESTNET })
          .addOperation(contract.call("status",
            Sdk.nativeToScVal(BigInt(state.escrow.billId), { type: "u64" })))
          .setTimeout(60).build();
        return rpc.simulateTransaction(tx).then(function (sim) {
          if (Sdk.rpc.Api.isSimulationError(sim)) throw new Error("escrow status simulation failed");
          var v = Sdk.scValToNative(sim.result.retval);
          state.escrow.status = { paid: v[0].map(String), totalPaid: String(v[1]),
            totalDue: String(v[2]), settled: !!v[3], voided: !!v[4], released: !!v[5] };
          renderEscrow();
        });
      });
    }).catch(function (e) {
      if (manual) escrowNote('<span class="err">Escrow status read failed:</span> ' + esc(e.message || e));
    });
  }

  // ---------- verify ----------
  $("verify-form").addEventListener("submit", function (ev) {
    ev.preventDefault(); $("verify-error").textContent = "";
    var hash = $("f-tx").value.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hash)) { $("verify-error").textContent = "Enter a 64-character hex transaction hash."; return; }
    var btn = $("verify-btn"); btn.disabled = true; btn.textContent = "Reading Horizon…";
    horizonJson("/transactions/" + hash).then(function (tx) {
      return paymentsInTx(tx).then(function (payments) {
        var html = "<h3>" + (tx.successful ? '<span class="ok">Successful</span>' : '<span class="err">Failed</span>') +
          " · ledger " + esc(tx.ledger) + " · " + esc(tx.created_at) + "</h3>" +
          payments.map(function (p) {
            return '<p class="note">' + esc(core.stroopsToXlm(p.amountStroops)) + " XLM · " +
              esc(p.from.slice(0, 8)) + "… → " + esc(p.to.slice(0, 8)) + "… (" + esc(p.type) + ")</p>";
          }).join("") +
          '<p class="note mono">memo ' + esc(tx.memo_type) + (memoHexOf(tx) ? " " + esc(memoHexOf(tx)) : "") + "</p>";
        if (state.receipt) {
          var verdict = core.classifyTx(state.receipt, state.memos.participantMemos, payments,
            state.status ? state.status.countedPayments.filter(function (p) { return p.txHash !== hash; })
              .map(function (p) { return p.txHash + ":" + p.opId; }) : []);
          html += '<p class="note"><strong>Verdict for the open receipt: ' + esc(verdict.verdict) + "</strong>" +
            (verdict.participant ? " — " + esc(verdict.participant) + " paid " + esc(core.stroopsToXlm(verdict.paidStroops)) +
              " of " + esc(core.stroopsToXlm(verdict.dueStroops)) + " XLM in this transaction" : "") +
            (verdict.detail ? " (" + esc(verdict.detail.join("; ")) + ")" : "") + "</p>";
        } else html += '<p class="note">Open a receipt link to classify this payment against a bill.</p>';
        html += '<p class="note"><a href="' + (state.receipt ? core.networkInfo(state.receipt).explorer : "https://stellar.expert/explorer/testnet") + '/tx/' + esc(hash) + '" target="_blank" rel="noopener">Open in Stellar Expert ↗</a></p>';
        var box = $("verify-result"); box.className = "result show"; box.innerHTML = html;
      });
    }).catch(function (e) {
      $("verify-error").textContent = e.status === 404
        ? "Transaction not found on " + (state.receipt ? core.networkOf(state.receipt) : "testnet") + " — check the hash and network." : "Horizon read failed: " + e.message;
    }).finally(function () { btn.disabled = false; btn.textContent = "Verify on Horizon"; });
  });


  // ---------- signed webhook tester (stateless; server signs+delivers) ----------
  var webhookForm = $("webhook-form");
  if (webhookForm) webhookForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var note = $("webhook-note"), btn = $("webhook-btn");
    var callbackUrl = ($("f-webhook-url").value || "").trim();
    if (!state.token) { note.textContent = "Open or create a receipt first — the event is built from its link token."; return; }
    var policy = core.webhookUrlPolicy(callbackUrl);
    if (!policy.ok) { note.textContent = policy.error + "."; return; }
    btn.disabled = true; note.textContent = "Recomputing settlement from Horizon and delivering…";
    fetch("api/webhook/deliver", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ r: state.token, callbackUrl: callbackUrl,
        previousSettledStroops: state.status ? state.status.totalPaidStroops : undefined }) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j }; }); })
      .then(function (out) {
        if (out.j.delivery && out.j.delivery.delivered)
          note.textContent = "Delivered " + out.j.event.type + " (idempotency " + out.j.idempotencyKey +
            "); receiver answered " + out.j.delivery.receiverStatus + ".";
        else if (out.j.delivery)
          note.textContent = "Not accepted (" + (out.j.delivery.receiverStatus || out.j.delivery.error || "no response") +
            ") — re-trigger from your cron; nothing was stored here to retry for you.";
        else note.textContent = out.j.error || ("Server answered " + out.status + ".");
      })
      .catch(function () {
        note.textContent = "No Orbit Receipt server here (static host): signed delivery needs the Node server with ORBIT_WEBHOOK_SECRET set. The event format + receiver code are in docs/INTEGRATION.md.";
      })
      .finally(function () { btn.disabled = false; });
  });

  // ---------- boot: language, PWA, offline ----------
  applyLang();
  var langBtn = $("lang-toggle");
  if (langBtn) langBtn.onclick = function () { LANG = LANG === "id" ? "en" : "id"; applyLang(); if (state.receipt) renderReceipt(state.status); };
  function syncOnline() {
    var bar = $("offline-bar");
    if (bar) { bar.hidden = navigator.onLine; bar.textContent = t("offline"); }
  }
  window.addEventListener("online", syncOnline); window.addEventListener("offline", syncOnline); syncOnline();
  if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0)
    navigator.serviceWorker.register("sw.js").catch(function () {});
  var deferredInstall = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault(); deferredInstall = e;
    var b = $("install-btn"); if (b) b.hidden = false;
  });
  var walletBtn = $("wallet-btn");
  if (walletBtn) walletBtn.onclick = function () {
    walletBtn.disabled = true;
    connectWallet().then(function (w) {
      if ($("f-destination") && !$("f-destination").value) $("f-destination").value = w.address;
      if ($("f-organizer") && !$("f-organizer").value) $("f-organizer").value = w.address;
    }).catch(function (e) {
      var note = $("wallet-note"); if (note) note.textContent = e.message;
    }).finally(function () { walletBtn.disabled = false; });
  };
  scheduleLocalReminders();
  var installBtn = $("install-btn");
  if (installBtn) installBtn.onclick = function () {
    if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; installBtn.hidden = true; }
  };

  // ---------- boot: receipt from link + live proof ----------
  var params = new URLSearchParams(location.search);
  if (params.get("escrow") && /^\d+$/.test(params.get("escrow"))) state.escrow.billId = params.get("escrow");
  if (params.get("r")) {
    try {
      var decoded = core.decodeToken(params.get("r"));
      memosFor(decoded.receipt).then(function (memos) {
        if (memos.receiptMemo !== decoded.memo) {
          $("receipt-sub").innerHTML = '<span class="err">This receipt link failed its integrity check — it was modified. Refusing to show settlement for it.</span>';
          return;
        }
        showReceipt(decoded.receipt, params.get("r"), memos, false);
        var p = params.has("p") ? Number(params.get("p")) : -1;
        if (Number.isInteger(p) && decoded.receipt.participants[p])
          $("receipt-sub").textContent += " · You are paying as " + decoded.receipt.participants[p].name + ".";
      });
    } catch (e) {
      $("receipt-sub").innerHTML = '<span class="err">Invalid receipt link: ' + esc(e.message) + "</span>";
    }
  }
  fetch("docs/escrow-proof.json").then(function (r) { return r.ok ? r.json() : null; })
    .then(function (proofEscrow) {
      var el = $("escrow-status"); if (!el) return;
      if (proofEscrow && proofEscrow.contractId) { state.escrow.contractId = proofEscrow.contractId; renderEscrow();
        el.innerHTML = 'Registry testnet contract <span class="mono">' +
        esc(proofEscrow.contractId.slice(0, 12)) + "…</span> — " + esc(proofEscrow.summary || "see docs/escrow-proof.json"); }
      else el.textContent = "Contract source + simulation are in the repo; no deployment is claimed until docs/escrow-proof.json records one.";
    }).catch(function () {
      var el = $("escrow-status");
      if (el) el.textContent = "Contract source + simulation are in the repo; no deployment is claimed until docs/escrow-proof.json records one.";
    });
  fetch("proof.json").then(function (r) { return r.ok ? r.json() : null; }).then(function (proof) {
    if (!proof) return;
    var tx = proof.txHash || (proof.payments && proof.payments[0] && proof.payments[0].txHash);
    if (tx) {
      $("hero-proof").innerHTML = 'Proof tx <a href="https://stellar.expert/explorer/testnet/tx/' + esc(tx) + '">' + esc(tx.slice(0, 16)) + "…</a>";
      $("proof-line").innerHTML = 'Live proof: <a href="https://stellar.expert/explorer/testnet/tx/' + esc(tx) + '">' + esc(tx.slice(0, 16)) + "…</a>";
      if (!$("f-tx").value) $("f-tx").value = tx;
    }
    if (proof.receipt && proof.token && !params.get("r") && !state.receipt && !state.demoDestKey) {
      memosFor(proof.receipt).then(function (memos) {
        if (!state.receipt && !state.demoDestKey) showReceipt(proof.receipt, proof.token, memos, false);
      });
    }
  }).catch(function () {});
})();
