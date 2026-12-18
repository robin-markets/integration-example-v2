// A typed client for the Robin Markets API, the routes these flows use. No key, any origin.
// Reference: https://docs.robin.markets/developers/api-overview
//
// Token amounts are decimal strings in 6-decimal units, vault shares decimal strings with 6
// decimals more, prices and rates fractions (0.05 = 5%), timestamps Unix milliseconds as decimal
// strings, addresses and condition ids lowercase hex.

import type { Address, Hex } from "viem";
import { ROBIN_API_URL } from "./config";

/** The staking vault a market's tokens are boosted in, named after the ledger that issued them. */
export type Flavour = "ctf" | "ctf_neg_risk" | "v2";
/** What a vault pairs into: USDC.e behind both legacy vaults, pUSD behind the V2 vault. */
export type Asset = "usdce" | "pusd";
export type Side = "yes" | "no";

export const FLAVOUR_ASSET: Record<Flavour, Asset> = {
  ctf: "usdce",
  ctf_neg_risk: "usdce",
  v2: "pusd",
};

/** The order the vaults' transfers go out in. */
export const FLAVOURS: readonly Flavour[] = ["ctf", "ctf_neg_risk", "v2"];

export type Contracts = {
  stakingVaults: Record<Flavour, Address>;
  yieldPools: Record<Asset, Address>;
  liquidityPools: Record<Asset, Address>;
  redeemQueues: Record<Asset, Address>;
  pairBuyers: Record<Asset, Address>;
  forwarder: Address;
  splitVault: Address;
  conditionalTokens: Address;
  positionManager: Address;
  usdce: Address;
  polyUsd: Address;
};

export type PolymarketInfo = {
  question: string | null;
  slug: string | null;
  eventSlug: string | null;
  image: string | null;
  endDate: string | null;
  outcomes: [string, string] | null;
  negRisk: boolean | null;
  /** Resolved: `yesPrice` is then what a YES token pays out. */
  closed: boolean;
  yesPrice: number | null;
  priceUpdatedAt: string | null;
};

export type VaultMarket = {
  conditionId: Hex;
  flavour: Flavour;
  /** Tokens boosted on each side by everyone together, yield included. */
  yesTokens: string;
  noTokens: string;
  createdAt: string;
  updatedAt: string;
  polymarket: PolymarketInfo | null;
  /** Both sides once the pairing Robin has under way has landed; null when none is. */
  pairing: { yesTokens: string; noTokens: string } | null;
};

export type VaultSnapshot = {
  flavour: Flavour;
  pool: Address;
  /** What a side earns once all of it is paired, as a yearly rate, measured over the last 24 hours. */
  apy: number;
  /** What the yield pool can pay out right now. */
  poolLiquid: string;
  /** The most a boost may pair at once; null for any amount. */
  room: string | null;
  roomLimit: "exit" | "ramp" | "cap" | "venue" | null;
  pausedDeposits: boolean;
  pausedWithdrawals: boolean;
  pausedTransfers: boolean;
};

export type Stats = {
  marketCount: number;
  /** What everything boosted is worth in dollars at Polymarket's prices. */
  value: number;
  tvl: number;
  boosters: number;
  /** The higher yearly rate of the yield pools; null before one was read. */
  apy: number | null;
};

export type Position = {
  flavour: Flavour;
  conditionId: Hex;
  /** Position ids of both sides, which are also the vault's share ids. */
  yesId: string;
  noId: string;
  /** Vault shares held. */
  yesShares: string;
  noShares: string;
  /** Tokens the shares cost. */
  yesPrincipal: string;
  noPrincipal: string;
  /** Tokens the shares are worth now; above the principal is yield. */
  yesTokens: string;
  noTokens: string;
  market: {
    unpairedYes: string;
    unpairedNo: string;
    yesTokens: string;
    noTokens: string;
    polymarket: PolymarketInfo | null;
    pairing: { yesTokens: string; noTokens: string } | null;
  };
};

export type RedeemRequest = {
  /** `asset:requestId`. */
  id: string;
  asset: Asset;
  /** The request's id in its queue, which `cancel` and `requeue` take. */
  requestId: string;
  flavour: Flavour;
  conditionId: Hex;
  side: Side;
  status: "waiting" | "parked" | "paid" | "cancelled";
  sharesRequested: string;
  sharesLeft: string;
  tokensPaid: string;
  /** What the escrowed shares are worth now; they keep earning while they wait. */
  tokensLeft: string;
  transactionHash: Hex;
  polymarket: PolymarketInfo | null;
};

/** Why a boost or a withdrawal would not go through as asked. */
export type Refusal =
  | { code: "deposits_paused"; flavour: Flavour }
  | {
      code: "pool_full";
      asset: Asset;
      pairs: string;
      room: string;
      roomLimit: string | null;
    }
  | { code: "transfers_paused"; flavour: Flavour };

export type BoostPreview = {
  blockNumber: string;
  /** Whether the boost goes as asked: no refusals. */
  ok: boolean;
  markets: {
    conditionId: Hex;
    flavour: Flavour;
    /** Whether anybody has boosted the market yet. */
    listed: boolean;
    /** Yearly rate the boost earns once all of it is paired. */
    apy: number | null;
    monthlyYield: { yesTokens: string; noTokens: string } | null;
    /** What the boost pairs at once. */
    pairs: string;
    /** The most of each side the boost can carry; null for any amount. */
    maxYes: string | null;
    maxNo: string | null;
  }[];
  refusals: Refusal[];
};

export type WithdrawalSide = {
  shares: string;
  /** What the shares are worth now. */
  tokens: string;
  /** What is paid in the transaction. */
  now: string;
  /** What waits in the redeem queue, still earning. */
  queued: string;
};

