/**
 * Injection-safe, parameterized ISO GQL query builder for Geo Space Apps and SDK consumers.
 *
 * Uses backticked canonical 32-hex Type & Property IDs (never raw user strings) and binds every
 * filter value through `$pN` GQL parameters (`id:<32-hex>` for entity references).
 */
import type { GeoGqlParamScalar } from './types';
export type GeoGqlFilterOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'startsWith' | 'endsWith' | 'in' | 'isNull' | 'isNotNull';
export interface GeoGqlWhereRule {
    readonly property: string;
    readonly op: GeoGqlFilterOp;
    readonly value?: GeoGqlParamScalar | readonly GeoGqlParamScalar[];
    /** When true, compares via an outgoing typed Reference edge `EXISTS { MATCH (n)-[:prop]->(t) WHERE t = $p }`. */
    readonly isReference?: boolean;
}
export interface GeoGqlOrderSpec {
    readonly property: string;
    readonly direction?: 'asc' | 'desc';
}
export interface BuildRowsGqlInput {
    readonly typeId: string;
    readonly properties?: readonly string[];
    /** Optional map of canonical property ID -> Geo valueType (e.g. `'Reference'`, `'text'`). */
    readonly propertyValueTypes?: Readonly<Record<string, string | null | undefined>>;
    readonly where?: string | readonly GeoGqlWhereRule[];
    readonly order?: string | GeoGqlOrderSpec;
    readonly limit?: number;
}
export interface BuiltRowsGql {
    readonly query: string;
    readonly params: Record<string, GeoGqlParamScalar>;
    /** Maps result column aliases (`p00`, `p01`, ...) back to their canonical 32-hex property IDs. */
    readonly propertyColumns: ReadonlyArray<{
        readonly alias: string;
        readonly propertyId: string;
        readonly valueType?: string;
    }>;
}
/** Parses a GeoGenesis / Tables `where` JSON string or structured rule list into `GeoGqlWhereRule[]`. */
export declare function parseWhereRules(raw?: string | readonly GeoGqlWhereRule[], propertyValueTypes?: Readonly<Record<string, string | null | undefined>>): GeoGqlWhereRule[];
/** Parses a GeoGenesis / Tables `order` parameter (`"<propHex>:desc"`, JSON, or structured object). */
export declare function parseOrderSpec(raw?: string | GeoGqlOrderSpec): GeoGqlOrderSpec | null;
/**
 * Compiles a Space App typed rows/collection request into a parameterized ISO GQL query suitable
 * for `client.queryGql({ spaces, query, params, limit, cursor })`.
 */
export declare function buildRowsGql(input: BuildRowsGqlInput): BuiltRowsGql;
/**
 * Compiles a single-RTT parameterized ISO GQL lookup for one entity across 1..32 spaces.
 */
export declare function buildEntityGql(input: {
    readonly entityId: string;
    readonly properties?: readonly string[];
}): {
    readonly query: string;
    readonly params: Record<string, GeoGqlParamScalar>;
    readonly propertyColumns: ReadonlyArray<{
        readonly alias: string;
        readonly propertyId: string;
    }>;
};
//# sourceMappingURL=gql-builder.d.ts.map