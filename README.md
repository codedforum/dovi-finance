# DOVI

Send dollars to any X handle or email on Base. They claim with one login. See `the project notes` to continue and `the operations notes` to operate.

```sh
npm ci
npm test                                  # node tests
BASE_RPC_URL=https://mainnet.base.org npm run forge   # contract tests on a Base fork
node tools/check.mjs                      # parse, punctuation, secrets, contract comments
DOVI_ENV=dev node tools/dev-server.js     # local app with a fake chain and a mock wallet on :3399
node tools/e2e.cjs                        # browser walkthrough against the dev server
```
