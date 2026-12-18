// npm run withdraw
//
// Takes boosted shares back to the wallet, with what they earned.
//
//   1. List the wallet's boosted positions (`GET /v1/wallets/{wallet}/positions`).
//   2. Pick token amounts and turn them into vault shares.
//   3. Plan the withdrawal against the chain (`GET /v1/withdrawals/preview`): each vault's part
//      is paid at once, or goes to its redeem queue and is paid as money comes back.
//   4. Send one call per vault, then the queues' `fulfill`.

import type { Hex } from "viem";
import { stakingVaultAbi } from "./abis";
import { withdrawalCalls, type Leg } from "./calls";
import {
  askAmount,
  confirm,
  FLAVOUR_LABEL,
  ownWallet,
  pickMany,
  run,
  titleOf,
  tokens,
  txUrl,
} from "./cli";
import { publicClient } from "./config";
import {
  getContracts,
  getPositions,
  previewWithdrawal,
  type Asset,
  type Contracts,
  type Flavour,
  type PreviewMarket,
  type WithdrawalSide,
} from "./robin-api";
import { sendFrom } from "./send";
import { gasPayer, sendForShares } from "./wallet";

/**
 * The shares that pay `amount` tokens. A share is not a token: the vault converts. All of a side
 * is all of its shares; anything less is what `previewWithdraw` names, which rounds up.
 */
async function sharesFor(
  contracts: Contracts,
  flavour: Flavour,
  positionId: bigint,
  amount: bigint,
  held: { shares: bigint; tokens: bigint },
): Promise<bigint> {
  if (amount === 0n) return 0n;
  if (amount >= held.tokens) return held.shares;
  const needed = await publicClient.readContract({
    address: contracts.stakingVaults[flavour],
    abi: stakingVaultAbi,
    functionName: "previewWithdraw",
    args: [positionId, amount],
  });
  return needed < held.shares ? needed : held.shares;
}

const describe = (name: string, side: WithdrawalSide) =>
  BigInt(side.shares) === 0n
    ? null
    : `${tokens(side.tokens)} ${name}: ${tokens(side.now)} now` +
      (BigInt(side.queued) > 0n ? `, ${tokens(side.queued)} queued` : "");

run(async () => {
  const wallet = await ownWallet();
  const contracts = await getContracts();

  const positions = await getPositions(wallet.address);
  if (positions.length === 0) {
    console.log("This wallet has nothing boosted.");
    return;
  }
  const picked = await pickMany(
    positions,
    (position) =>
      `${titleOf(position.market.polymarket, position.conditionId)}: ` +
      `${tokens(position.yesTokens)} YES, ${tokens(position.noTokens)} NO`,
    "Positions to withdraw",
  );

  const legs: Leg[] = [];
  const markets: PreviewMarket[] = [];
  for (const position of picked) {
    const { flavour, conditionId } = position;
    console.log(`\n${titleOf(position.market.polymarket, conditionId)}`);
    const sides = [
      {
        name: "YES",
        id: position.yesId,
        shares: position.yesShares,
        tokens: position.yesTokens,
      },
      {
        name: "NO",
        id: position.noId,
        shares: position.noShares,
        tokens: position.noTokens,
      },
    ];
    const shares: bigint[] = [];
    for (const side of sides) {
      const held = { shares: BigInt(side.shares), tokens: BigInt(side.tokens) };
      const amount =
        held.tokens > 0n
          ? await askAmount(`  ${side.name} to withdraw`, held.tokens)
          : 0n;
      const positionId = BigInt(side.id);
      const sideShares = await sharesFor(
        contracts,
        flavour,
        positionId,
        amount,
        held,
      );
      shares.push(sideShares);
      legs.push({ flavour, conditionId, positionId, amount: sideShares });
    }
    if (shares[0] + shares[1] === 0n) continue;
    markets.push({
      conditionId,
      negRisk: flavour === "ctf_neg_risk",
      yes: shares[0],
      no: shares[1],
    });
  }
  if (markets.length === 0) {
    console.log("Nothing to withdraw.");
    return;
  }

  const preview = await previewWithdrawal(markets);
  console.log();
  for (const market of preview.markets) {
    const position = picked.find(
      (p) =>
        p.conditionId === market.conditionId && p.flavour === market.flavour,
    );
    const sides = [describe("YES", market.yes), describe("NO", market.no)];
    console.log(
      `${titleOf(position?.market.polymarket ?? null, market.conditionId)}\n` +
        `  ${sides.filter(Boolean).join("; ")}`,
    );
  }
  for (const vault of preview.vaults) {
    if (vault.route === "blocked")
      console.log(
        `The ${FLAVOUR_LABEL[vault.flavour]} vault cannot pay all of this now, and its ` +
          "share transfers are paused, so nothing can go to the queue. Withdraw less, or later.",
      );
    else if (vault.route === "queue")
      console.log(
        `The ${FLAVOUR_LABEL[vault.flavour]} vault's part goes to the redeem queue` +
          (vault.pausedWithdrawals
            ? " and waits there until withdrawals resume."
            : ": what the pool has is paid at once, the rest as money comes back, usually within an hour."),
      );
  }
  if (!preview.ok) return;
  if (!(await confirm("\nWithdraw?"))) return;

  const direct = new Set(
    preview.vaults
      .filter((vault) => vault.route === "direct")
      .map((vault) => vault.flavour),
  );
  const ahead: Partial<Record<Asset, number>> = Object.fromEntries(
    preview.queues.map((queue) => [queue.asset, queue.ahead]),
  );
  const { calls, fulfill } = withdrawalCalls(
    contracts,
    wallet.address,
    legs,
    direct,
    ahead,
  );

  const hashes = await sendForShares(wallet, calls, "Robin withdrawal");
  for (const hash of hashes) console.log(`Sent: ${txUrl(hash)}`);

  // Anyone may call `fulfill`: it pays the line in order as far as the pool can, and does nothing
  // when the pool has nothing. Robin's keeper calls it whenever money has come back, so this
  // call only saves the wait for what the pool holds right now.
  for (const call of fulfill) {
    try {
      const hash: Hex = await sendFrom(gasPayer(), call);
      console.log(`Queue asked to pay what the pool has: ${txUrl(hash)}`);
    } catch {
      console.log(
        "Left to Robin's keeper, which pays the queue as money comes back.",
      );
    }
  }
  if (fulfill.length > 0)
    console.log("`npm run requests` shows what still waits.");
});
