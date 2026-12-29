# Contributing to Orbit Receipt

Feedback is the traction we are asking for first: zero external users and
zero revenue so far, seeded testnet proof only. Issues and pull requests
are welcome.

## Run and test

```bash
npm install
npm test        # 67 groups / 708 assertions, incl. live testnet proof reads
npm start       # http://localhost:3000
cargo test --manifest-path contracts/orbit-escrow/Cargo.toml   # 11/11
```

Node >= 18. One runtime dependency (`@stellar/stellar-sdk`). Testnet demo
plus mainnet read-only; never send mainnet funds anywhere in this app.

## Ground rules

- No custody in the classic flow, no accounts, no database, no server
  secrets. The receipt link is the bill; Horizon is the witness.
- Money math is integer stroops, never floats. USDC matching is
  issuer-exact per network.
- Honest scope in every surface: label testnet, read-only mainnet,
  local-only reminders, and the bare-W-transfer recovery trust model (dual-attested claim_bare/recover_bare).
- New behavior needs a test in `test.js` (or cargo test for the contract)
  and matching README/BUIDL numbers.
- Security reports: see `SECURITY.md` for the threat model; please do not
  include real secret keys in issues — throwaway testnet keys only, and
  even those are better redacted.
