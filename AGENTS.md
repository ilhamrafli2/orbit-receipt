# Orbit Receipt — judge and developer notes

## Verify in 60 seconds (no install)

1. Open the live demo and click **Try the 60-second demo bill**.
2. Click **Pay with demo payer** on any share — a throwaway
   Friendbot-funded testnet account pays it; the receipt flips that
   person to **paid** from live Horizon data.
3. Or open the recorded proof receipt (token in `proof.json`) and watch
   Ana/Ben/Citra/Dimas read back as paid/paid/overpaid/partial,
   settled exactly 10/10 XLM across 5 testnet transactions.

## Run locally

```bash
npm install
npm test     # 67 groups / 708 assertions, incl. live proof + mainnet read
npm start    # http://localhost:3000
npm run demo # fresh 4-person testnet proof (rewrites proof.json)
```

Node >= 18, one dependency (`@stellar/stellar-sdk`). Testnet demo +
mainnet read-only (per-receipt network, no signing path); no mainnet
funds anywhere; demo secrets stay in memory.

## How it works

- Receipt = share-link token (title, total, destination, participants,
  shares, nonce, expiry) + integrity hash. No server storage.
- Participant `i` pays with memo `sha256(canonical bill + "payer:i")`
  via SEP-7 QR/URI or the demo payer.
- Status/classification logic is pure and shared: `core.js` (browser +
  Node). Horizon scanning: destination payment operations, up to 10,000,
  early-stop at receipt creation, incremental browser polls.
- `server.js` is an optional zero-storage API; the static app
  (`index.html`/`core.js`/`app.js`) works on GitHub Pages alone.

## Honest scope

Working: equal/custom stroop-exact splits (1-64 people), XLM + Circle
USDC (issuer-exact per network), Freighter pay (network-checked, signed
tx re-verified pre-submit), SEP-53 organizer-signed void, SEP-7, demo
payer, per-person live status, under/exact/over/duplicate verification,
void superseding links, refund plans, expiry + EN/ID share/reminders,
local notifications + .ics calendar, indicative USD/IDR (CoinGecko,
sourced/timestamped), mainnet read-only, PWA offline shell, export/print,
CI (Node + cargo 40/40), EN/ID deterministic bill assistant (confirm-before-create), zero-dependency CLI (parse/create/inspect/status, never signs), percent splits, recurring series, live badge, unsigned payout plan, share card, accounting CSV, diagnostics, judge panel, real UI captures + screencasts, Soroban escrow
registry with CAP-0084 W... share addresses in contracts/orbit-escrow
(UI create/pay/release/refund/void; see docs/SOROBAN-ROADMAP.md).
Limits: mainnet payments read-only by design, 10,000-payment scan window,
classic refunds collector-signed, no server push, USDC demo payer
guided (trustline auto-opened, official Circle faucet captcha is the
one human step), escrow status JSON API, bare-transfer detection + dual-attested claim_bare/recover_bare recovery (evidence tx+eventId, collapsed attestation rejected), reconcile, paginated void refunds, scan cursor + retention clamp, OpenAPI/CORS + MCP server (6 tools) + stateless signed webhook (caller-triggered HMAC-SHA256, deterministic idempotency, SSRF-guarded; no subscription stored), no
traction claimed (seeded
testnet proof). See SECURITY.md, docs/MARKET.md, docs/SOROBAN-ROADMAP.md.
