# DOVI

Send USDC to an X handle or an email. They claim it with one login, no wallet address needed.

Live on Base mainnet at https://dovi.finance with USDC. Naira cash out runs in test mode (simulated naira), and confidential/private send is not open yet.

- Demo video (5 minutes): https://dovi.finance/assets/video/dovi-demo.mp4
- Try it in 60 seconds: https://dovi.finance/judges
- Live numbers from the escrow contract: https://dovi.finance/live

## How it works

1. You pick a handle or an email and an amount. DOVI shows the exact fee before you approve.
2. The USDC is locked in the DoviClaim escrow contract on Base, keyed to a hash of the recipient.
3. The recipient signs in once with X or an email code. A wallet is created for them and they claim in one step.
4. If nobody claims before expiry, the sender takes the money back in full with no fee.

Also in the app: pay many people in one approval, payment links and requests, Ask DOVI (plain words to a payment preview, nothing moves without approval), Pay from X (pay by posting a tweet that mentions DOVI), withdraw to your own Base wallet, and naira cash out to 253 Nigerian banks with an automatic refund when a payout fails. Naira runs in test mode.

## On chain

Escrow contract on Base mainnet: [0xaEb374476A6aD16F11d357C79C41Fc8f70788a5D](https://basescan.org/address/0xaEb374476A6aD16F11d357C79C41Fc8f70788a5D)

Contracts live in `contracts/src`. `DoviClaimV4.sol` is the current implementation and adds other tokens to the same escrow. `DoviPool.sol` is a small USDC and VIBES test pool for the developer test network (`DOVI_NETWORK=sepolia` on Base Sepolia).

## Stack

Node.js and SQLite server, viem, Coinbase CDP SDK wallets, Solidity contracts tested with Foundry.

## Run it

```sh
npm ci
npm test                                  # 311 node tests
BASE_RPC_URL=https://mainnet.base.org npm run forge   # 91 Foundry contract tests on a Base fork
node tools/check.mjs                      # parse, punctuation, secrets, contract comments
DOVI_ENV=dev node tools/dev-server.js     # local app with a fake chain and a mock wallet on :3399
node tools/e2e.cjs                        # browser walkthrough against the dev server
```

## Layout

- `server/` API, claims, indexer, naira rail, Pay from X
- `public/` web app
- `contracts/` Solidity sources and Foundry tests
- `test/` node tests
- `docs/` handoff, runbook and the security audit from 2026-11-08 (`the security notes`)
