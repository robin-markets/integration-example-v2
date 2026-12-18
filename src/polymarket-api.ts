// What a Polymarket wallet holds, from Polymarket's public Data API v2, and which of Robin's
// vaults takes each position.

import type { Address, Hex } from "viem";
import { POLYMARKET_DATA_API_URL } from "./config";
import type { Flavour } from "./robin-api";

/** One row of `GET /v2/positions`, the fields read here: one outcome of one market. */
type PositionRow = {
  condition_id: Hex;
  /** The ERC-1155 id of the outcome held, and of the market's other outcome. */
  token_id: string;
  opposite_token_id: string;
  /** 0 is the first outcome (YES), 1 the second (NO). The label in `outcome` is free text. */
  outcome_index: number;
  /** Tokens held, as a decimal number. Read the exact balance on chain before sending. */
  current_size: number;
  title: string;
  /** The market resolved and the tokens are still held. */
  redeemable: boolean;
  /** Polymarket's neg-risk flag: a multi-outcome event's market. */
  negative_risk: boolean;
};

type Page = {
  data: PositionRow[] | null;
  pagination?: { next_cursor: string | null };
};

export type PolymarketPosition = {
  conditionId: Hex;
  title: string;
  negRisk: boolean;
  resolved: boolean;
  /** The vault that takes the market's tokens; null when Robin takes none of them. */
  flavour: Flavour | null;
  yesId: bigint;
  noId: bigint;
  /** Tokens held on each side, as Polymarket reports them. */
  yesSize: number;
  noSize: number;
};

/**
 * A Polymarket V2 condition id is 31 structured bytes with a zero byte behind them: the module in
 * the first byte, 8 reserved bytes that are zero, the outcome in the last. A legacy condition id
 * is a hash, which does not look like that. The Data API marks neither.
 */
function v2ModuleOf(conditionId: Hex): number | null {
  const id = BigInt(conditionId);
  const moduleId = Number(id >> 248n);
  const reserved = (id >> 40n) & ((1n << 64n) - 1n);
  const outcome = id & 0xffn;
  return moduleId !== 0 && reserved === 0n && outcome === 0n ? moduleId : null;
}

/** The two V2 modules whose markets are one YES and one NO per unit of collateral. */
const V2_BINARY_MODULE = 1;
const V2_NEG_RISK_MODULE = 2;

/** Which vault a market's tokens go to. Robin has one per kind of Polymarket market. */
export function flavourOf(conditionId: Hex, negRisk: boolean): Flavour | null {
  const v2Module = v2ModuleOf(conditionId);
  if (v2Module === null) return negRisk ? "ctf_neg_risk" : "ctf";
  return v2Module === V2_BINARY_MODULE || v2Module === V2_NEG_RISK_MODULE
    ? "v2"
    : null;
}

/** Everything the wallet holds, one entry per market. `wallet` is the Polymarket wallet, not its owner. */
export async function fetchPolymarketPositions(
  wallet: Address,
): Promise<PolymarketPosition[]> {
  const markets = new Map<Hex, PolymarketPosition>();
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({
      user: wallet.toLowerCase(),
      sort_by: "CURRENT_VALUE",
      sort_direction: "DESC",
    });
    // Later pages take their size from the cursor.
    if (cursor) query.set("cursor", cursor);
    else query.set("limit", "500");
    const response = await fetch(
      `${POLYMARKET_DATA_API_URL}/v2/positions?${query}`,
    );
    if (!response.ok)
      throw new Error(`Polymarket positions failed: ${response.status}`);
    const page = (await response.json()) as Page;

    for (const row of page.data ?? []) {
      const conditionId = row.condition_id.toLowerCase() as Hex;
      const held = BigInt(row.token_id);
      const other = BigInt(row.opposite_token_id);
      const isYes = row.outcome_index === 0;
      const market = markets.get(conditionId) ?? {
        conditionId,
        title: row.title,
        negRisk: row.negative_risk,
        resolved: row.redeemable,
        flavour: flavourOf(conditionId, row.negative_risk),
        yesId: isYes ? held : other,
        noId: isYes ? other : held,
        yesSize: 0,
        noSize: 0,
      };
      if (isYes) market.yesSize = row.current_size;
      else market.noSize = row.current_size;
      markets.set(conditionId, market);
    }
    cursor = page.pagination?.next_cursor ?? null;
  } while (cursor);
  return [...markets.values()];
}
