// Terminal helpers for the scripts: which wallet they act for, prompts and formatting. Nothing
// here is part of an integration.

import * as readline from "node:readline";
import { formatUnits, parseUnits, type Address, type Hex } from "viem";
import {
  hasOwnerKey,
  ownerAccount,
  TOKEN_DECIMALS,
  watchedAddress,
} from "./config";
import type { Flavour, PolymarketInfo } from "./robin-api";
import { findWallet, WALLET_KIND_LABEL, type PolymarketWallet } from "./wallet";

// ============ The wallet a script acts for ============

/** The Polymarket wallet of EOA_PRIVATE_KEY, which the scripts that send need. */
export async function ownWallet(): Promise<PolymarketWallet> {
  const owner = ownerAccount().address;
  const wallet = await findWallet(owner);
  if (!wallet)
    throw new Error(
      `No Polymarket wallet found for ${owner}. Trade on Polymarket once with this key to get one.`,
    );
  console.log(`${WALLET_KIND_LABEL[wallet.kind]} ${wallet.address}`);
  console.log(`Owner ${owner}\n`);
  return wallet;
}

/** The wallet to read: WALLET_ADDRESS as it is, or the wallet of EOA_PRIVATE_KEY. */
export async function walletToRead(): Promise<Address> {
  const watched = watchedAddress();
  if (watched) {
    console.log(`Wallet ${watched}\n`);
    return watched;
  }
  if (!hasOwnerKey())
    throw new Error("Set WALLET_ADDRESS or EOA_PRIVATE_KEY in .env");
  return (await ownWallet()).address;
}

// ============ Formatting ============

/** Without the zeros a whole amount ends in. */
const trim = (value: string) =>
  value.includes(".") ? value.replace(/\.?0+$/, "") : value;

/** A 6-decimal token amount, as the API and the contracts give it. */
export const tokens = (units: bigint | string) =>
  trim(formatUnits(BigInt(units), TOKEN_DECIMALS));

/** A rate the API gives as a fraction. */
export const percent = (rate: number) => `${(rate * 100).toFixed(2)}%`;

export const dollars = (value: number) =>
  `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export const FLAVOUR_LABEL: Record<Flavour, string> = {
  ctf: "legacy",
  ctf_neg_risk: "legacy multi-outcome",
  v2: "V2",
};

export const titleOf = (polymarket: PolymarketInfo | null, conditionId: Hex) =>
  polymarket?.question ?? conditionId;

export const txUrl = (hash: Hex) => `https://polygonscan.com/tx/${hash}`;

// ============ Prompts ============

let lines: AsyncIterableIterator<string> | undefined;
let prompts: readline.Interface | undefined;

async function ask(prompt: string): Promise<string> {
  if (!lines) {
    prompts = readline.createInterface({ input: process.stdin });
    lines = prompts[Symbol.asyncIterator]();
  }
  process.stdout.write(prompt);
  const { value, done } = await lines.next();
  if (done) throw new Error("No more input.");
  return (value as string).trim();
}

/** A 6-decimal amount up to `max`: a number, blank or "max" for all of it, "skip" for none. */
export async function askAmount(prompt: string, max: bigint): Promise<bigint> {
  for (;;) {
    const answer = (
      await ask(
        `${prompt} (max ${tokens(max)}, blank for max, "skip" for none): `,
      )
    ).toLowerCase();
    if (answer === "" || answer === "max" || answer === "all") return max;
    if (answer === "skip" || answer === "none") return 0n;
    try {
      const amount = parseUnits(answer, TOKEN_DECIMALS);
      if (amount >= 0n && amount <= max) return amount;
    } catch {
      // not a number
    }
    console.log(`Enter a number from 0 to ${tokens(max)}.`);
  }
}

/** One or more of `items`: "1,3" or "all". */
export async function pickMany<T>(
  items: T[],
  label: (item: T) => string,
  prompt: string,
): Promise<T[]> {
  items.forEach((item, i) => console.log(`  [${i + 1}] ${label(item)}`));
  console.log();
  for (;;) {
    const answer = await ask(
      `${prompt} (numbers separated by commas, or "all"): `,
    );
    if (answer.toLowerCase() === "all") return [...items];
    const picked = [
      ...new Set(answer.split(",").map((part) => Number(part.trim()) - 1)),
    ];
    if (
      picked.length > 0 &&
      picked.every((i) => Number.isInteger(i) && i >= 0 && i < items.length)
    )
      return picked.map((i) => items[i]);
    console.log(`Enter numbers from 1 to ${items.length}.`);
  }
}

export async function pickOne<T>(
  items: T[],
  label: (item: T) => string,
  prompt: string,
): Promise<T> {
  items.forEach((item, i) => console.log(`  [${i + 1}] ${label(item)}`));
  console.log();
  for (;;) {
    const i = Number(await ask(`${prompt} (a number): `)) - 1;
    if (Number.isInteger(i) && i >= 0 && i < items.length) return items[i];
    console.log(`Enter a number from 1 to ${items.length}.`);
  }
}

/** One of `choices`, each named by its first letter. */
export async function choose<T extends string>(
  prompt: string,
  choices: readonly T[],
): Promise<T> {
  const names = choices.map((choice) => `[${choice[0]}]${choice.slice(1)}`);
  for (;;) {
    const answer = (
      await ask(`${prompt} ${names.join(" / ")}: `)
    ).toLowerCase();
    const choice = choices.find(
      (name) => name === answer || name[0] === answer,
    );
    if (choice) return choice;
  }
}

/** Yes only on "y" or "yes": Enter alone does nothing. */
export async function confirm(prompt: string): Promise<boolean> {
  const answer = (await ask(`${prompt} [y/N] `)).toLowerCase();
  return answer === "y" || answer === "yes";
}

/** Runs a script, prints why it failed, and lets the process end. */
export function run(script: () => Promise<void>): void {
  script()
    .catch((error: unknown) => {
      console.error(`\n${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    })
    .finally(() => prompts?.close());
}
