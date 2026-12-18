// The functions the flows call, nothing more. The full ABIs are on the explorers: every address
// in the docs links to verified source.

import { parseAbi } from "viem";

// ============ Robin ============

/** A staking vault. Its shares are ERC-1155 tokens whose id is the position id. */
export const stakingVaultAbi = parseAbi([
  "function redeem(uint256[] positionIds, uint256[] shares, address receiver, address owner, uint256 referralCode) returns (uint256[] assets)",
  "function previewRedeem(uint256 positionId, uint256 shares) view returns (uint256)",
  "function previewWithdraw(uint256 positionId, uint256 assets) view returns (uint256)",
  "function maxRedeem(uint256 positionId) view returns (uint256)",
  "function balanceOf(address account, uint256 id) view returns (uint256)",
]);

export const redeemQueueAbi = parseAbi([
  "function fulfill(uint256 maxEntries) returns (uint256 paid)",
  "function cancel(uint256 id) returns (uint256 shares)",
  "function requeue(uint256 id, address receiver)",
]);

export const liquidityPoolAbi = parseAbi([
  "struct Quote { address vault; uint256 positionId; uint256 amount; uint256 price; uint256 deadline; uint256 salt; }",
  "function buy(Quote q, bytes signature) returns (uint256 cost)",
]);

/** OpenZeppelin's ERC2771Forwarder, which the vaults and the redeem queues trust. */
export const forwarderAbi = parseAbi([
  "struct ForwardRequestData { address from; address to; uint256 value; uint256 gas; uint48 deadline; bytes data; bytes signature; }",
  "function nonces(address owner) view returns (uint256)",
  "function execute(ForwardRequestData request) payable",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);

// ============ Polymarket wallets ============

export const depositWalletFactoryAbi = parseAbi([
  "function predictWalletAddress(bytes32 id) view returns (address)",
  "function predictLegacyWalletAddress(bytes32 id) view returns (address)",
]);

export const depositWalletAbi = parseAbi([
  "function nonce() view returns (uint256)",
]);

export const safeProxyFactoryAbi = parseAbi([
  "function computeProxyAddress(address user) view returns (address)",
]);

export const safeAbi = parseAbi([
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool success)",
]);

export const multiSendAbi = parseAbi([
  "function multiSend(bytes transactions) payable",
]);

export const proxyWalletFactoryAbi = parseAbi([
  "struct ProxyCall { uint8 typeCode; address to; uint256 value; bytes data; }",
  "function proxy(ProxyCall[] calls) payable returns (bytes[] returnValues)",
]);

// ============ Polymarket collateral ============

export const offrampAbi = parseAbi([
  "function unwrap(address _asset, address _to, uint256 _amount)",
]);

/** Polymarket's collateral adapters keep ConditionalTokens' signature and split pUSD. */
export const collateralAdapterAbi = parseAbi([
  "function splitPosition(address collateralToken, bytes32 parentCollectionId, bytes32 conditionId, uint256[] partition, uint256 amount)",
]);

export const routerAbi = parseAbi([
  "function split(bytes31 conditionId, uint256 amount)",
]);
