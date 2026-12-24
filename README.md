# Orbit Receipt

Split a bill with friends, settle it on Stellar, and prove it with a receipt
anyone can verify. Built for Stellar Hacks: Full Orbit (Dec 2026).

## What it does

1. **Create a payment request** — title, amount in XLM, destination account.
   The server derives a unique memo hash for the request.
2. **Pay on Stellar** — the payer sends XLM with that memo hash attached, so
   the payment is permanently bound to the request on-chain.
3. **Verify the receipt** — paste any transaction hash and get back the
   payment details, ledger, success flag, and which request it settled.

No accounts, no custody, no database: the chain is the receipt book.

## Run it

```bash
npm install
npm start          # http://localhost:3000  (testnet by default; UI in index.html)
npm run demo       # end-to-end testnet proof, writes proof.json
npm test           # smoke test, incl. live verification of the proof tx
```

Environment: `PORT` (default 3000), `HORIZON_URL`
(default `https://horizon-testnet.stellar.org`), `STELLAR_NETWORK=public`
for mainnet.

## API

| Route | Description |
|---|---|
| `POST /requests` `{title, amount, destination}` | Create a request, returns its memo hash |
| `GET /requests/:id` | Fetch a request |
| `GET /verify/:txHash` | Verify a Stellar transaction and match it to a request |

## Live testnet proof

- Transaction: `75c9e5e78684cfb7f3a40bba07435ebe528ac97590ab8dda3bfdaa2a0c8e0b0b`
- Ledger: 6423793 · 2.5 XLM · successful
- Explorer: https://stellar.expert/explorer/testnet/tx/75c9e5e78684cfb7f3a40bba07435ebe528ac97590ab8dda3bfdaa2a0c8e0b0b
- Payer: `GAOJMJSQW6XQGR6GRWLOYNQIALE7HDWVK5IMTHIGAX4VQUPXZZBGLMKV`
- Payee: `GDKEOUWHZGKMO5CXPKY5HOOSF26MPP5BD523XZZCZZGKB6FKKZZI7QWT`

Reproduce it yourself with `npm run demo` (friendbot-funded testnet accounts,
secret keys never leave process memory).

## Honest scope

Working today: request creation, memo-hash binding, on-chain settlement,
receipt verification. Not yet: persistent storage, multi-payer partial
settlement tracking, wallet-connect UI. Those are next, in that order.

## License

MIT
