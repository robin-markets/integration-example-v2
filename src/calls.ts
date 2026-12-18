// The calls behind each action. This file is the integration: everything else finds the wallet,
// reads the API or sends what is built here.
//
//   Boost      a safe transfer of outcome tokens to a staking vault. No approval, no other call.
//   Withdraw   `redeem` at the vault when its pool pays in full, else a safe transfer of vault
//              shares to the pool's redeem queue, which pays as money comes back.
//   Buy        `buy` at a liquidity pool with a signed quote, or for a Deposit Wallet a transfer
//              of YES+NO pairs to the pool's pair buyer.

import {
  encodeAbiParameters,
  encodeFunctionData,
  erc1155Abi,
  erc20Abi,
  parseAbiParameters,
  slice,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import {
  collateralAdapterAbi,
  liquidityPoolAbi,
  offrampAbi,
  redeemQueueAbi,
  routerAbi,
  stakingVaultAbi,
} from "./abis";
import { POLYMARKET, REFERRAL_CODE } from "./config";
import {
  FLAVOUR_ASSET,
  FLAVOURS,
  type Asset,
  type Contracts,
  type Flavour,
  type QuoteResponse,
} from "./robin-api";
import type { Call } from "./send";
import type { WalletKind } from "./wallet";

/** Tokens to boost, or vault shares to withdraw, of one side of one market. */
export type Leg = {
  flavour: Flavour;
  conditionId: Hex;
  /** The outcome token's id on its ledger, which is also the vault's share id. */
  positionId: bigint;
  amount: bigint;
};

/** The ERC-1155 contract a flavour's outcome tokens live on. */
function ledgerOf(contracts: Contracts, flavour: Flavour): Address {
  return flavour === "v2"
    ? contracts.positionManager
    : contracts.conditionalTokens;
}

function byVault(legs: readonly Leg[]): [Flavour, Leg[]][] {
  return FLAVOURS.flatMap((flavour) => {
    const own = legs.filter(
      (leg) => leg.flavour === flavour && leg.amount > 0n,
    );
    return own.length > 0 ? [[flavour, own] as [Flavour, Leg[]]] : [];
  });
}

// ============ Boost ============

/**
 * One transfer per vault, crediting `wallet` with the shares. The transfer data names the
 * receiver and a referral code. A legacy position id does not reveal its market, so a transfer
 * to a legacy vault also names its markets' condition ids: the vault records a market it has not
 * seen and passes over one it has. A V2 position id carries its market.
 */
export function boostCalls(
  contracts: Contracts,
  wallet: Address,
  legs: readonly Leg[],
): Call[] {
  return byVault(legs).map(([flavour, own]) => {
    const data =
      flavour === "v2"
        ? encodeAbiParameters(parseAbiParameters("address, uint256"), [
            wallet,
            REFERRAL_CODE,
          ])
        : encodeAbiParameters(
            parseAbiParameters("address, uint256, bytes32[]"),
            [
              wallet,
              REFERRAL_CODE,
              [...new Set(own.map((leg) => leg.conditionId))],
            ],
          );
    return {
      to: ledgerOf(contracts, flavour),
      value: 0n,
      data: encodeFunctionData({
        abi: erc1155Abi,
        functionName: "safeBatchTransferFrom",
        args: [
          wallet,
          contracts.stakingVaults[flavour],
          own.map((leg) => leg.positionId),
          own.map((leg) => leg.amount),
          data,
        ],
      }),
    };
  });
}

// ============ Withdraw ============

/** Queue slots `fulfill` may visit beyond the new requests and the line ahead of them, for requests that joined since. */
const FULFILL_MARGIN = 2n;

/**
 * One call per vault. A vault in `direct` redeems its shares to the wallet at once. Every other
 * vault sends its shares to its pool's redeem queue, which makes one request per share id that
 * pays the wallet. `fulfill` is the queues' own call, which anyone may make: it pays the `ahead`
 * requests already waiting and then as much of the new ones as the pool can.
 *
 * Take `direct` and `ahead` from `GET /v1/withdrawals/preview`. Legs are vault shares.
 */
export function withdrawalCalls(
  contracts: Contracts,
  wallet: Address,
  legs: readonly Leg[],
  direct: ReadonlySet<Flavour>,
  ahead: Partial<Record<Asset, number>>,
): { calls: Call[]; fulfill: Call[] } {
  const groups = byVault(legs);
  const calls = groups.map(([flavour, own]) => {
    const ids = own.map((leg) => leg.positionId);
    const shares = own.map((leg) => leg.amount);
    return {
      to: contracts.stakingVaults[flavour],
      value: 0n,
      data: direct.has(flavour)
        ? encodeFunctionData({
            abi: stakingVaultAbi,
            functionName: "redeem",
            // Shares of `wallet`, paid to `wallet`.
            args: [ids, shares, wallet, wallet, REFERRAL_CODE],
          })
        : encodeFunctionData({
            abi: erc1155Abi,
            functionName: "safeBatchTransferFrom",
            // Empty data: the wallet receives, no referral code, no deadline.
            args: [
              wallet,
              contracts.redeemQueues[FLAVOUR_ASSET[flavour]],
              ids,
              shares,
              "0x",
            ],
          }),
    };
  });

  const requests = new Map<Asset, bigint>();
  for (const [flavour, own] of groups) {
    if (direct.has(flavour)) continue;
    const asset = FLAVOUR_ASSET[flavour];
    const before = requests.get(asset) ?? BigInt(ahead[asset] ?? 0);
    requests.set(asset, before + BigInt(own.length));
  }
  const fulfill = [...requests].map(([asset, count]) => ({
    to: contracts.redeemQueues[asset],
    value: 0n,
    data: encodeFunctionData({
      abi: redeemQueueAbi,
      functionName: "fulfill",
      args: [count + FULFILL_MARGIN],
    }),
  }));
  return { calls, fulfill };
}

/** Returns a request's escrowed shares to the wallet. */
export function cancelCall(queue: Address, requestId: bigint): Call {
  return {
    to: queue,
    value: 0n,
    data: encodeFunctionData({
      abi: redeemQueueAbi,
      functionName: "cancel",
      args: [requestId],
    }),
  };
}

/** Puts a parked request back at the end of the line, paying `wallet`. */
export function requeueCall(
  queue: Address,
  requestId: bigint,
  wallet: Address,
): Call {
  return {
    to: queue,
    value: 0n,
    data: encodeFunctionData({
      abi: redeemQueueAbi,
      functionName: "requeue",
      args: [requestId, wallet],
    }),
  };
}

// ============ Buy ============

const approval = (token: Address, spender: Address, amount: bigint): Call => ({
  to: token,
  value: 0n,
  data: encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, amount],
  }),
});

