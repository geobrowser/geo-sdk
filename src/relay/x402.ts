/**
 * Zero-dependency x402 v2 EIP-3009 (`TransferWithAuthorization`) signing helpers for autonomous
 * AI agents and wallets paying for Geo Relay query credits on Base Mainnet (`eip155:8453`).
 *
 * Works with viem (`privateKeyToAccount` / `WalletClient`), Privy (`useSignTypedData`), or ethers.
 */

import type { GeoPaymentHandler, GeoX402AcceptOption, GeoX402Challenge } from './types.js';

export const BASE_MAINNET_CAIP2 = 'eip155:8453';
export const BASE_MAINNET_CHAIN_ID = 8453;
export const BASE_MAINNET_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as const;

export type Eip3009Authorization = {
  from: `0x${string}`;
  to: `0x${string}`;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: `0x${string}`;
};

export interface Eip3009TypedData {
  domain: {
    name: string;
    version: string;
    chainId: number;
    verifyingContract: `0x${string}`;
  };
  types: {
    TransferWithAuthorization: Array<{ name: string; type: string }>;
  };
  primaryType: 'TransferWithAuthorization';
  message: Eip3009Authorization;
}

export function parseEvmChainId(network: string): number {
  const match = /^eip155:(\d+)$/.exec(network.trim());
  return match ? Number(match[1]) : BASE_MAINNET_CHAIN_ID;
}

export function randomBytes32Hex(): `0x${string}` {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = '0x';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex as `0x${string}`;
}

/** Builds an EIP-712 `TransferWithAuthorization` payload for USDC (EIP-3009) on Base Mainnet. */
export function buildEip3009TypedData(input: {
  readonly from: `0x${string}`;
  readonly to: `0x${string}`;
  readonly valueAtomic: bigint | string;
  readonly asset?: `0x${string}`;
  readonly chainId?: number;
  readonly maxTimeoutSeconds?: number;
  readonly nowSeconds?: number;
  readonly nonce?: `0x${string}`;
  readonly tokenName?: string;
  readonly tokenVersion?: string;
}): Eip3009TypedData {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const timeout = Math.max(60, input.maxTimeoutSeconds ?? 300);
  const value = typeof input.valueAtomic === 'bigint' ? input.valueAtomic.toString() : input.valueAtomic;
  return {
    domain: {
      name: input.tokenName ?? 'USD Coin',
      version: input.tokenVersion ?? '2',
      chainId: input.chainId ?? BASE_MAINNET_CHAIN_ID,
      verifyingContract: input.asset ?? BASE_MAINNET_USDC,
    },
    types: {
      TransferWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'TransferWithAuthorization',
    message: {
      from: input.from,
      to: input.to,
      value,
      validAfter: String(Math.max(0, now - 60)),
      validBefore: String(now + timeout),
      nonce: input.nonce ?? randomBytes32Hex(),
    },
  };
}

/** Base64-encodes a signed EIP-3009 authorization into an x402 v2 `PAYMENT-SIGNATURE` header. */
export function encodeX402PaymentSignature(input: {
  readonly signature: string;
  readonly authorization: Eip3009Authorization;
  readonly network?: string;
  readonly scheme?: string;
}): string {
  const json = JSON.stringify({
    x402Version: 2,
    scheme: input.scheme ?? 'exact',
    network: input.network ?? BASE_MAINNET_CAIP2,
    payload: {
      signature: input.signature,
      authorization: input.authorization,
    },
  });
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

export interface CreateX402PaymentHandlerOptions {
  /** Payer EVM address (`0x...`) holding Base Mainnet USDC. */
  readonly address: `0x${string}`;
  /**
   * EIP-712 typed-data signer (e.g. `td => account.signTypedData(td)` from viem,
   * or Privy's `signTypedData`).
   */
  readonly signTypedData: (typedData: Eip3009TypedData) => Promise<string | { signature: string }>;
  /**
   * Safety cap per single settlement in USD (default `25` = $25 USDC). Refuses any challenge
   * requesting more than this cap so a misconfigured server can never drain a wallet.
   */
  readonly maxUsdPerPayment?: number;
  /** Preferred CAIP-2 network (default `eip155:8453`, Base Mainnet). */
  readonly preferredNetwork?: string;
}

function pickAccept(challenge: GeoX402Challenge, preferredNetwork: string): GeoX402AcceptOption | null {
  if (!challenge.accepts?.length) return null;
  return (
    challenge.accepts.find(a => a.scheme === 'exact' && a.network === preferredNetwork) ??
    challenge.accepts[0] ??
    null
  );
}

/**
 * Creates a drop-in `onPaymentRequired` callback for `createGeoClient(...)` so autonomous agents
 * and backend services automatically pay `402 Payment Required` challenges using Base Mainnet USDC.
 */
export function createX402PaymentHandler(options: CreateX402PaymentHandlerOptions): GeoPaymentHandler {
  const maxAtomic = BigInt(Math.round((options.maxUsdPerPayment ?? 25) * 1_000_000));
  const preferredNetwork = options.preferredNetwork ?? BASE_MAINNET_CAIP2;

  return async challenge => {
    const accept = pickAccept(challenge, preferredNetwork);
    if (!accept || !/^0x[0-9a-fA-F]{40}$/.test(accept.payTo)) return null;
    const requested = BigInt(accept.maxAmountRequired);
    if (requested <= 0n || requested > maxAtomic) return null;

    const typedData = buildEip3009TypedData({
      from: options.address,
      to: accept.payTo as `0x${string}`,
      valueAtomic: requested,
      asset: (accept.asset || BASE_MAINNET_USDC) as `0x${string}`,
      chainId: parseEvmChainId(accept.network || preferredNetwork),
      maxTimeoutSeconds: accept.maxTimeoutSeconds ?? 300,
    });
    const signed = await options.signTypedData(typedData);
    const signature = typeof signed === 'string' ? signed : signed.signature;
    return encodeX402PaymentSignature({
      signature,
      authorization: typedData.message,
      network: accept.network || preferredNetwork,
      scheme: accept.scheme || 'exact',
    });
  };
}
