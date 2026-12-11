/**
 * Canonical Geo EntityId derivation, UUID helpers, and GRC-20 root pins.
 *
 * Pure TypeScript (zero native/external dependencies): matches `spaces/common/entity_id.py`
 * bit-for-bit using RFC 7693 BLAKE2b-128 with UUIDv4 version/variant bits:
 *
 *   EntityId = v4(BLAKE2b-128("geo.<system>.entity.v1:" + canonical(system, value)))
 */
export declare const DEFAULT_RELAY_URL = "https://relay.geobrowser.io";
export declare const ONTOLOGY_SPACE_ID = "666b6cf365e248329359cb7393cca449";
/** Canonical GRC-20 root pins shared across all Geo spaces. */
export declare const SYS: {
    readonly Type: '8f151ba4de204e3c9cb499ddf96f48f1';
    readonly Name: 'a126ca530c8e48d5b88882c734c38935';
    readonly Description: '9b1f76ff9711404c861e59dc3fa7d037';
    readonly Property: '01412f8381894ab1836565c7fd358cc1';
    readonly TargetTypes: '9eea393f17dd4971a62ea603e8bfec20';
    readonly ValueType: '6d29d57849bb4959baf72cc696b1671a';
};
export declare const GEO: {
    readonly Type: 'e7d737c536764c609fa16aa64a8c90ad';
    readonly Property: '808a04ceb21c4d888ad12e240613e5ca';
    readonly Person: '7ed45f2bc48b419e8e4664d5ff680b0d';
    readonly Cover: '34f535072e6b42c5a84443981a77cfa2';
    readonly Avatar: '1155befffad549b7a2e0da4777b8792c';
    readonly Blocks: 'beaba5cba67741a8b35377030613fc70';
    readonly Image: 'ba4e41460010499da0a3caaa7f579d0e';
    readonly ImageUrl: '8a743832c0944a62b6650c3cc2f9c7bc';
};
/** Normalizes a 32-hex or dashed RFC 4122 UUID to 32 lowercase hex digits. Throws on invalid input. */
export declare function normalizeHexId(raw: string, field?: string): string;
/** Returns true when `raw` is a valid 32-hex or dashed UUID string. */
export declare function isValidHexId(raw: string): boolean;
/** Formats a 32-hex ID as a standard dashed UUID string. */
export declare function formatUuid(hex32: string): string;
/** Formats an entity ID for ISO GQL `$param` bindings (`"id:<32-hex>"`). */
export declare function geoRef(id: string): string;
/** Generates a fresh 32-lowercase-hex UUIDv4 idempotency key or local entity ID. */
export declare function randomUuidHex(): string;
export declare function blake2b(input: Uint8Array, digestLength?: number): Uint8Array;
/** Canonicalizes an external identifier for `system` matching `spaces/common/entity_id.py`. */
export declare function canonicalExternalId(system: string, value: string): string;
/**
 * Derives the deterministic canonical 32-lowercase-hex Geo `EntityId` for an external authority ID.
 *
 * Example: `entityId('wikidata', 'Q42')` -> `'cbfab1a0515548228ee3e08d5713c025'`.
 */
export declare function entityId(system: string, value: string): string;
//# sourceMappingURL=identity.d.ts.map