export type WithdrawalPreview = {
  blockNumber: string;
  ok: boolean;
  markets: {
    conditionId: Hex;
    flavour: Flavour;
    yes: WithdrawalSide;
    no: WithdrawalSide;
  }[];
  /** How each vault's part goes: a `redeem` at the vault, or a share transfer to its redeem queue. */
  vaults: {
    flavour: Flavour;
    route: "direct" | "queue" | "blocked";
    pausedWithdrawals: boolean;
    pausedTransfers: boolean;
  }[];
  /** The requests already waiting in each queue touched. */
  queues: { asset: Asset; ahead: number }[];
  refusals: Refusal[];
};

export type Offer = {
  id: string;
  asset: Asset;
  /** The staking vault of the market's ledger, which a quote names. */
  vault: Address;
  flavour: Flavour;
  conditionId: Hex;
  side: Side;
  /** The position id of the side sold, which a quote names. */
  positionId: string;
  yesId: string;
  noId: string;
  /** Shares for sale, as last indexed. */
  tokens: string;
  /** What a share trades at on Polymarket now. */
  price: number;
  /** About how much less a share costs than on Polymarket with its fee, 0 to 1. */
  discount: number;
  polymarket: PolymarketInfo;
};

export type QuoteResponse = {
  /** The pool's `Quote` struct, as `buy` takes it. */
  quote: {
    vault: Address;
    positionId: string;
    amount: string;
    price: string;
    deadline: string;
    salt: string;
  };
  signature: Hex;
  /** What the buyer pays, in the pool's asset. */
  cost: string;
  bookCost: string;
  polymarketFee: string;
  /** Seconds the quote holds from when it was signed. */
  expiresIn: number;
};

export type SalesStatus = {
  /** Buying is not offered where the request comes from. */
  blocked: boolean;
  open: Record<Asset, boolean>;
};

/** A failure the API answered with its error envelope, `{ error: { code, message } }`. */
export class RobinApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RobinApiError";
  }
}

type Query = Record<string, string | undefined>;

async function request<T>(
  path: string,
  query: Query = {},
  init?: RequestInit,
): Promise<T> {
  const url = new URL(`/v1${path}`, ROBIN_API_URL);
  for (const [name, value] of Object.entries(query))
    if (value !== undefined) url.searchParams.set(name, value);
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new RobinApiError(
      response.status,
      body?.error?.code ?? "unknown",
      body?.error?.message ?? `${path} failed with ${response.status}`,
    );
  }
  return (await response.json()) as T;
}

let contracts: Promise<Contracts> | undefined;

/** Robin's contracts and the Polymarket ones it builds on. They do not change between requests. */
export function getContracts(): Promise<Contracts> {
  contracts ??= request<{ contracts: Contracts }>("/contracts").then(
    (body) => body.contracts,
  );
  return contracts;
}

export const getStats = () => request<Stats>("/stats");

export const getVaults = () =>
  request<{ vaults: VaultSnapshot[] }>("/vaults").then((body) => body.vaults);

export const getTopMarkets = (limit: number) =>
  request<{ markets: VaultMarket[] }>("/markets/top", {
    limit: String(limit),
  }).then((body) => body.markets);

/** Up to 100 condition ids a call. Markets nobody boosted yet are absent. */
export const getMarkets = (conditionIds: Hex[]) =>
  request<{ markets: VaultMarket[] }>("/markets", {
    conditionIds: conditionIds.join(","),
  }).then((body) => body.markets);

/** `wallet` is the Polymarket wallet that holds the shares, not the key that signs for it. */
export const getPositions = (wallet: Address) =>
  request<{ positions: Position[] }>(`/wallets/${wallet}/positions`).then(
    (body) => body.positions,
  );

/** The wallet's withdrawals still in a redeem queue, waiting or parked. */
export const getRequests = (wallet: Address) =>
  request<{ requests: RedeemRequest[] }>(`/wallets/${wallet}/requests`).then(
    (body) => body.requests,
  );

/** One market of a preview: its amounts, and Polymarket's neg-risk flag, which picks the vault of a legacy market. */
export type PreviewMarket = {
  conditionId: Hex;
  negRisk: boolean;
  yes: bigint;
  no: bigint;
};

const aligned = (markets: PreviewMarket[]) => ({
  conditionIds: markets.map((market) => market.conditionId).join(","),
  negRisk: markets.map((market) => String(market.negRisk)).join(","),
});

/** A boost checked against the chain right before it is sent. Amounts are tokens. */
export const previewBoost = (markets: PreviewMarket[]) =>
  request<BoostPreview>("/boosts/preview", {
    ...aligned(markets),
    yesAmounts: markets.map((market) => market.yes).join(","),
    noAmounts: markets.map((market) => market.no).join(","),
  });

/** A withdrawal checked against the chain right before it is sent. Amounts are vault shares. */
export const previewWithdrawal = (markets: PreviewMarket[]) =>
  request<WithdrawalPreview>("/withdrawals/preview", {
    ...aligned(markets),
    yesShares: markets.map((market) => market.yes).join(","),
    noShares: markets.map((market) => market.no).join(","),
  });

export const getSalesStatus = () => request<SalesStatus>("/sales/status");

export const getOffers = (tab: "trading" | "resolved") =>
  request<{ offers: Offer[]; next: string | null }>("/offers", {
    tab,
    limit: "50",
  }).then((body) => body.offers);

/** A signed price for one purchase: exactly `amount` shares, or as many as `spend` of the pool's asset buys. */
export const requestQuote = (
  body: { vault: Address; positionId: string } & (
    { amount: string } | { spend: string }
  ),
) =>
  request<QuoteResponse>(
    "/quotes",
    {},
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
