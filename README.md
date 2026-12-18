# Robin Markets integration example

Runnable TypeScript for the three things a Polymarket frontend can offer its users with Robin Markets:

- **Boost**: put a position the user already holds to work. It earns extra shares of the same side.
- **Withdraw**: take the shares back, with what they earned.
- **Buy**: buy shares from Robin's liquidity pools at Polymarket's order-book price, without Polymarket's fee.

The code uses [viem](https://viem.sh) and talks to two things: the Robin Markets API (`https://api.robin.markets`, no key) and the contracts on Polygon. The developer docs explain every step: [docs.robin.markets/developers](https://docs.robin.markets/developers).

> **Disclaimer.** This code is provided as is, without warranty of any kind. It is a starting point for your own integration, not a library. Before you ship anything that moves user funds, review it, test it against a fork and check the addresses against [the docs](https://docs.robin.markets/contracts).

## Setup

```bash
git clone https://github.com/robin-markets/integration-example-v2.git
cd integration-example-v2
cp .env.example .env   # set EOA_PRIVATE_KEY, the key that owns the Polymarket wallet
npm install
```

Tested with Node 24. The scripts hold a private key because they run in a terminal. In a frontend the user's connected wallet signs the same typed data and sends the same transactions.

## Commands

```bash
# Read only. No key needed: set WALLET_ADDRESS to look at any Polymarket wallet.
npm run markets            # rates, pauses and the markets with the most boosted
npm run markets 0x…        # the markets you name, by condition id
npm run portfolio          # what the wallet holds, what it has boosted, what waits in a queue

# These send transactions.
npm run boost              # boost positions the wallet holds on Polymarket
npm run withdraw           # take boosted shares back
npm run requests           # cancel or re-queue a withdrawal that waits in a redeem queue
npm run buy                # buy shares the liquidity pools sell (npm run buy resolved for resolved markets)
```

Every script that sends shows what it will do and asks before it does.

## How it works

### The wallet

A Polymarket user's positions are not in the key they sign with. They are in the Polymarket wallet that key owns, and Robin's API and contracts are keyed on that wallet. [`src/wallet.ts`](./src/wallet.ts) finds it and sends calls for it.

| Wallet         | Boost and buy                                                    | Withdraw, cancel, re-queue                                                         |
| -------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Deposit Wallet | Polymarket's relayer, gasless ([`relayer.ts`](./src/relayer.ts)) | The owner's own call, or signed and relayed ([`forwarder.ts`](./src/forwarder.ts)) |
| Safe           | `execTransaction`, sent by the owner                             | The same                                                                           |
| Proxy wallet   | The factory's `proxy`, sent by the owner                         | The same                                                                           |

A Deposit Wallet executes only through Polymarket's relayer, which carries its calls to Polymarket's contracts and its transfers of outcome tokens. That is enough to boost and to buy. It cannot call Robin's contracts, so the vaults let the wallet's owner act on the wallet's shares: the owner calls `redeem` from its own address and names the deposit wallet.

Docs: [Wallets](https://docs.robin.markets/developers/wallets).

### Boost

A boost is a transfer. The wallet sends outcome tokens to the staking vault with `safeBatchTransferFrom`, and the vault credits it with shares. No approval, no other call. Robin has one vault per kind of Polymarket market, and `flavourOf` in [`src/polymarket-api.ts`](./src/polymarket-api.ts) picks it:

| Market                          | Vault (`flavour`) | Tokens live on    |
| ------------------------------- | ----------------- | ----------------- |
| Polymarket legacy               | `ctf`             | ConditionalTokens |
| Polymarket legacy multi-outcome | `ctf_neg_risk`    | ConditionalTokens |
| Polymarket V2                   | `v2`              | PositionManager   |

`boostCalls` in [`src/calls.ts`](./src/calls.ts) builds the transfers, and [`src/boost.ts`](./src/boost.ts) checks them first with `GET /v1/boosts/preview`.

Docs: [Boost](https://docs.robin.markets/developers/boost).

### Withdraw

`GET /v1/withdrawals/preview` plans a withdrawal against the chain. Where a vault's pool can pay in full, the withdrawal is one `redeem`. Where it cannot, because most of the pool earns on Ethereum, the shares go to the pool's redeem queue with a transfer. The queue pays what the pool has at once and the rest as money comes back, usually within an hour, and the shares keep earning while they wait. `withdrawalCalls` in [`src/calls.ts`](./src/calls.ts) builds both.

A vault share is not a token: it has 12 decimals where a token has 6, and its value grows. Convert with the vault's `previewRedeem` and `previewWithdraw`, as `sharesFor` in [`src/withdraw.ts`](./src/withdraw.ts) does.

Docs: [Withdraw](https://docs.robin.markets/developers/withdraw).

### Buy

`POST /v1/quotes` returns a signed price for one purchase, good for 30 seconds. A Safe or a Proxy wallet approves the cost and calls `buy` on the liquidity pool. A Deposit Wallet splits the cost into YES and NO and sends the pairs to the pool's pair buyer, which buys for it inside the transfer. `purchaseCalls` in [`src/calls.ts`](./src/calls.ts) builds both.

The API refuses quotes where Polymarket restricts trading, by where the request comes from. Request quotes from the user's browser.

Docs: [Buy](https://docs.robin.markets/developers/buy).

## Files

| File                                                                                 | What it holds                                                          |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [`src/calls.ts`](./src/calls.ts)                                                     | The calls of a boost, a withdrawal and a purchase. Start here.         |
| [`src/wallet.ts`](./src/wallet.ts)                                                   | Finding the Polymarket wallet, and sending calls for each wallet kind. |
| [`src/relayer.ts`](./src/relayer.ts)                                                 | Deposit Wallet batches through Polymarket's relayer.                   |
| [`src/forwarder.ts`](./src/forwarder.ts)                                             | Gasless calls for a Deposit Wallet's owner (ERC-2771).                 |
| [`src/robin-api.ts`](./src/robin-api.ts)                                             | A typed client for the Robin Markets API.                              |
| [`src/polymarket-api.ts`](./src/polymarket-api.ts)                                   | A wallet's positions on Polymarket, and which vault takes each.        |
| [`src/abis.ts`](./src/abis.ts)                                                       | The functions the flows call.                                          |
| [`src/config.ts`](./src/config.ts)                                                   | Settings, clients and Polymarket's addresses.                          |
| `src/markets.ts`, `portfolio.ts`, `boost.ts`, `withdraw.ts`, `requests.ts`, `buy.ts` | The scripts.                                                           |

Robin's addresses are not in the code. Every script reads them from `GET /v1/contracts`.

## Gas

- **Deposit Wallet.** Boosts and purchases are free for the user: Polymarket's relayer pays, for a builder account. Set `POLY_BUILDER_*` in `.env`. The owner's withdrawals cost gas. Either the owner pays in POL, or you set `RELAYER_PRIVATE_KEY` and that key pays while the owner only signs.
- **Safe and Proxy wallet.** The owner sends every transaction and pays in POL.

Robin's own app sponsors more of this with its own relayers. They serve that app only.

## Testing against a fork

The contracts and the wallets work the same on a fork of Polygon: point `POLYGON_RPC_URL` at it. Polymarket's relayer, Polymarket's Data API and the Robin Markets API only know the live chain. To run the scripts against a fork, also set `POLYMARKET_RELAYER_URL`, `POLYMARKET_DATA_API_URL` and `ROBIN_API_URL` to services that read it.

## License

MIT, see [LICENSE](./LICENSE).
