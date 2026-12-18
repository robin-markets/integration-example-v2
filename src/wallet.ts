// A Polymarket user's positions are not in the key they sign with. They are in the Polymarket
// wallet that key owns: a Deposit Wallet, a Safe or a Proxy wallet. This file finds that wallet
// and sends calls for it. Robin's API and contracts are keyed on the wallet, never on the owner.
//
//                   calls the wallet makes itself            calls on Robin's vaults and queues
//                   (boost, purchase)                        (withdraw, cancel, re-queue)
//   Deposit Wallet  Polymarket's relayer, gasless            the owner's own call, or signed for
//                   (relayer.ts)                             the forwarder (forwarder.ts)
//   Safe            `execTransaction`, sent by the owner     the same
//   Proxy wallet    the factory's `proxy`, sent by the owner the same

import {
  encodeFunctionData,
  encodePacked,
  getContractAddress,
  keccak256,
  pad,
  size,
  zeroAddress,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem";
import {
  depositWalletFactoryAbi,
  multiSendAbi,
  proxyWalletFactoryAbi,
  safeAbi,
  safeProxyFactoryAbi,
} from "./abis";
import {
  ownerAccount,
  POLYMARKET,
  publicClient,
  relayerAccount,
} from "./config";
import { forwardCalls } from "./forwarder";
import { relayDepositWalletBatch } from "./relayer";
import { getContracts } from "./robin-api";
import { sendFrom, type Call } from "./send";

export type WalletKind = "deposit-wallet" | "safe" | "proxy";
export type PolymarketWallet = { kind: WalletKind; address: Address };

export const WALLET_KIND_LABEL: Record<WalletKind, string> = {
  "deposit-wallet": "Deposit wallet",
  safe: "Safe wallet",
  proxy: "Proxy wallet",
};

// ============ Finding the wallet ============

/**
 * Where the owner's Proxy wallet lives: a minimal proxy the factory deploys with CREATE2 under
 * the owner's address. The factory has no view for it, so this builds the creation code the way
 * `@polymarket/client` does.
 */
function proxyWalletAddressOf(owner: Address): Address {
  const factory = POLYMARKET.proxyWalletFactory.slice(2).toLowerCase();
  const implementation = POLYMARKET.proxyWalletImplementation
    .slice(2)
    .toLowerCase();
  const creationCode =
    `0x3d3d606380380380913d393d73${factory}5af4602a57600080fd5b602d8060366000396000f3` +
    `363d3d373d3d3d363d73${implementation}5af43d82803e903d91602b57fd5bf3` +
    `52e831dd${"0".repeat(62)}20${"0".repeat(64)}`;
  return getContractAddress({
    opcode: "CREATE2",
    from: POLYMARKET.proxyWalletFactory,
    bytecodeHash: keccak256(creationCode as Hex),
    salt: keccak256(encodePacked(["address"], [owner])),
  });
}

/**
 * The wallet that acts for `owner`: the first that is deployed of its Deposit Wallet, its Safe and
 * its Proxy wallet. Polymarket moved its users to Deposit Wallets, so one wins when several exist.
 * Null when the owner has none: they have not used Polymarket with this key yet.
 */
export async function findWallet(
  owner: Address,
): Promise<PolymarketWallet | null> {
  // A Deposit Wallet's id is the address it was made for; wallets made before Polymarket's
  // June 2026 upgrade live at the legacy address.
  const walletId = pad(owner, { size: 32 });
  const [depositWallet, legacyDepositWallet, safe] = await Promise.all([
    publicClient.readContract({
      address: POLYMARKET.depositWalletFactory,
      abi: depositWalletFactoryAbi,
      functionName: "predictWalletAddress",
      args: [walletId],
    }),
    publicClient.readContract({
      address: POLYMARKET.depositWalletFactory,
      abi: depositWalletFactoryAbi,
      functionName: "predictLegacyWalletAddress",
      args: [walletId],
    }),
    publicClient.readContract({
      address: POLYMARKET.safeProxyFactory,
      abi: safeProxyFactoryAbi,
      functionName: "computeProxyAddress",
      args: [owner],
    }),
  ]);
  const candidates: PolymarketWallet[] = [
    { kind: "deposit-wallet", address: depositWallet },
    { kind: "deposit-wallet", address: legacyDepositWallet },
    { kind: "safe", address: safe },
    { kind: "proxy", address: proxyWalletAddressOf(owner) },
  ];
  const codes = await Promise.all(
    candidates.map(({ address }) => publicClient.getCode({ address })),
  );
  return candidates.find((_, i) => codes[i] && codes[i] !== "0x") ?? null;
}

// ============ Sending ============

/**
 * A Polymarket Safe has one owner, so a transaction the owner sends itself needs no signature:
 * the "pre-validated" form names the owner (r), with s = 0 and v = 1. Several calls go through
 * MultiSendCallOnly by delegatecall.
 */
function safeTransaction(
  owner: Address,
  safe: Address,
  calls: readonly Call[],
): Call {
  const CALL = 0;
  const DELEGATECALL = 1;
  const inner =
    calls.length === 1
      ? { ...calls[0], operation: CALL }
      : {
          to: POLYMARKET.multiSendCallOnly,
          value: 0n,
          operation: DELEGATECALL,
          data: encodeFunctionData({
            abi: multiSendAbi,
            functionName: "multiSend",
            args: [
              `0x${calls
                .map((call) =>
                  encodePacked(
                    ["uint8", "address", "uint256", "uint256", "bytes"],
                    [
                      CALL,
                      call.to,
                      call.value,
                      BigInt(size(call.data)),
                      call.data,
                    ],
                  ).slice(2),
                )
                .join("")}`,
            ],
          }),
        };
  const signature = `${pad(owner, { size: 32 })}${"00".repeat(32)}01` as Hex;
  return {
    to: safe,
    value: 0n,
    data: encodeFunctionData({
      abi: safeAbi,
      functionName: "execTransaction",
      args: [
        inner.to,
        inner.value,
        inner.data,
        inner.operation,
        0n,
        0n,
        0n,
        zeroAddress,
        zeroAddress,
        signature,
      ],
    }),
  };
}

/** The Proxy wallet factory finds the wallet from the sender and has it make the calls. */
function proxyTransaction(calls: readonly Call[]): Call {
  const CALL = 1;
  return {
    to: POLYMARKET.proxyWalletFactory,
    value: 0n,
    data: encodeFunctionData({
      abi: proxyWalletFactoryAbi,
      functionName: "proxy",
      args: [calls.map((call) => ({ typeCode: CALL, ...call }))],
    }),
  };
}

/**
 * Has the wallet make `calls`, all or none. A Deposit Wallet's batch goes through Polymarket's
 * relayer; a Safe's and a Proxy wallet's is a transaction of the owner, who pays the gas.
 * `label` is stored with a relayer submission.
 */
export async function sendAsWallet(
  wallet: PolymarketWallet,
  calls: readonly Call[],
  label: string,
): Promise<Hex> {
  const owner = ownerAccount();
  switch (wallet.kind) {
    case "deposit-wallet":
      return relayDepositWalletBatch(owner, wallet.address, calls, label);
    case "safe":
      return sendFrom(
        owner,
        safeTransaction(owner.address, wallet.address, calls),
      );
    case "proxy":
      return sendFrom(owner, proxyTransaction(calls));
  }
}

/**
 * Makes `calls` on Robin's staking vaults and redeem queues for the wallet's shares. A Safe and a
 * Proxy wallet make them themselves. A Deposit Wallet cannot: Polymarket's relayer carries none
 * of its calls to a contract that is not Polymarket's. Its shares are its owner's to move
 * instead: the vaults treat the owner of a Deposit Wallet as an approved operator of the wallet's
 * shares, so the owner calls the vault or the queue from its own address and names the deposit wallet.
 * With RELAYER_PRIVATE_KEY set, the owner only signs and that key pays the gas.
 */
export async function sendForShares(
  wallet: PolymarketWallet,
  calls: readonly Call[],
  label: string,
): Promise<Hex[]> {
  if (wallet.kind !== "deposit-wallet")
    return [await sendAsWallet(wallet, calls, label)];
  const owner = ownerAccount();
  if (relayerAccount) {
    const { forwarder } = await getContracts();
    return [await forwardCalls(owner, relayerAccount, forwarder, calls)];
  }
  const hashes: Hex[] = [];
  for (const call of calls) hashes.push(await sendFrom(owner, call));
  return hashes;
}

/** The key that pays for a call anyone may make, such as a redeem queue's `fulfill`. */
export function gasPayer(): PrivateKeyAccount {
  return relayerAccount ?? ownerAccount();
}
