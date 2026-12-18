// Polymarket's relayer, the only way a Deposit Wallet executes: its owner signs a batch of calls
// as EIP-712 typed data, and the relayer sends it through the wallet factory and pays the gas.
//
// The relayer carries a wallet's calls to Polymarket's own contracts and its transfers of outcome
// tokens, to any address. That covers a boost (a transfer to a vault) and a purchase (a split at
// Polymarket and a transfer to Robin's pair buyer). It does not carry a call to one of Robin's
// contracts: those are the owner's own, see `sendForShares` in wallet.ts.

import { buildHmacSignature } from "@polymarket/client";
import type { Address, Hex, PrivateKeyAccount } from "viem";
import { depositWalletAbi } from "./abis";
import {
  builderCredentials,
  CHAIN_ID,
  POLYMARKET,
  POLYMARKET_RELAYER_URL,
  publicClient,
  USES_POLYMARKET_RELAYER,
} from "./config";
import type { Call } from "./send";

/** How long a signed batch stays submittable. */
const BATCH_LIFETIME_S = 600n;
const SUBMIT_PATH = "/submit";
const POLL_MS = 2_000;
const MAX_POLLS = 100;

type Submission = {
  type: "WALLET";
  /** The owner that signed. */
  from: Address;
  to: Address;
  nonce: string;
  signature: Hex;
  metadata: string;
  depositWalletParams: {
    depositWallet: Address;
    deadline: string;
    calls: { target: Address; value: string; data: Hex }[];
  };
};

type RelayerTransaction = {
  state:
    | "STATE_NEW"
    | "STATE_EXECUTED"
    | "STATE_MINED"
    | "STATE_CONFIRMED"
    | "STATE_INVALID"
    | "STATE_FAILED";
  transaction_hash: Hex | "";
  error_msg?: string | null;
};

class RelayerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function readBody<T>(response: Response, what: string): Promise<T> {
  const text = await response.text();
  if (!response.ok) {
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      // a plain-text error
    }
    throw new RelayerError(
      `Polymarket relayer ${what} failed (${response.status}): ${message}`,
      response.status,
    );
  }
  return JSON.parse(text) as T;
}

/** The headers that put a submission on your builder account. In a frontend, sign them on your server. */
async function builderHeaders(body: string): Promise<Record<string, string>> {
  const { key, secret, passphrase } = builderCredentials;
  if (!key || !secret || !passphrase) {
    if (USES_POLYMARKET_RELAYER)
      throw new Error(
        "Set POLY_BUILDER_API_KEY, POLY_BUILDER_SECRET and POLY_BUILDER_PASSPHRASE: Polymarket's relayer sponsors Deposit Wallet batches for builders only.",
      );
    return {};
  }
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    POLY_BUILDER_API_KEY: key,
    POLY_BUILDER_PASSPHRASE: passphrase,
    POLY_BUILDER_SIGNATURE: await buildHmacSignature(
      secret,
      timestamp,
      "POST",
      SUBMIT_PATH,
      body,
    ),
    POLY_BUILDER_TIMESTAMP: String(timestamp),
  };
}

async function signBatch(
  owner: PrivateKeyAccount,
  wallet: Address,
  calls: readonly Call[],
  nonce: bigint,
  deadline: bigint,
  metadata: string,
): Promise<Submission> {
  const batch = calls.map((call) => ({
    target: call.to,
    value: call.value,
    data: call.data,
  }));
  const signature = await owner.signTypedData({
    domain: {
      name: "DepositWallet",
      version: "1",
      chainId: CHAIN_ID,
      verifyingContract: wallet,
    },
    types: {
      Call: [
        { name: "target", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
      ],
      Batch: [
        { name: "wallet", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "calls", type: "Call[]" },
      ],
    },
    primaryType: "Batch",
    message: { wallet, nonce, deadline, calls: batch },
  });
  return {
    type: "WALLET",
    from: owner.address,
    to: POLYMARKET.depositWalletFactory,
    nonce: nonce.toString(),
    signature,
    metadata,
    depositWalletParams: {
      depositWallet: wallet,
      deadline: deadline.toString(),
      calls: batch.map((call) => ({ ...call, value: call.value.toString() })),
    },
  };
}

async function submit(submission: Submission): Promise<string> {
  const body = JSON.stringify(submission);
  const response = await fetch(`${POLYMARKET_RELAYER_URL}${SUBMIT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(await builderHeaders(body)),
    },
    body,
  });
  const { transactionID } = await readBody<{ transactionID: string }>(
    response,
    "submit",
  );
  return transactionID;
}

/** A stale nonce is refused as "batch nonce X does not match on-chain nonce Y". */
function onChainNonceOf(error: unknown): bigint | undefined {
  if (!(error instanceof RelayerError) || error.status !== 400)
    return undefined;
  const match = /does not match on-chain nonce\s+(\d+)/i.exec(error.message);
  return match ? BigInt(match[1]) : undefined;
}

/** Sends `calls` as one atomic batch of the Deposit Wallet and waits until it is confirmed. */
export async function relayDepositWalletBatch(
  owner: PrivateKeyAccount,
  wallet: Address,
  calls: readonly Call[],
  metadata: string,
): Promise<Hex> {
  const [nonce, block] = await Promise.all([
    publicClient.readContract({
      address: wallet,
      abi: depositWalletAbi,
      functionName: "nonce",
    }),
    publicClient.getBlock(),
  ]);
  // From the chain's clock, which the wallet checks the deadline against.
  const deadline = block.timestamp + BATCH_LIFETIME_S;

  let id: string;
  try {
    id = await submit(
      await signBatch(owner, wallet, calls, nonce, deadline, metadata),
    );
  } catch (error) {
    // A node can trail the chain right after a batch; the relayer's refusal names the nonce to sign.
    const current = onChainNonceOf(error);
    if (current === undefined) throw error;
    id = await submit(
      await signBatch(owner, wallet, calls, current, deadline, metadata),
    );
  }

  for (let i = 0; i < MAX_POLLS; i++) {
    const response = await fetch(
      `${POLYMARKET_RELAYER_URL}/v1/account/transactions/${id}`,
    );
    const transaction = await readBody<RelayerTransaction>(response, "status");
    if (transaction.state === "STATE_CONFIRMED" && transaction.transaction_hash)
      return transaction.transaction_hash;
    if (
      transaction.state === "STATE_FAILED" ||
      transaction.state === "STATE_INVALID"
    )
      throw new Error(
        transaction.error_msg ||
          `Polymarket relayer transaction ${id} ended in ${transaction.state}`,
      );
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`Timed out waiting for Polymarket relayer transaction ${id}`);
}