/** A Polymarket wallet holds pUSD. A pool of the legacy markets takes USDC.e: unwrap at Polymarket's offramp. */
function unwrapCalls(
  contracts: Contracts,
  wallet: Address,
  amount: bigint,
): Call[] {
  return [
    approval(contracts.polyUsd, POLYMARKET.offramp, amount),
    {
      to: POLYMARKET.offramp,
      value: 0n,
      data: encodeFunctionData({
        abi: offrampAbi,
        functionName: "unwrap",
        args: [contracts.usdce, wallet, amount],
      }),
    },
  ];
}

/**
 * `amount` of the wallet's pUSD into as many YES+NO pairs of a market, which stay in the wallet:
 * through Polymarket's collateral adapter for a legacy market, which unwraps the pUSD on the way,
 * or its Router for a V2 market.
 */
function splitCalls(
  contracts: Contracts,
  flavour: Flavour,
  conditionId: Hex,
  amount: bigint,
): Call[] {
  if (flavour === "v2") {
    return [
      approval(contracts.polyUsd, POLYMARKET.router, amount),
      {
        to: POLYMARKET.router,
        value: 0n,
        data: encodeFunctionData({
          abi: routerAbi,
          functionName: "split",
          // The Router takes the condition id without its last byte.
          args: [slice(conditionId, 0, 31), amount],
        }),
      },
    ];
  }
  const adapter =
    flavour === "ctf_neg_risk"
      ? POLYMARKET.negRiskCtfCollateralAdapter
      : POLYMARKET.ctfCollateralAdapter;
  return [
    approval(contracts.polyUsd, adapter, amount),
    {
      to: adapter,
      value: 0n,
      data: encodeFunctionData({
        abi: collateralAdapterAbi,
        functionName: "splitPosition",
        args: [contracts.polyUsd, zeroHash, conditionId, [1n, 2n], amount],
      }),
    },
  ];
}

/** The market a purchase is in: its vault's flavour and both position ids. An offer carries them. */
export type PurchaseMarket = {
  flavour: Flavour;
  conditionId: Hex;
  yesId: bigint;
  noId: bigint;
};

/**
 * A purchase from a liquidity pool at a quote of `POST /v1/quotes`. The shares land in the wallet.
 *
 * A Safe or a Proxy wallet pays the pool itself: an approval of exactly the cost and `buy`, with
 * the cost unwrapped to USDC.e first where the pool takes that.
 *
 * A Deposit Wallet cannot call the pool, so it pays the pool's pair buyer in pairs: it splits
 * exactly the cost into YES and NO of the quote's market and sends both with the quote as the
 * transfer data. One YES and one NO merge into one unit of the pool's asset, so the pair buyer
 * merges them, pays the pool and hands the wallet what it bought, all inside the transfer.
 */
export function purchaseCalls(
  contracts: Contracts,
  kind: WalletKind,
  wallet: Address,
  market: PurchaseMarket,
  response: QuoteResponse,
): Call[] {
  const asset = FLAVOUR_ASSET[market.flavour];
  const cost = BigInt(response.cost);
  const quote = {
    vault: response.quote.vault,
    positionId: BigInt(response.quote.positionId),
    amount: BigInt(response.quote.amount),
    price: BigInt(response.quote.price),
    deadline: BigInt(response.quote.deadline),
    salt: BigInt(response.quote.salt),
  };

  if (kind === "deposit-wallet") {
    const data = encodeAbiParameters(
      parseAbiParameters(
        "(address vault, uint256 positionId, uint256 amount, uint256 price, uint256 deadline, uint256 salt), bytes",
      ),
      [quote, response.signature],
    );
    return [
      ...splitCalls(contracts, market.flavour, market.conditionId, cost),
      {
        to: ledgerOf(contracts, market.flavour),
        value: 0n,
        data: encodeFunctionData({
          abi: erc1155Abi,
          functionName: "safeBatchTransferFrom",
          args: [
            wallet,
            contracts.pairBuyers[asset],
            [market.yesId, market.noId],
            [cost, cost],
            data,
          ],
        }),
      },
    ];
  }

  const pool = contracts.liquidityPools[asset];
  const token = asset === "usdce" ? contracts.usdce : contracts.polyUsd;
  return [
    ...(asset === "usdce" ? unwrapCalls(contracts, wallet, cost) : []),
    approval(token, pool, cost),
    {
      to: pool,
      value: 0n,
      data: encodeFunctionData({
        abi: liquidityPoolAbi,
        functionName: "buy",
        args: [quote, response.signature],
      }),
    },
  ];
}
