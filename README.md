# Orbit Receipt — split the bill, the link is the receipt

**Judges start here (60 seconds):** open the [live demo](https://ilhamrafli2.github.io/orbit-receipt/), click
**"Try the 60-second demo bill"**, then **"Pay with demo payer"** on any
share. A throwaway Friendbot-funded testnet account pays that share with
its memo hash, and the receipt flips that person to **paid** from live
Horizon data. No wallet, no extension, no account, no server memory.

**Live demo:** https://ilhamrafli2.github.io/orbit-receipt/ · **Repo:** https://github.com/ilhamrafli2/orbit-receipt · **Video (21s):** https://github.com/ilhamrafli2/orbit-receipt/blob/main/docs/ui-iter11-demo.mp4

**Proof at a glance:** 5-tx classic proof settled exactly 10/10 XLM · 19-tx Soroban escrow registry (CAP-0084 W… per share, bare-transfer claim/recover) · 67 groups / 708 assertions · cargo 40/40 · signed webhook + caller retry SDK/templates · EN/ID bill assistant (equal/custom/percent) + CLI + judge panel + live badge embed + recurring series + unsigned payout XDR · video: [`docs/ui-demo.mp4`](docs/ui-demo.mp4) (real UI, captions + chapters) · [`docs/ui-escrow-demo.mp4`](docs/ui-escrow-demo.mp4) · [`docs/ui-iter11-demo.mp4`](docs/ui-iter11-demo.mp4) (percent assistant → badge/payout/series, captions in `docs/ui-iter11-demo.vtt`) · share card [`docs/share-card.png`](docs/share-card.png).

![Orbit Receipt UI — real headless capture of the live app](docs/ui-desktop.png)

![Orbit Receipt proof card](docs/receipt-proof.png)

Split a bill with friends, settle it on Stellar, and prove who paid with a
receipt link anyone can verify. Built for **Stellar Hacks: Full Orbit**
(Dec 2026) by StamfordZkc. Everything runs on **Stellar testnet**;
test XLM/USDC has no value.

## Why this exists

Group bills fail on proof, not arithmetic: someone says "I paid", the
collector cannot tell which transfer was for which bill, and the app that
remembered the split is gone. Payment-link tools mostly split money
*out* to recipients or reconcile a single invoice. Orbit Receipt collects
*in* from many payers for one bill — and needs no server to remember it:

1. **The link is the bill.** Title, total, destination, participants,
   shares, nonce and expiry are encoded in the share-link token with an
   integrity hash. Edit one character and verification refuses.
2. **The memo is the binding.** Person *i* pays with memo hash
   `sha256(canonical bill + "payer:i")`, carried automatically by their
   SEP-7 QR — nobody types a memo. A payment therefore proves both the
   exact bill and whose share it settles.
3. **Horizon is the witness.** Status scans the destination's payment
   operations (up to 10,000, newest-first, stopping once a page predates
   the bill; browser polls are incremental), matches participant memos,
   dedupes replays by transaction + operation, and sums integer stroops —
   never floats.
   Each person is classified **unpaid / partial / paid / overpaid**;
   a single transaction classifies as **underpaid / exact / overpaid /
   duplicate / no-match**.

If this site disappears, the link plus the chain still prove settlement.

![Who paid? Horizon answers](docs/status-board.png)

## Live testnet proof (25 Dec 2026)

A 10 XLM bill split equally across 4 people (2.5 XLM each), paid five
different ways on purpose. Reproduce with `npm run demo`, or verify the
recorded receipt from its token alone: `GET /api/status?r=<token>` on a
fresh server (token in [`proof.json`](proof.json)).

| Payer | Case | Amount | Ledger | Transaction |
|---|---|---:|---:|---|
| Ana | exact (creates destination) | 2.5 XLM | 6433342 | [`d77e5a2ff04c4668…`](https://stellar.expert/explorer/testnet/tx/d77e5a2ff04c466805be1daec026afbf6bd51e29218f03a09cd80d8da9ff2b77) |
| Ben | partial 1 of 2 | 1 XLM | 6433343 | [`a28b22967f6c7b87…`](https://stellar.expert/explorer/testnet/tx/a28b22967f6c7b876021ed464b796bae1cd6318023547f31f7fb944f43fd3ba7) |
| Ben | partial 2 of 2 (completes) | 1.5 XLM | 6433344 | [`add19554a89e4ec5…`](https://stellar.expert/explorer/testnet/tx/add19554a89e4ec58d5aaffafa0c85c65b491a091c21d527f70fd94aea230122) |
| Citra | overpaid by 0.5 | 3 XLM | 6433345 | [`a1d423afb3788b00…`](https://stellar.expert/explorer/testnet/tx/a1d423afb3788b009609fd5aefb05333d27071f57695726931be50bce7b649d0) |
| Dimas | underpaid by 0.5 | 2 XLM | 6433346 | [`17fb7967b39bce00…`](https://stellar.expert/explorer/testnet/tx/17fb7967b39bce00d869f3753f78d4b2368959a15cdd393499aeb29398f29a81) |

Result read back from Horizon: **Ana paid · Ben paid (1 + 1.5) · Citra
overpaid (3) · Dimas partial (2) · total settled exactly 10/10 XLM.**
Ana's payment also created the previously unfunded destination account.
A 36-second proof-replay video rendered from this on-chain data is in
[`docs/proof-replay.mp4`](docs/proof-replay.mp4); the cards above are
rendered from `proof.json` and labelled as such (not screenshots).
Real UI captures (headless Chrome against the local app, live Horizon
status) are in [`docs/ui-desktop.png`](docs/ui-desktop.png),
[`docs/ui-mobile.png`](docs/ui-mobile.png) and
[`docs/ui-receipt.png`](docs/ui-receipt.png) (proof receipt showing
paid/paid/overpaid/partial, settled exactly 10/10), plus a real UI
screencasts in [`docs/ui-escrow-demo.mp4`](docs/ui-escrow-demo.mp4) and [`docs/ui-demo.mp4`](docs/ui-demo.mp4) (WebVTT captions alongside each): demo bill →
demo payer pays on testnet → badge flips to paid → verify verdict.

## Who it is for

Roommates splitting rent and utilities, households splitting groceries,
friends splitting a team dinner, small communities and clubs collecting
dues — anywhere one person fronts a bill and several people owe a share.
Incumbent split apps (Splitwise-style ledgers, chat threads, cash) record
who *should* pay inside one company's database; settlement and proof live
elsewhere. Orbit Receipt makes the share link itself the ledger and
Stellar the settlement + proof layer: ~5-second finality, a 100-stroop
(0.00001 XLM) base fee paid by the payer, and a receipt that stays
verifiable even if the app disappears. Indicative USD **and IDR** values are shown in
the UI from CoinGecko with source and update time (stale prices are
labelled); settlement itself is always in the receipt asset.

## What it does

- **Create** equal or custom splits for 1–64 people, exact to the stroop
  (remainder stroops assigned deterministically; shares always sum to
  the total), in **XLM** or **Circle testnet USDC**
  (issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`,
  matched issuer-exact so fake USDC never counts).
- **Share** one receipt link, or a per-person pay link (`&p=<index>`).
- **Pay** by **Freighter** (connect, network-checked, signed transaction
  re-verified against the share before submit; keys never leave the
  extension), SEP-7 QR / wallet URI, copyable SEP-7 URI, or the zero-setup
  **demo payer** (throwaway testnet key in page memory, Friendbot-funded;
  for USDC it opens the Circle-issuer trustline itself, then the official
  Circle faucet captcha is the one human step before it pays the share —
  no captcha-free official USDC faucet exists, and no look-alike asset is
  ever substituted).
- **Escrow (optional custody)**: turn any testnet receipt into an escrow
  bill on the deployed Soroban registry — Freighter signs as organizer or
  the demo organizer key does — then each share is paid into escrow by its
  CAP-0084 `W...` address (zero memo), with release, per-contributor
  excess refunds, and organizer void refunding everyone exactly.
- **Track** per-person status live from Horizon (auto-refresh 15 s),
  including partial accumulation, overpayment, late-after-expiry flags,
  duplicate/replay rejection, and create-account first payments.
- **Verify** any transaction hash against the open receipt, export the
  receipt as JSON, or print it.
- **Void / cancel** statelessly: voiding mints a superseding link (void
  stamp bound into the integrity memo, pointing at the original receipt
  memo). The **organizer can sign the void** (SEP-53 message signing via
  Freighter — no transaction, no funds move, works on mainnet too); the
  signature is bound into the link and verified by browser and API, and
  unsigned voids are labelled as such. The original still verifies
  history; counted payments become a **refund plan** — exact SEP-7 refund
  payments back to the account that actually paid, for the collector to
  sign. Overpayment excess is refundable the same way without voiding.
  Honest limit: classic refunds are collector-signed, never automatic
  (automatic per-contributor refunds are the Soroban escrow below).
- **Expiry + reminders**: deadline state (active/closing/expired, late
  payments flagged), copyable share summary and per-person reminder
  messages in English and Indonesian, native share sheet, **local
  notifications** (service-worker displayed, scheduled on-device) and a
  **calendar (.ics) deadline event** with 1-day and 1-hour alarms
  (also `GET /api/reminder.ics?r=<token>`). There is no
  server push — no account, no push server — and the UI says so.
- **Mainnet read-only mode**: receipts can target mainnet; status/verify
  read mainnet Horizon with Circle's mainnet USDC issuer matched exact
  (testnet-issuer USDC never counts). No demo payer, no signing path —
  this build never moves mainnet funds.
- **PWA + offline shell**: installable (manifest + icons), service worker
  caches only the static shell — settlement status is never cached.
  EN/ID language toggle, keyboard/screen-reader affordances (skip link,
  aria-live status, progressbar role, focus outlines, reduced motion).
- **Stateless static app**: `index.html` + `core.js` + `app.js` run on any
  static host (GitHub Pages) and talk to Horizon directly. The optional
  Node server adds a JSON API and security headers; it stores nothing.

## Run it

```bash
npm install
npm test     # 67 test groups, 708 assertions, incl. live proof + mainnet read
npm start    # http://localhost:3000 (testnet)
npm run demo # fresh 4-person testnet proof, rewrites proof.json
```

Node ≥ 18. One dependency: `@stellar/stellar-sdk`. Environment: `PORT`
(default 3000), `HORIZON_URL`. The network is per-receipt: testnet
(full demo) or mainnet (read-only status/verify). Demo secret keys live
only in process/page memory and are never written to disk. No mainnet
funds are used anywhere. The static shell is ~51.2 KB gzipped (sum of parts)
(index+core+app+manifest+sw); SDK/QR/Freighter-API load lazily from CDN with pinned
Subresource Integrity hashes and a text fallback.

## Deploy (free, no card)

Two surfaces, because they have different jobs:

1. **Judge demo (always on):** the static shell. `.github/workflows/pages.yml`
   publishes only the public shell + `docs/` (no server code, tests, or
   drafts) to GitHub Pages on every push to `main`. It talks to Horizon
   directly, so the 60-second demo never waits for a sleeping server.
   Cloudflare Pages works the same way with the same staged folder.
2. **API / badge / signed webhook:** the Node server. `render.yaml` is a
   Render Blueprint for the Free web-service plan (`/health` health check;
   set `ORBIT_WEBHOOK_SECRET` in the dashboard only, never in git).
   Free services spin down after 15 minutes idle and take about a minute
   to wake — fine for API/badge/webhook callers, wrong for a judge's
   first click, which is why the demo link is the static build.
   Any Node >= 18 host works: `npm ci --ignore-scripts && npm start`
   (honours `PORT`).

## API (optional server)

| Route | Description |
|---|---|
| `POST /api/receipts` `{title,totalXlm,asset,destination,participants:[{name,address?,shareXlm?}]}` | Create a stateless receipt; returns token, share URL, per-person memo + SEP-7 URI |
| `GET /api/receipt?r=<token>` | Decode + integrity-check a receipt link |
| `GET /api/status?r=<token>&scan=&cursor=` | Per-person settlement from Horizon; `scanNextCursor` continues statelessly past the 10,000-payment window |
| `GET /api/escrow-status?bill=<id>&r=<token>&contributions=1` | Soroban escrow status as JSON (simulate-only read, per-share W… addresses, contributor audit + last-in excess preview) |
| `GET /api/escrow-plan?r=<token>&bill=<id>` | Escrow creation plan: organizer, shares, mux ids, W… addresses, USDC demo plan |
| `GET /api/bare-transfers?bill=&index=&r=<token>&fromLedger=` | Detect bare SAC transfers to a share W… address via `to_muxed_id` events (credited/claimed excluded, claim plan attached) |
| `GET /api/escrow-reconcile?r=<token>` | Registry balance vs accounted liabilities vs unaccounted excess (simulate-only) |
| `GET /api/reminder.ics?r=<token>` | Calendar deadline event (1-day + 1-hour alarms) |
| `GET /api/verify/:txHash?r=<token>` | Classify one transaction against a receipt |
| `POST /api/void` `{r, reason, voidedAt?, signer?, signature?}` | Mint a superseding void link; with signer+signature the SEP-53 organizer signature is verified (bad signature = 400) |
| `GET /api/price?asset=XLM\|USDC` | Indicative USD+IDR price (CoinGecko, cached 60 s, source + update time, stale-labelled) |
| `GET /api/refund-plan?r=<token>` | Exact SEP-7 refunds (overpayment excess, or all counted payments if voided) |
| `POST /api/webhook-event` `{r, previousSettledStroops?}` | Build current signed webhook event from Horizon (stateless; unsigned-labelled until operator sets `ORBIT_WEBHOOK_SECRET`) |
| `POST /api/parse-bill` `{text}` | Deterministic EN/ID bill-sentence preview (equal/custom; creates nothing, confirm before create) |
| `GET /api/receipt.csv?r=` | Accounting CSV, one row per counted payment (formula-injection guarded) |
| `GET /api/diagnostics` | Horizon testnet/mainnet + Soroban RPC reachability/latency (fixed URLs, no secrets) |
| `GET /api/badge.svg?r=` | Live settlement badge SVG for README/website embeds (recomputed from Horizon, 60s cache) |
| `GET /api/payout-plan?r=&to=G…:60,G…:40` | Unsigned payout split-out plan + XDR + SEP-7 tx link (collector signs; excess stays refundable) |
| `GET /api/series?r=&count=&intervalDays=` | Recurring period links, own memos per period |
| `POST /api/webhook/deliver` `{r, callbackUrl}` | Deliver signed event once to an https callback (HMAC-SHA256 `t.rawBody`, deterministic idempotency key, SSRF-guarded; caller cron drives retries) |
| `GET /api/openapi.json` | OpenAPI 3.0.3 spec, 21 paths (API is CORS-open, read-only chain data) |
| `GET /health` | Network, Horizon, custody/storage: none |
| `POST /requests`, `GET /verify/:txHash` | Legacy v1 single-request compat |

Errors are explicit: invalid input/tampered token `400`, oversized body
`413`, unknown transaction `404`, Horizon failure `502`, rate limit `429`.

## Architecture

- `core.js` — dependency-free shared core (browser + Node): exact stroop
  math, equal/custom split, canonical receipt, token encode/decode with
  integrity, SEP-7 URIs, settlement matching and classification.
- `app.js` — static browser app: local receipt creation, Horizon reads,
  QR (lazy CDN with text fallback), demo payer (lazy Stellar SDK CDN).
- `server.js` — optional zero-storage API server: static hosting, Horizon
  proxy with timeout/retry, CSP/security headers, per-IP rate limit.
- `demo.js` / `test.js` — reproducible testnet proof and test suite.
- `contracts/orbit-escrow/` — Soroban escrow **registry** (Rust,
  soroban-sdk 30), **deployed on testnet**
  (`CDH7TWMJQXDVRORA3W2LY7X2XYDUOX5DNLAJUJB2KW2PKZFP4RHKV2CX`; 19 tx,
  ledgers 6435976–6435994, `docs/escrow-proof.json`; v4/v3/v2/v1 proofs in
  `docs/escrow-proof-v4.json` / `-v3.json` / `-v2.json` / `-v1.json`): one contract escrows many bills, each
  share has a **CAP-0084 `W...` muxed address** (mux id = bill×64+index)
  paid via one `pay_muxed` signature, contributions tracked per
  contributor, release to the collector when settled, excess refunded
  to the contributors who overpaid (last-in), organizer void refunds
  every contributor exactly (paginated per share; settled bills cannot
  be voided). A bare SAC transfer straight to a W… address is detected
  from its `to_muxed_id` event and recovered via dual-attested
  `claim_bare` (organizer+payer, never the same account, capped by
  unaccounted excess from `reconcile()`, evidence
  sha256(txHash:eventId) single-use), or returned to the payer via
  `recover_bare` when the bill already released/voided/expired — proven
  on testnet in the v5 proof (bare tx ledger 6435980, claim 6435982,
  late bare after release 6435987, recover 6435988; double-claim,
  collapsed-attestation, claim-into-released and settled-void
  simulations rejected). The UI creates escrow bills from any
  testnet receipt (Freighter or demo organizer key) and wires
  pay/release/refund/void, and `GET /api/escrow-status` reads it as
  JSON. Integration: OpenAPI + CORS API, a zero-dependency MCP server
  (`mcp/server.js`, 6 tools incl. `orbit_parse_bill`), a zero-dependency CLI (`cli/orbit.js`: parse/create/inspect/status/escrow-plan/webhook-plan, never signs), and a stateless signed webhook
  (caller-triggered, HMAC-SHA256, deterministic idempotency,
  SSRF-guarded delivery, caller retry SDK `sdk/orbit-retry.js` with secret-rotation verify + dedupe store and cron/GitHub-Actions/systemd templates in `docs/templates/`; see `docs/INTEGRATION.md`). Hardened v3+v4+v5: per-bill persistent storage, expiry enforced on
  create/pay, self-address rejected, checked totals, accounted-
  liabilities tracking. `cargo test` 40/40 (iter8 +8 boundary/adversarial, iter9 +18 lifecycle/invariant incl. 128-contributor cap and a 60-step accounting invariant; contract code unchanged since the deployed v5 wasm);
  `contracts/escrow-sim.js`
  mirrors the registry for `npm test`.
- CI: GitHub Actions runs the full suite on Node 20 and 22, plus
  `cargo test` for the escrow contract.

## Security & privacy

Full threat model in [`SECURITY.md`](SECURITY.md). Short version: no
custody, no accounts, no database; the only server secret is the
optional webhook signing secret in the operator's environment. Anyone
with the receipt link can see the bill — that is what makes it publicly
verifiable, so do not put secrets in titles. Tampering with the link
breaks the integrity hash and the memo binding. Replay of the same
transaction/operation is counted once. Wrong destination, wrong asset or
issuer, failed transactions and foreign memos are rejected with reasons.
Demo payer keys are throwaway testnet keys; never send real funds to a
demo destination. Market sizing and prior art, sourced with uncertainty
left in, are in [`docs/MARKET.md`](docs/MARKET.md); the evaluated
Soroban registry + CAP-0084 design and proof are in
[`docs/SOROBAN-ROADMAP.md`](docs/SOROBAN-ROADMAP.md).

## Honest scope

Working: stateless multi-payer receipts, equal/custom stroop-exact
splits, XLM + Circle USDC (issuer-exact per network), Freighter wallet
pay + SEP-53 organizer-signed void, SEP-7 QR/URI, demo payer, per-person
live status (10,000-payment scan + stateless cursor continuation,
incremental polls), under/exact/over/
duplicate verification, void/cancel superseding links, refund plans,
expiry + EN/ID share/reminder messages, local notifications + calendar
reminders, indicative USD/IDR, mainnet read-only status/verify, PWA
offline shell, JSON export, print, static hosting, API, CI,
5-transaction testnet proof, real UI captures + screencast.

Not yet / limits: mainnet payments are read-only (Freighter may sign
void messages there, but this app never builds or submits a mainnet
payment); status scan window is the destination's latest 10,000 payment
operations per window (the API continues with `&cursor=`; the browser
poll is incremental);
classic-flow refunds are collector-signed, never automatic — automatic
per-contributor refunds are the Soroban escrow registry (deployed on
testnet, UI create/pay/release/refund/void + bare-transfer finder wired;
`pay_muxed` is the trustless payment path and a bare SAC transfer to a
W… address is recoverable only via dual-attested `claim_bare`/`recover_bare`
(never auto-credited; organizer-as-payer rejected so attestation cannot
collapse); escrow testnet-only, no audit claimed); fiat is indicative only; reminders are local +
calendar, no server push; USDC demo needs the one human Circle-faucet
captcha step (everything else is prepared); no traction is claimed —
seeded testnet data only, zero external users, zero revenue.

## Prior art, honestly

SEP-7 payment URIs, memo-hash reconciliation and URL-encoded invoices
exist in the Stellar ecosystem (e.g. KirimLink, MuxInvoice, Quittance,
SettleX), and Full Orbit entrants such as OrbitPay remove memos entirely
with Protocol 30 muxed contract addresses for revenue splits. Orbit
Receipt's twist is the opposite direction of money with the opposite
storage model: **many payers into one bill, zero server memory, and a
per-payer memo that binds the entire bill** — so the receipt stays
verifiable from the link alone, with no contract deployment and no
database to lose.

## License

MIT — see [`LICENSE`](LICENSE).
