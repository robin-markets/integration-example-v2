// npm run markets [conditionId ...]
//
// Read-only: what to show before a user boosts. The rate of each vault, what the pools can pay,
// the pauses, and the markets with the most boosted, or the markets you name.

import type { Hex } from "viem";
import { dollars, FLAVOUR_LABEL, percent, run, titleOf, tokens } from "./cli";
import {
  getMarkets,
  getStats,
  getTopMarkets,
  getVaults,
  type VaultMarket,
} from "./robin-api";

function describe(market: VaultMarket): string {
  const price = market.polymarket?.yesPrice;
  const state = market.polymarket?.closed ? "resolved" : "trading";
  return [
    titleOf(market.polymarket, market.conditionId),
    `    ${FLAVOUR_LABEL[market.flavour]} market, ${state}` +
      (price === null || price === undefined
        ? ""
        : `, YES at ${price.toFixed(3)}`),
    `    boosted: ${tokens(market.yesTokens)} YES, ${tokens(market.noTokens)} NO`,
  ].join("\n");
}

run(async () => {
  const conditionIds = process.argv.slice(2) as Hex[];
  const [stats, vaults, markets] = await Promise.all([
    getStats(),
    getVaults(),
    conditionIds.length > 0 ? getMarkets(conditionIds) : getTopMarkets(5),
  ]);

  console.log(
    `Total boosted ${dollars(stats.value)} in ${stats.marketCount} markets` +
      (stats.apy === null ? "" : `, up to ${percent(stats.apy)} APY`),
  );

  console.log("\nVaults");
  for (const vault of vaults) {
    const paused = [
      vault.pausedDeposits && "boosts paused",
      vault.pausedWithdrawals && "withdrawals paused",
      vault.pausedTransfers && "share transfers paused",
    ].filter(Boolean);
    console.log(
      `  ${FLAVOUR_LABEL[vault.flavour].padEnd(21)} up to ${percent(vault.apy)} APY, ` +
        `pool pays ${tokens(vault.poolLiquid)} now` +
        (vault.room === null ? "" : `, takes ${tokens(vault.room)} more`) +
        (paused.length > 0 ? `, ${paused.join(", ")}` : ""),
    );
  }

  console.log(
    conditionIds.length > 0 ? "\nMarkets" : "\nMarkets with the most boosted",
  );
  if (markets.length === 0) console.log("  Nobody has boosted these yet.");
  for (const market of markets) console.log(`\n  ${describe(market)}`);
});
