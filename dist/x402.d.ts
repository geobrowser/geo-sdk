/**
 * Zero-dependency x402 v2 EIP-3009 (`TransferWithAuthorization`) signing helpers for autonomous
 * AI agents and wallets paying for Geo Relay query credits on Base Mainnet (`eip155:8453`).
 *
 * Works with viem (`privateKeyToAccount` / `WalletClient`), Privy (`useSignTypedData`), or ethers.
 */
import type { GeoPaymentHandler } from './types';
export declare const BASE_MAINNET_CAIP2 = "eip155:8453";
export declare const BASE_MAINNET_CHAIN_ID = 8453;
export declare const BASE_MAINNET_USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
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
        TransferWithAuthorization: Array<{
            name: string;
            type: string;
        }>;
    };
    primaryType: 'TransferWithAuthorization';
    message: Eip3009Authorization;
}
export declare function parseEvmChainId(network: string): number;
export declare function randomBytes32Hex(): `0x${string}`;
/** Builds an EIP-712 `TransferWithAuthorization` payload for USDC (EIP-3009) on Base Mainnet. */
export declare function buildEip3009TypedData(input: {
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
}): Eip3009TypedData;
/** Base64-encodes a signed EIP-3009 authorization into an x402 v2 `PAYMENT-SIGNATURE` header. */
export declare function encodeX402PaymentSignature(input: {
    readonly signature: string;
    readonly authorization: Eip3009Authorization;
    readonly network?: string;
    readonly scheme?: string;
}): string;
export interface CreateX402PaymentHandlerOptions {
    /** Payer EVM address (`0x...`) holding Base Mainnet USDC. */
    readonly address: `0x${string}`;
    /**
     * EIP-712 typed-data signer (e.g. `td => account.signTypedData(td)` from viem,
     * or Privy's `signTypedData`).
     */
    readonly signTypedData: (typedData: Eip3009TypedData) => Promise<string | {
        signature: string;
    }>;
    /**
     * Safety cap per single settlement in USD (default `25` = $25 USDC). Refuses any challenge
     * requesting more than this cap so a misconfigured server can never drain a wallet.
     */
    readonly maxUsdPerPayment?: number;
    /** Preferred CAIP-2 network (default `eip155:8453`, Base Mainnet). */
    readonly preferredNetwork?: string;
}
/**
 * Creates a drop-in `onPaymentRequired` callback for `createGeoClient(...)` so autonomous agents
 * and backend services automatically pay `402 Payment Required` challenges using Base Mainnet USDC.
 */
export declare function createX402PaymentHandler(options: CreateX402PaymentHandlerOptions): GeoPaymentHandler;
//# sourceMappingURL=x402.d.ts.map