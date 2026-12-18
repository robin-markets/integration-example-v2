// npm run buy [resolved]
//
// Buys shares a liquidity pool sells, at Polymarket's order-book price without Polymarket's fee.
//
//   1. Check that sales are open where the request comes from (`GET /v1/sales/status`).
//   2. List the offers (`GET /v1/offers`).
//   3. Ask for a signed price for one purchase (`POST /v1/quotes`). It holds 30 seconds.
//   4. Pay from the wallet's pUSD. The shares land in the wallet, ready to boost.

import { erc20Abi } from "viem";
import { purchaseCalls } from "./calls";
import {
  askAmount,
  confirm,
  FLAVOUR_LABEL,
  ownWallet,
  percent,
  pickOne,
  run,
  titleOf,
  tokens,
  txUrl,
} from "./cli";
import { publicClient } from "./config";
import {
  getContracts,
  getOffers,
  getSalesStatus,
  requestQuote,
} from "./robin-api";
import { sendAsWallet } from "./wallet";

/** A quote with less than this left is not sent: the transaction has to land before the deadline. */
const MIN_SECONDS_LEFT = 5;

run(async () => {
  const wallet = await ownWallet();
  const tab = process.argv[2] === "resolved" ? "resolved" : "trading";

  const [contracts, status] = await Promise.all([
    getContracts(),
    getSalesStatus(),
  ]);
  // The API decides by where the request comes from. In a frontend, make these requests from
  // the user's browser, so that the user's own location counts.
  if (status.blocked) {
    console.log("Buying is not available where this request comes from.");
    return;
  }

  const offers = (await getOffers(tab)).filter(
    (offer) => status.open[offer.asset],
  );
  if (offers.length === 0) {
    console.log(`The pools sell nothing in ${tab} markets right now.`);
    return;
  }
  const offer = await pickOne(
    offers,
    (o) =>
      `${titleOf(o.polymarket, o.conditionId)} (${FLAVOUR_LABEL[o.flavour]}): ` +
      `${tokens(o.tokens)} ${o.side.toUpperCase()} at about ${o.price.toFixed(3)}` +
      (o.discount > 0 ? `, ${percent(o.discount)} below Polymarket` : ""),
    "Offer",
  );

  // A Polymarket wallet pays in pUSD, also where the pool takes USDC.e: the calls unwrap it.
  const balance = await publicClient.readContract({
    address: contracts.polyUsd,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [wallet.address],
  });
  if (balance === 0n) {
    console.log("This wallet holds no pUSD to pay with.");
    return;
  }
  const spend = await askAmount("pUSD to spend", balance);
  if (spend === 0n) return;

  const received = Date.now();
  const quote = await requestQuote({
    vault: offer.vault,
    positionId: offer.positionId,
    spend: spend.toString(),
  });
  const onPolymarket = BigInt(quote.bookCost) + BigInt(quote.polymarketFee);
  console.log(
    `\n${tokens(quote.quote.amount)} ${offer.side.toUpperCase()} for ${tokens(quote.cost)} pUSD` +
      (onPolymarket > 0n
        ? ` (Polymarket: ${tokens(onPolymarket)} with its fee, for the shares its book holds)`
        : ""),
  );
  if (!(await confirm(`Buy? The price holds ${quote.expiresIn} seconds.`)))
    return;
  const secondsLeft = quote.expiresIn - (Date.now() - received) / 1000;
  if (secondsLeft < MIN_SECONDS_LEFT) {
    console.log("The price ran out. Run the script again for a new one.");
    return;
  }

  const hash = await sendAsWallet(
    wallet,
    purchaseCalls(
      contracts,
      wallet.kind,
      wallet.address,
      {
        flavour: offer.flavour,
        conditionId: offer.conditionId,
        yesId: BigInt(offer.yesId),
        noId: BigInt(offer.noId),
      },
      quote,
    ),
    "Robin purchase",
  );
  console.log(`Bought: ${txUrl(hash)}`);
});
