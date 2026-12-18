// Settings, clients and Polymarket's contracts. Robin's own addresses are not written down here:
// every script reads them from the API (`GET /v1/contracts`, see robin-api.ts).

import "dotenv/config";
import {
  createPublicClient,
  createWalletClient,
  http,
  isAddress,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { polygon } from "viem/chains";

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

// ============ Endpoints ============

export const ROBIN_API_URL =
  env("ROBIN_API_URL") ?? "https://api.robin.markets";
export const POLYMARKET_DATA_API_URL =
  env("POLYMARKET_DATA_API_URL") ?? "https://data-api.polymarket.com";
const DEFAULT_RELAYER_URL = "https://relayer-v2.polymarket.com";
export const POLYMARKET_RELAYER_URL =
  env("POLYMARKET_RELAYER_URL") ?? DEFAULT_RELAYER_URL;
/** Whether Deposit Wallet batches go to Polymarket's own relayer, which wants builder credentials. */
export const USES_POLYMARKET_RELAYER =
  POLYMARKET_RELAYER_URL === DEFAULT_RELAYER_URL;
const POLYGON_RPC_URL = env("POLYGON_RPC_URL") ?? "https://polygon.drpc.org";

export const CHAIN_ID = polygon.id;

export const publicClient = createPublicClient({
  chain: polygon,
  transport: http(POLYGON_RPC_URL),
});

// ============ Keys ============
//
// A script holds the owner's private key. A frontend never does: there the connected wallet signs
// the same typed data and sends the same transactions.

function accountOf(name: string): PrivateKeyAccount | undefined {
  const key = env(name);
  if (!key) return undefined;
  return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
}

const owner = accountOf("EOA_PRIVATE_KEY");

/** The key that owns the Polymarket wallet. */
export function ownerAccount(): PrivateKeyAccount {
  if (!owner) throw new Error("Set EOA_PRIVATE_KEY in .env");
  return owner;
}

/** The address to look at without a key, for the scripts that only read. */
export function watchedAddress(): Address | undefined {
  const address = env("WALLET_ADDRESS");
  if (address && !isAddress(address))
    throw new Error("WALLET_ADDRESS is not an address");
  return address as Address | undefined;
}

export function hasOwnerKey(): boolean {
  return !!owner;
}

/**
 * Optional: a key of yours that pays the gas for calls a Deposit Wallet's owner signs (see
 * forwarder.ts). Without it the owner sends those calls and pays for them.
 */
export const relayerAccount = accountOf("RELAYER_PRIVATE_KEY");

export function walletClientOf(account: PrivateKeyAccount) {
  return createWalletClient({
    account,
    chain: polygon,
    transport: http(POLYGON_RPC_URL),
  });
}

/** Polymarket builder credentials: its relayer sponsors Deposit Wallet batches for them. */
export const builderCredentials = {
  key: env("POLY_BUILDER_API_KEY"),
  secret: env("POLY_BUILDER_SECRET"),
  passphrase: env("POLY_BUILDER_PASSPHRASE"),
};

/** Echoed in the vaults' `Deposit` and `Withdraw` events; 0 for none. */
export const REFERRAL_CODE = BigInt(env("REFERRAL_CODE") ?? "0");

// ============ Polymarket's contracts (Polygon) ============

export const POLYMARKET = {
  /** Safe wallets (browser-wallet accounts made before the Deposit Wallets). */
  safeProxyFactory: "0xaacFeEa03eb1561C4e67d661e40682Bd20E3541b",
  /** Proxy wallets (older email and Google accounts), and the code they run. */
  proxyWalletFactory: "0xaB45c5A4B0c941a2F231C04C3f49182e1A254052",
  proxyWalletImplementation: "0x44e999d5c2F66Ef0861317f9A4805AC2e90aEB4f",
  /** Deposit Wallets; also the `to` of every batch sent through Polymarket's relayer. */
  depositWalletFactory: "0x00000000000Fb5C9ADea0298D729A0CB3823Cc07",
  /** Safe's MultiSendCallOnly 1.3.0: several calls in one Safe transaction. */
  multiSendCallOnly: "0x40A2aCCbd92BCA938b02010E17A5b8929b49130D",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  /**
   * Split a wallet's pUSD into a legacy market's YES and NO, unwrapping it to USDC.e on the way:
   * one for standard markets, one for multi-outcome (neg-risk) ones. Polymarket's relayer carries
   * a Deposit Wallet's split of a legacy market through these only.
   */
  ctfCollateralAdapter: "0xAdA100Db00Ca00073811820692005400218FcE1f",
  negRiskCtfCollateralAdapter: "0xadA2005600Dec949baf300f4C6120000bDB6eAab",
  /** Splits and merges Polymarket V2 markets. */
  router: "0x12121212006e4CD160D18e3f00711DA5c3372600",
  /** pUSD back into USDC.e, one to one. */
  offramp: "0x2957922Eb93258b93368531d39fAcCA3B4dC5854",
} as const satisfies Record<string, Address>;

// ============ Units ============

/**
 * Outcome tokens, USDC.e and pUSD all have 6 decimals. A vault share has 6 more, and its value
 * grows: never read a share amount as tokens.
 */
export const TOKEN_DECIMALS = 6;
