// npm run requests
//
// The wallet's withdrawals in the redeem queues. A waiting request is paid as money comes back
// and keeps earning meanwhile; cancelling it returns the shares, still boosted. A parked request
// was taken out of the line because its payout failed or its shares are worth nothing: put it
// back at the end, or cancel it.

import { cancelCall, requeueCall } from "./calls";
import { choose, ownWallet, pickOne, run, titleOf, tokens, txUrl } from "./cli";
import { getContracts, getRequests } from "./robin-api";
import { sendForShares } from "./wallet";

run(async () => {
  const wallet = await ownWallet();
  const [contracts, requests] = await Promise.all([
    getContracts(),
    getRequests(wallet.address),
  ]);
  if (requests.length === 0) {
    console.log("No withdrawal of this wallet is in a queue.");
    return;
  }

  const request = await pickOne(
    requests,
    (r) =>
      `#${r.requestId} ${titleOf(r.polymarket, r.conditionId)}: ` +
      `${tokens(r.tokensLeft)} ${r.side.toUpperCase()} ${r.status}`,
    "Request",
  );
  const action = await choose(
    "What to do with it?",
    request.status === "parked"
      ? (["requeue", "cancel", "nothing"] as const)
      : (["cancel", "nothing"] as const),
  );
  if (action === "nothing") return;

  const queue = contracts.redeemQueues[request.asset];
  const id = BigInt(request.requestId);
  const call =
    action === "cancel"
      ? cancelCall(queue, id)
      : requeueCall(queue, id, wallet.address);
  const hashes = await sendForShares(wallet, [call], `Robin ${action}`);
  console.log(
    `${action === "cancel" ? "Cancelled" : "Back in line"}: ${txUrl(hashes[0])}`,
  );
});
