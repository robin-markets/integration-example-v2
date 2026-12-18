// npm run portfolio
//
// Read-only: a wallet's side of things. What it holds on Polymarket and can boost, what it has
// boosted with what that earned, and its withdrawals waiting in a redeem queue. Set
// WALLET_ADDRESS to look at any Polymarket wallet without a key.

import { FLAVOUR_LABEL, run, titleOf, tokens, walletToRead } from "./cli";
import { fetchPolymarketPositions } from "./polymarket-api";
import { getPositions, getRequests } from "./robin-api";

/** Tokens now, and how many of them are yield. */
function side(name: string, worth: string, principal: string): string | null {
  if (BigInt(worth) === 0n) return null;
  const earned = BigInt(worth) - BigInt(principal);
  return `${tokens(worth)} ${name}${earned > 0n ? ` (${tokens(earned)} earned)` : ""}`;
}

run(async () => {
  const wallet = await walletToRead();
  const [held, boosted, requests] = await Promise.all([
    fetchPolymarketPositions(wallet),
    getPositions(wallet),
    getRequests(wallet),
  ]);

  console.log("On Polymarket");
  if (held.length === 0) console.log("  Nothing.");
  for (const position of held) {
    const sizes = [
      position.yesSize > 0 && `${position.yesSize} YES`,
      position.noSize > 0 && `${position.noSize} NO`,
    ].filter(Boolean);
    console.log(
      `  ${position.title}: ${sizes.join(", ")}, ` +
        (position.flavour
          ? `${FLAVOUR_LABEL[position.flavour]} market`
          : "not a market Robin takes"),
    );
  }

  console.log("\nBoosted");
  if (boosted.length === 0) console.log("  Nothing.");
  for (const position of boosted) {
    const sides = [
      side("YES", position.yesTokens, position.yesPrincipal),
      side("NO", position.noTokens, position.noPrincipal),
    ].filter(Boolean);
    console.log(
      `  ${titleOf(position.market.polymarket, position.conditionId)}: ${sides.join(", ")}`,
    );
  }

  if (requests.length > 0) console.log("\nWithdrawals in the queue");
  for (const request of requests) {
    console.log(
      `  #${request.requestId} ${titleOf(request.polymarket, request.conditionId)}: ` +
        `${tokens(request.tokensLeft)} ${request.side.toUpperCase()} ${request.status}` +
        (BigInt(request.tokensPaid) > 0n
          ? `, ${tokens(request.tokensPaid)} paid so far`
          : ""),
    );
  }
});
