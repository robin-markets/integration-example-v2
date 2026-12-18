// npm run boost
//
// Boosts positions the wallet holds on Polymarket: one transfer of outcome tokens per vault.
//
//   1. List what the wallet holds (Polymarket's Data API).
//   2. Read the exact balances on chain and pick amounts.
//   3. Check the boost against the chain (`GET /v1/boosts/preview`).
//   4. Send the transfers as the wallet.

import { erc1155Abi } from "viem";
import { boostCalls, type Leg } from "./calls";
import {
  askAmount,
  confirm,
  FLAVOUR_LABEL,
  ownWallet,
  percent,
  pickMany,
  run,
  tokens,
  txUrl,
} from "./cli";
import { publicClient } from "./config";
import { fetchPolymarketPositions } from "./polymarket-api";
import {
  getContracts,
  previewBoost,
  type Flavour,
  type PreviewMarket,
} from "./robin-api";
import { sendAsWallet } from "./wallet";

run(async () => {
  const wallet = await ownWallet();
  const contracts = await getContracts();

  const held = (await fetchPolymarketPositions(wallet.address)).filter(
    (position) => position.flavour !== null,
  );
  if (held.length === 0) {
    console.log("This wallet holds nothing Robin can boost.");
    return;
  }
  const picked = await pickMany(
    held,
    (position) =>
      `${position.title} (${FLAVOUR_LABEL[position.flavour!]}): ` +
      `${position.yesSize} YES, ${position.noSize} NO`,
    "Positions to boost",
  );

  const legs: Leg[] = [];
  const markets: PreviewMarket[] = [];
  for (const position of picked) {
    const flavour = position.flavour as Flavour;
    // Polymarket reports sizes as decimal numbers; the transfer needs the exact balance.
    const [yesBalance, noBalance] = await publicClient.readContract({
      address:
        flavour === "v2"
          ? contracts.positionManager
          : contracts.conditionalTokens,
      abi: erc1155Abi,
      functionName: "balanceOfBatch",
      args: [
        [wallet.address, wallet.address],
        [position.yesId, position.noId],
      ],
    });
    console.log(`\n${position.title}`);
    const yes =
      yesBalance > 0n ? await askAmount("  YES to boost", yesBalance) : 0n;
    const no =
      noBalance > 0n ? await askAmount("  NO to boost", noBalance) : 0n;
    if (yes + no === 0n) continue;
    const { conditionId } = position;
    legs.push(
      { flavour, conditionId, positionId: position.yesId, amount: yes },
      { flavour, conditionId, positionId: position.noId, amount: no },
    );
    markets.push({ conditionId, negRisk: position.negRisk, yes, no });
  }
  if (markets.length === 0) {
    console.log("Nothing to boost.");
    return;
  }

  // Reads the chain at one block: pauses, and whether the yield pool takes what the boost pairs.
  const preview = await previewBoost(markets);
  console.log();
  for (const [i, market] of preview.markets.entries()) {
    const title = picked.find(
      (position) => position.conditionId === market.conditionId,
    )?.title;
    console.log(
      `${title}\n` +
        `  boosting ${tokens(markets[i].yes)} YES, ${tokens(markets[i].no)} NO` +
        (market.apy === null ? "" : `, up to ${percent(market.apy)} APY`) +
        (market.monthlyYield
          ? `, about ${tokens(market.monthlyYield.yesTokens)} YES and ` +
            `${tokens(market.monthlyYield.noTokens)} NO a month once paired`
          : ""),
    );
  }
  for (const refusal of preview.refusals) {
    console.log(
      refusal.code === "pool_full"
        ? `The ${refusal.asset} yield pool takes ${tokens(refusal.room)} now, ` +
            `and this boost pairs ${tokens(refusal.pairs)} at once: boost less.`
        : `The ${FLAVOUR_LABEL[refusal.flavour]} vault is paused for boosts.`,
    );
  }
  if (!preview.ok) return;
  if (!(await confirm("\nBoost?"))) return;

  const hash = await sendAsWallet(
    wallet,
    boostCalls(contracts, wallet.address, legs),
    "Robin boost",
  );
  console.log(`Boosted: ${txUrl(hash)}`);
});
