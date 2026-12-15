/**
 * Parameterized GeoQL document builders and page decoders for single-RTT nested hydration
 * (entity dossiers across 1..32 spaces, schema + rows screens).
 */

import { isValidHexId, normalizeHexId, SYS } from './identity.js';
import type {
  GeoEntityBacklink,
  GeoEntityCard,
  GeoEntityStatement,
  GeoGeoqlPage,
  GeoJsonValue,
} from './types.js';

export interface BuildEntityCardGeoqlOptions {
  readonly perProperty?: number;
  readonly backlinks?: number;
  readonly names?: boolean;
}

/**
 * Builds a canonical GeoQL `entity` card document (DR-186) that hydrates an entity's statements,
 * resolved property & target names, and incoming backlinks across 1..32 spaces in one round trip.
 */
export function buildEntityCardGeoql(
  entityId: string,
  options: BuildEntityCardGeoqlOptions = {}
): string {
  const entityHex = normalizeHexId(entityId, 'entityId');
  const perProperty = Math.max(1, Math.min(100, Math.floor(options.perProperty ?? 10)));
  const backlinks = Math.max(0, Math.min(200, Math.floor(options.backlinks ?? 50)));
  const names = options.names !== false;
  return (
    `.{ .version = 1, .select = .{ .card = .{ .field = "entity", ` +
    `.args = .{ .id = "${entityHex}", .names = ${names ? 'true' : 'false'}, ` +
    `.per_property = ${perProperty}, .backlinks = ${backlinks} }, .select = .{} } } }`
  );
}

function asString(val: GeoJsonValue | undefined): string | null {
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function asNumber(val: GeoJsonValue | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function inferValueType(value: GeoJsonValue, targetName: string | null): string | null {
  if (targetName !== null) return 'Reference';
  if (typeof value === 'string') {
    if (isValidHexId(value)) return 'Reference';
    return 'text';
  }
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  return null;
}

/**
 * Decodes `POST /v1/knowledge/geoql` result pages from `buildEntityCardGeoql` into a structured
 * `GeoEntityCard` (matching Relay's `formatEntityPages` column layout).
 *
 * GeoDB `entity` card columns:
 *   0: propertyId, 1: value, 2: statementId, 3: subjectEntityId,
 *   4: propertyName, 5: targetName, 6: propertyCount
 */
export function decodeEntityCardGeoqlPages(
  pages: readonly GeoGeoqlPage[],
  meta: { readonly spaceId: string; readonly entityId: string }
): GeoEntityCard {
  const spaceId = normalizeHexId(meta.spaceId, 'spaceId');
  const entityId = normalizeHexId(meta.entityId, 'entityId');

  let name: string | null = null;
  let description: string | null = null;
  const statements: GeoEntityStatement[] = [];
  const backlinks: GeoEntityBacklink[] = [];

  for (const page of pages) {
    if (page.columns.length < 4) continue;
    for (const row of page.rows) {
      const propId = asString(row[0]);
      if (!propId) continue;
      const value: GeoJsonValue = row[1] ?? null;
      const statementId = asString(row[2]);
      const rowEntity = asString(row[3]);
      const propertyName = asString(row[4]);
      const targetName = asString(row[5]);
      const propertyCount = asNumber(row[6]);

      const normalizedProp = isValidHexId(propId) ? normalizeHexId(propId, 'propertyId') : propId;
      const normalizedRowEntity =
        rowEntity && isValidHexId(rowEntity) ? normalizeHexId(rowEntity, 'entityId') : rowEntity;
      const isOutgoing = !normalizedRowEntity || normalizedRowEntity === entityId;

      if (isOutgoing) {
        if (name === null && normalizedProp === SYS.Name && typeof value === 'string') {
          name = value;
        }
        if (description === null && normalizedProp === SYS.Description && typeof value === 'string') {
          description = value;
        }
        statements.push({
          statementId,
          spaceId: null,
          propertyId: normalizedProp,
          propertyName,
          valueType: inferValueType(value, targetName),
          value,
          targetName,
          propertyCount,
        });
      } else if (normalizedRowEntity) {
        backlinks.push({
          statementId,
          spaceId: null,
          subjectId: normalizedRowEntity,
          propertyId: normalizedProp,
          propertyName,
          targetName,
        });
      }
    }
  }

  return {
    spaceId,
    id: entityId,
    name,
    description,
    statements,
    backlinks,
  };
}
