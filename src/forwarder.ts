// Gasless calls for the owner of a Deposit Wallet. The staking vaults and the redeem queues trust
// one ERC-2771 forwarder (OpenZeppelin's ERC2771Forwarder): the owner signs a request, anyone
// submits it and pays the gas, and the contract sees the owner as the caller.
//
// Robin's own relayer serves its app only. To sponsor these calls for your users, submit the
// signed requests from a key of yours, as this file does with RELAYER_PRIVATE_KEY.

import {
  encodeFunctionData,
  multicall3Abi,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem";
import { forwarderAbi } from "./abis";
import { CHAIN_ID, POLYMARKET, publicClient } from "./config";
import { sendFrom, type Call } from "./send";

/** How long a signed request stays submittable. */
const REQUEST_LIFETIME_S = 600;

const FORWARD_REQUEST_TYPES = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
} as const;

/**
 * The owner signs one request per call, the relayer sends them in one transaction that reverts
 * unless every call succeeds.
 */
export async function forwardCalls(
  owner: PrivateKeyAccount,
  relayer: PrivateKeyAccount,
  forwarder: Address,
  calls: readonly Call[],
): Promise<Hex> {
  const [nonce, domain, block, gas] = await Promise.all([
    publicClient.readContract({
      address: forwarder,
      abi: forwarderAbi,
      functionName: "nonces",
      args: [owner.address],
    }),
    publicClient.readContract({
      address: forwarder,
      abi: forwarderAbi,
      functionName: "eip712Domain",
    }),
    publicClient.getBlock(),
    // The contract sees the owner as the caller either way, so each call is estimated as the owner's own.
    Promise.all(
      calls.map((call) =>
        publicClient.estimateGas({
          account: owner.address,
          to: call.to,
          data: call.data,
        }),
      ),
    ),
  ]);
  const [, name, version] = domain;
  // From the chain's clock, which the forwarder checks the deadline against.
  const deadline = Number(block.timestamp) + REQUEST_LIFETIME_S;

  const executes: Call[] = [];
  for (const [i, call] of calls.entries()) {
    const request = {
      from: owner.address,
      to: call.to,
      value: 0n,
      // The gas the forwarder passes to the call is part of what is signed: leave headroom.
      gas: (gas[i] * 13n) / 10n + 50_000n,
      deadline,
      data: call.data,
    };
    const signature = await owner.signTypedData({
      domain: {
        name,
        version,
        chainId: CHAIN_ID,
        verifyingContract: forwarder,
      },
      types: FORWARD_REQUEST_TYPES,
      primaryType: "ForwardRequest",
      // The forwarder takes a signer's nonces in order.
      message: { ...request, nonce: nonce + BigInt(i) },
    });
    executes.push({
      to: forwarder,
      value: 0n,
      data: encodeFunctionData({
        abi: forwarderAbi,
        functionName: "execute",
        args: [{ ...request, signature }],
      }),
    });
  }

  // `execute` reverts when its call does; Multicall3 makes several of them one transaction.
  const transaction: Call =
    executes.length === 1
      ? executes[0]
      : {
          to: POLYMARKET.multicall3,
          value: 0n,
          data: encodeFunctionData({
            abi: multicall3Abi,
            functionName: "aggregate3",
            args: [
              executes.map((execute) => ({
                target: execute.to,
                allowFailure: false,
                callData: execute.data,
              })),
            ],
          }),
        };
  return sendFrom(relayer, transaction);
}
