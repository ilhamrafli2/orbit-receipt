# Orbit Receipt — BUIDL submission pack (Stellar Hacks: Full Orbit)

Deadline: 29 Dec 2026 20:00 UTC (30 Dec 03:00 WIB). Team: StamfordZkc.

## Fields

- **Name:** Orbit Receipt
- **Tagline:** Split a bill, settle it on Stellar, prove it with a receipt anyone can verify.
- **Repo:** https://github.com/ilhamrafli2/orbit-receipt (existing repo — update it, do not duplicate)
- **Live demo:** https://ilhamrafli2.github.io/orbit-receipt/ (GitHub Pages via .github/workflows/pages.yml — deterministic project-site URL; parent verifies it returns 200 after enabling Pages, swaps only if Cloudflare Pages is used instead; never a sleeping free Node host; Render API URL goes in the description only if deployed)
- **Video:** docs/ui-iter11-demo.mp4 (21s, newest: percent assistant EN/ID → receipt settled → live badge/payout → recurring series; captions docs/ui-iter11-demo.vtt) + docs/ui-escrow-demo.mp4 (escrow CAP-0084 flow) + docs/ui-demo.mp4 (classic flow) + docs/proof-replay.mp4 (36s proof replay, labelled render) Hosted: https://github.com/ilhamrafli2/orbit-receipt/blob/main/docs/ui-iter11-demo.mp4 — upload ui-iter11-demo.mp4 first if the form takes a file.
- **Tags:** Stellar, payments, split-bill, SEP-7, SEP-53, Freighter, Horizon, testnet, USDC, receipts, Soroban, CAP-0084, escrow, PWA

## Description (paste-ready)

Group bills fail on proof, not arithmetic: someone says "I paid", the
collector cannot tell which transfer was for which bill, and the app that
remembered the split is gone. Orbit Receipt collects from many payers for
one bill and needs no server to remember it.

The receipt link itself carries the bill — title, total, destination,
participants, shares, nonce, expiry — with an integrity hash, so editing
the link breaks verification. Each participant pays their exact share
(equal or custom, stroop-exact for 1-64 people, XLM or Circle testnet
USDC matched issuer-exact) with a per-person memo hash
sha256(canonical bill + payer index), carried automatically by a SEP-7
QR/wallet URI or by a zero-setup demo payer (throwaway Friendbot-funded
testnet account, keys only in page memory). Nobody types a memo.

Settlement is read live from Horizon: every participant is classified
unpaid / partial / paid / overpaid, partial payments accumulate,
duplicates/replays are counted once, wrong destination/asset/issuer and
failed transactions are rejected with reasons, and any single transaction
classifies as underpaid / exact / overpaid / duplicate / no-match against
the receipt. The app is fully static (works on GitHub Pages, talks to
Horizon directly); an optional Node server adds a JSON API and stores
nothing. No account, no database, no custody — if the site disappears,
the link plus the chain still prove who paid.

Live testnet proof (25 Dec 2026): a 10 XLM bill split equally across 4
people, paid five ways on purpose — Ana exact (creating the destination
account), Ben in two partial payments, Citra overpaid by 0.5, Dimas
underpaid by 0.5 — read back from Horizon as paid/paid/overpaid/partial,
settled exactly 10/10 XLM. Full hashes and the receipt token are in
proof.json; a fresh server verifies status from the token alone.

- Ana (exact (creates destination)): 2.5 XLM, ledger 6433342, https://stellar.expert/explorer/testnet/tx/d77e5a2ff04c466805be1daec026afbf6bd51e29218f03a09cd80d8da9ff2b77
- Ben (partial 1 of 2): 1 XLM, ledger 6433343, https://stellar.expert/explorer/testnet/tx/a28b22967f6c7b876021ed464b796bae1cd6318023547f31f7fb944f43fd3ba7
- Ben (partial 2 of 2 (completes)): 1.5 XLM, ledger 6433344, https://stellar.expert/explorer/testnet/tx/add19554a89e4ec58d5aaffafa0c85c65b491a091c21d527f70fd94aea230122
- Citra (overpaid by 0.5): 3 XLM, ledger 6433345, https://stellar.expert/explorer/testnet/tx/a1d423afb3788b009609fd5aefb05333d27071f57695726931be50bce7b649d0
- Dimas (underpaid by 0.5): 2 XLM, ledger 6433346, https://stellar.expert/explorer/testnet/tx/17fb7967b39bce00d869f3753f78d4b2368959a15cdd393499aeb29398f29a81

