// One contract call, and how a key sends one itself.

import type { Address, Hex, PrivateKeyAccount } from "viem";
import { publicClient, walletClientOf } from "./config";

/** A call a wallet makes. Every flow builds a list of these; the wallet kind decides how they are sent. */
export type Call = { to: Address; value: bigint; data: Hex };

/**
 * Sends `call` as a transaction of `account` and waits for it. The gas limit is the node's
 * estimate plus 30%: an estimate is the least that works in the block it was made on, and the
 * yield venues behind a boost or a withdrawal move between blocks.
 */
export async function sendFrom(
  account: PrivateKeyAccount,
  call: Call,
): Promise<Hex> {
  const gas = await publicClient.estimateGas({
    account: account.address,
    to: call.to,
    data: call.data,
    value: call.value,
  });
  const hash = await walletClientOf(account).sendTransaction({
    to: call.to,
    data: call.data,
    value: call.value,
    gas: (gas * 13n) / 10n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success")
    throw new Error(`Transaction ${hash} reverted`);
  return hash;
}
