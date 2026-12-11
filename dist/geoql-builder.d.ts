/**
 * Parameterized GeoQL document builders and page decoders for single-RTT nested hydration
 * (entity dossiers across 1..32 spaces, schema + rows screens).
 */
import type { GeoEntityCard, GeoGeoqlPage } from './types';
export interface BuildEntityCardGeoqlOptions {
    readonly perProperty?: number;
    readonly backlinks?: number;
    readonly names?: boolean;
}
/**
 * Builds a canonical GeoQL `entity` card document (DR-186) that hydrates an entity's statements,
 * resolved property & target names, and incoming backlinks across 1..32 spaces in one round trip.
 */
export declare function buildEntityCardGeoql(entityId: string, options?: BuildEntityCardGeoqlOptions): string;
/**
 * Decodes `POST /v1/knowledge/geoql` result pages from `buildEntityCardGeoql` into a structured
 * `GeoEntityCard` (matching Relay's `formatEntityPages` column layout).
 *
 * GeoDB `entity` card columns:
 *   0: propertyId, 1: value, 2: statementId, 3: subjectEntityId,
 *   4: propertyName, 5: targetName, 6: propertyCount
 */
export declare function decodeEntityCardGeoqlPages(pages: readonly GeoGeoqlPage[], meta: {
    readonly spaceId: string;
    readonly entityId: string;
}): GeoEntityCard;
//# sourceMappingURL=geoql-builder.d.ts.map