Pay from Freighter (network-checked; the signed transaction is
re-verified against the share before submit) or SEP-7 QR. Voiding mints
a superseding link the organizer can sign with SEP-53 message signing
(verified in browser + API; unsigned voids labelled), and counted
payments become an exact refund plan (SEP-7 refunds to the paying
account, collector-signed in the classic flow). Status scans up to
10,000 destination payment operations per window with early stop,
incremental polls, and a stateless cursor to continue into older pages;
escrow status is readable as JSON (GET /api/escrow-status, /api/bare-transfers, /api/escrow-reconcile). Indicative USD/IDR values carry CoinGecko source + timestamp.
Expiry/reminder/share in EN+ID, local notifications + calendar (.ics)
reminders (no server push); mainnet receipts are read-only for payments
(status/verify on mainnet Horizon, Circle mainnet USDC issuer-exact);
installable PWA whose service worker caches only the shell, never
settlement status. When a group wants custody instead of trust, one
deployed Soroban registry contract (contracts/orbit-escrow,
CDH7TWMJQXDVRORA3W2LY7X2XYDUOX5DNLAJUJB2KW2PKZFP4RHKV2CX) escrows many
bills: create an escrow bill from any receipt in the UI (Freighter signs
as organizer, or the demo organizer key), each share gets a CAP-0084
muxed W... address (mux id = bill*64+index, zero memo), contributors pay
into escrow with one pay_muxed signature, release pays the collector
once settled, overpayment excess refunds to the contributors who
overpaid (last-in attribution), and an organizer void refunds every
contributor exactly what they paid. Testnet proof: 19 transactions (v5: per-bill storage, expiry enforced, bare-transfer claim + recover),
ledgers 6435976-6435994, including a bare SAC transfer to a share W... address recovered via dual-attested claim_bare (evidence sha256(txHash:eventId), collapsed attestation + double-claim rejected) and a late bare transfer after release returned to its payer via recover_bare
— full record in docs/escrow-proof.json, design in
docs/SOROBAN-ROADMAP.md. Honest edge: a bare SAC transfer to a W...
address is never auto-credited; it is detected from its to_muxed_id
event (UI finder + GET /api/bare-transfers) and recovered only via
organizer+payer dual-attested claim_bare/recover_bare (never the same
account), capped by unaccounted excess and single-use evidence.
pay_muxed stays the trustless path. Integration: CORS-open JSON API +
OpenAPI spec (21 paths) + zero-dependency MCP server (6 tools) + CLI + EN/ID bill assistant (deterministic, confirm-before-create) + judge one-screen panel + Percent splits (assistant/form/API/CLI/MCP), recurring series links, live badge embed, unsigned payout XDR plan, share-card PNG. accounting CSV + diagnostics +
stateless signed webhook + caller retry SDK/templates (cron, GitHub Actions, systemd; secret-rotation verify, dedupe store): your cron triggers, server recomputes from
Horizon, signs HMAC-SHA256 (t.rawBody), delivers once to your https
callback with a deterministic idempotency key (SSRF-guarded, unsigned
delivery refused) — no subscription registry stored anywhere
(docs/INTEGRATION.md).

Run: npm install && npm test (67 groups, 708 assertions incl. live proof
+ mainnet read) && npm start. Contract: cargo test 40/40. Demo: npm run demo. Node >= 18, MIT,
testnet demo + mainnet read-only, no mainnet funds, no traction claimed.

Honest limits: mainnet payments are read-only by design; status scan
window is 10,000 payment operations per request (cursor continues); classic
refunds are collector-signed (automatic per-contributor refunds are the
escrow path); escrow is testnet-only, no audit claimed; fiat is indicative only; reminders are local + calendar, no
server push; webhook delivery is caller-triggered (no stored
subscriptions/retry queue — your cron re-triggers, idempotency key
dedupes); USDC demo is guided (trustline auto-opened; official Circle faucet captcha is the one human step)
(wallet QR/Freighter work); seeded demo data only, no traction claimed.

Roadmap: (1) recurring bills for households and small teams;
(2) external audit before any mainnet escrow; (3) server-push reminders
only if accounts ever exist (today: local + calendar, honestly).

## Pre-submit checklist

- [ ] Repo public (same repo, updated not duplicated), README proof-first with live demo link, LICENSE, CI green (Node 20/22 + cargo; one flake retry allowed, must pass), no .bak/node_modules/_site/.env/secrets
- [ ] GitHub Pages enabled (Settings -> Pages -> Source: GitHub Actions); https://ilhamrafli2.github.io/orbit-receipt/ returns 200 incognito + mobile; og:image absolute URL previews (X/Discord card)
- [ ] Live demo opens incognito + mobile; demo bill + demo payer complete < 60s
- [ ] Proof receipt link shows paid/paid/overpaid/partial, 10/10 exact
- [ ] Video link opens; numbers in BUIDL = README = proof.json (67 groups, 708 assertions, cargo 40/40, classic proof 5 tx, escrow registry v5 19 tx)
- [ ] Existing BUIDL updated (not duplicated); screenshot of submitted page saved
- [ ] Screenshots uploaded in this order: docs/ui-desktop.png, docs/ui-mobile.png, docs/ui-receipt.png, docs/ui-badge-payout.png, docs/ui-judge.png, docs/share-card.png (cover/OG: docs/og.png 1200x630)
