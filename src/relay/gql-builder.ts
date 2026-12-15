/**
 * Injection-safe, parameterized ISO GQL query builder for Geo Space Apps and SDK consumers.
 *
 * Uses backticked canonical 32-hex Type & Property IDs (never raw user strings) and binds every
 * filter value through `$pN` GQL parameters (`id:<32-hex>` for entity references).
 */

import { geoRef, isValidHexId, normalizeHexId, SYS } from './identity.js';
import type { GeoGqlParamScalar } from './types.js';

export type GeoGqlFilterOp =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'in'
  | 'isNull'
  | 'isNotNull';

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

const VALID_OPS = new Set<GeoGqlFilterOp>([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'startsWith',
  'endsWith',
  'in',
  'isNull',
  'isNotNull',
]);

/** Parses a GeoGenesis / Tables `where` JSON string or structured rule list into `GeoGqlWhereRule[]`. */
export function parseWhereRules(
  raw?: string | readonly GeoGqlWhereRule[],
  propertyValueTypes?: Readonly<Record<string, string | null | undefined>>
): GeoGqlWhereRule[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(rule => {
      const propHex = isValidHexId(rule.property) ? normalizeHexId(rule.property, 'propertyId') : rule.property;
      const schemaRef = propertyValueTypes?.[propHex] === 'Reference';
      return rule.isReference !== undefined ? rule : schemaRef ? { ...rule, isReference: true } : rule;
    });
  }
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const out: GeoGqlWhereRule[] = [];

    // Support Space App / Tables map form: `{ "<32-hex prop>": { eq: val, gte: ..., lt: ... } }`
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      !Array.isArray((parsed as { rules?: unknown }).rules) &&
      typeof (parsed as Record<string, unknown>).property !== 'string' &&
      typeof (parsed as Record<string, unknown>).prop !== 'string'
    ) {
      for (const [rawProp, rawCond] of Object.entries(parsed as Record<string, unknown>)) {
        if (!isValidHexId(rawProp) || !rawCond || typeof rawCond !== 'object' || Array.isArray(rawCond)) continue;
        const propHex = normalizeHexId(rawProp, 'propertyId');
        const schemaType = propertyValueTypes?.[propHex];
        for (const [rawOp, opVal] of Object.entries(rawCond as Record<string, unknown>)) {
          const op = normalizeFilterOp(rawOp);
          if (!op) continue;
          const value = opVal as GeoGqlWhereRule['value'];
          const looksLikeEntityId = (v: unknown): boolean =>
            typeof v === 'string' && (v.startsWith('id:') || (!schemaType && isValidHexId(v)));
          const isReference =
            schemaType === 'Reference' ||
            looksLikeEntityId(value) ||
            (Array.isArray(value) && value.length > 0 && value.every(looksLikeEntityId));
          out.push({ property: propHex, op, value, isReference });
        }
      }
      return out;
    }

    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { rules?: unknown }).rules)
        ? (parsed as { rules: unknown[] }).rules
        : parsed && typeof parsed === 'object'
          ? [parsed]
          : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const prop =
        typeof rec.property === 'string'
          ? rec.property
          : typeof rec.prop === 'string'
            ? rec.prop
            : typeof rec.field === 'string'
              ? rec.field
              : '';
      const rawOp = typeof rec.op === 'string' ? rec.op : 'eq';
      const op = normalizeFilterOp(rawOp);
      if (!prop || !isValidHexId(prop) || !op) continue;
      const propHex = normalizeHexId(prop, 'propertyId');
      const value = rec.value as GeoGqlWhereRule['value'];
      const isReference =
        rec.isReference === true ||
        rec.kind === 'entity' ||
        propertyValueTypes?.[propHex] === 'Reference' ||
        (typeof value === 'string' && value.startsWith('id:'));
      out.push({ property: propHex, op, value, isReference });
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeFilterOp(raw: string): GeoGqlFilterOp | null {
  switch (raw.trim()) {
    case '=':
    case '==':
    case 'eq':
    case 'equals':
      return 'eq';
    case '!=':
    case '<>':
    case 'neq':
      return 'neq';
    case '>':
    case 'gt':
      return 'gt';
    case '>=':
    case 'gte':
      return 'gte';
    case '<':
    case 'lt':
      return 'lt';
    case '<=':
    case 'lte':
      return 'lte';
    case 'contains':
    case 'ilike':
      return 'contains';
    case 'startsWith':
    case 'starts_with':
      return 'startsWith';
    case 'endsWith':
    case 'ends_with':
      return 'endsWith';
    case 'in':
      return 'in';
    case 'isNull':
    case 'is_null':
    case 'empty':
      return 'isNull';
    case 'isNotNull':
    case 'is_not_null':
    case 'not_empty':
      return 'isNotNull';
    default:
      return VALID_OPS.has(raw as GeoGqlFilterOp) ? (raw as GeoGqlFilterOp) : null;
  }
}

/** Parses a GeoGenesis / Tables `order` parameter (`"<propHex>:desc"`, JSON, or structured object). */
export function parseOrderSpec(raw?: string | GeoGqlOrderSpec): GeoGqlOrderSpec | null {
  if (!raw) return null;
  if (typeof raw === 'object') {
    if (!isValidHexId(raw.property)) return null;
    return {
      property: normalizeHexId(raw.property, 'propertyId'),
      direction: raw.direction === 'desc' ? 'desc' : 'asc',
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const first = Array.isArray(parsed) ? parsed[0] : parsed;
      if (first && typeof first === 'object') {
        const rec = first as Record<string, unknown>;
        const prop =
          typeof rec.property === 'string'
            ? rec.property
            : typeof rec.prop === 'string'
              ? rec.prop
              : typeof rec.field === 'string'
                ? rec.field
                : '';
        const dir = String(rec.direction ?? rec.dir ?? 'asc').toLowerCase();
        if (prop && isValidHexId(prop)) {
          return {
            property: normalizeHexId(prop, 'propertyId'),
            direction: dir === 'desc' ? 'desc' : 'asc',
          };
        }
      }
    } catch {
      return null;
    }
    return null;
  }
  const [propPart, dirPart] = trimmed.split(':');
  if (!propPart || !isValidHexId(propPart)) return null;
  return {
    property: normalizeHexId(propPart, 'propertyId'),
    direction: dirPart?.toLowerCase() === 'desc' ? 'desc' : 'asc',
  };
}

/**
 * Compiles a Space App typed rows/collection request into a parameterized ISO GQL query suitable
 * for `client.queryGql({ spaces, query, params, limit, cursor })`.
 */
export function buildRowsGql(input: BuildRowsGqlInput): BuiltRowsGql {
  const typeHex = normalizeHexId(input.typeId, 'typeId');
  const seen = new Set<string>([SYS.Name]);
  const propertyColumns: { alias: string; propertyId: string; valueType?: string }[] = [];

  for (const rawProp of input.properties ?? []) {
    if (!isValidHexId(rawProp)) continue;
    const propHex = normalizeHexId(rawProp, 'propertyId');
    if (seen.has(propHex)) continue;
    seen.add(propHex);
    const alias = `p${String(propertyColumns.length).padStart(2, '0')}`;
    const vt = input.propertyValueTypes?.[propHex];
    propertyColumns.push({ alias, propertyId: propHex, ...(vt ? { valueType: vt } : {}) });
    if (propertyColumns.length >= 48) break;
  }

  const params: Record<string, GeoGqlParamScalar> = {};
  let paramIdx = 0;
  const nextParam = (val: GeoGqlParamScalar): string => {
    const name = `p${paramIdx++}`;
    params[name] = val;
    return `$${name}`;
  };

  const predicates: string[] = [];
  for (const rule of parseWhereRules(input.where, input.propertyValueTypes)) {
    const propHex = normalizeHexId(rule.property, 'propertyId');
    if (rule.op === 'isNull') {
      predicates.push(`n.\`${propHex}\` IS NULL`);
      continue;
    }
    if (rule.op === 'isNotNull') {
      predicates.push(`n.\`${propHex}\` IS NOT NULL`);
      continue;
    }
    if (rule.value === undefined) continue;

    if (rule.isReference && typeof rule.value === 'string') {
      const refVal = rule.value.startsWith('id:') ? rule.value : geoRef(rule.value);
      const p = nextParam(refVal);
      if (rule.op === 'neq') {
        predicates.push(`NOT EXISTS { MATCH (n)-[:\`${propHex}\`]->(t) WHERE t = ${p} }`);
      } else {
        predicates.push(`EXISTS { MATCH (n)-[:\`${propHex}\`]->(t) WHERE t = ${p} }`);
      }
      continue;
    }

    if (rule.op === 'in' && Array.isArray(rule.value)) {
      const list = rule.value.filter(
        (v): v is GeoGqlParamScalar =>
          typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
      );
      if (list.length === 0) continue;
      if (rule.isReference) {
        const refs = list.map(v => nextParam(String(v).startsWith('id:') ? String(v) : geoRef(String(v))));
        predicates.push(`EXISTS { MATCH (n)-[:\`${propHex}\`]->(t) WHERE t IN [${refs.join(', ')}] }`);
      } else {
        const refs = list.map(v => nextParam(v));
        predicates.push(`n.\`${propHex}\` IN [${refs.join(', ')}]`);
      }
      continue;
    }

    const scalarVal = rule.value;
    if (Array.isArray(scalarVal)) continue;
    const p = nextParam(scalarVal as GeoGqlParamScalar);
    switch (rule.op) {
      case 'eq':
        predicates.push(`n.\`${propHex}\` = ${p}`);
        break;
      case 'neq':
        predicates.push(`n.\`${propHex}\` <> ${p}`);
        break;
      case 'gt':
        predicates.push(`n.\`${propHex}\` > ${p}`);
        break;
      case 'gte':
        predicates.push(`n.\`${propHex}\` >= ${p}`);
        break;
      case 'lt':
        predicates.push(`n.\`${propHex}\` < ${p}`);
        break;
      case 'lte':
        predicates.push(`n.\`${propHex}\` <= ${p}`);
        break;
      case 'contains':
        predicates.push(`toLower(n.\`${propHex}\`) CONTAINS toLower(${p})`);
        break;
      case 'startsWith':
        predicates.push(`toLower(n.\`${propHex}\`) STARTS WITH toLower(${p})`);
        break;
      case 'endsWith':
        predicates.push(`toLower(n.\`${propHex}\`) ENDS WITH toLower(${p})`);
        break;
    }
  }

  const returnItems = [
    'n AS entityId',
    `n.\`${SYS.Name}\` AS name`,
    ...propertyColumns.map(col => `n.\`${col.propertyId}\` AS ${col.alias}`),
  ];

  const orderSpec = parseOrderSpec(input.order);
  const limit = Math.max(1, Math.min(250, Math.floor(input.limit ?? 50)));

  const clauses = [`MATCH (n:\`${typeHex}\`)`];
  if (predicates.length > 0) clauses.push(`WHERE ${predicates.join(' AND ')}`);
  clauses.push(`RETURN ${returnItems.join(', ')}`);
  if (orderSpec) {
    const dir = orderSpec.direction === 'desc' ? 'DESC' : 'ASC';
    clauses.push(`ORDER BY n.\`${orderSpec.property}\` ${dir}`);
  }
  clauses.push(`LIMIT ${limit}`);

  return {
    query: clauses.join(' '),
    params,
    propertyColumns,
  };
}

/**
 * Compiles a single-RTT parameterized ISO GQL lookup for one entity across 1..32 spaces.
 */
export function buildEntityGql(input: {
  readonly entityId: string;
  readonly properties?: readonly string[];
}): {
  readonly query: string;
  readonly params: Record<string, GeoGqlParamScalar>;
  readonly propertyColumns: ReadonlyArray<{ readonly alias: string; readonly propertyId: string }>;
} {
  const entityHex = normalizeHexId(input.entityId, 'entityId');
  const seen = new Set<string>([SYS.Name, SYS.Description]);
  const propertyColumns: { alias: string; propertyId: string }[] = [];

  for (const rawProp of input.properties ?? []) {
    if (!isValidHexId(rawProp)) continue;
    const propHex = normalizeHexId(rawProp, 'propertyId');
    if (seen.has(propHex)) continue;
    seen.add(propHex);
    const alias = `p${String(propertyColumns.length).padStart(2, '0')}`;
    propertyColumns.push({ alias, propertyId: propHex });
    if (propertyColumns.length >= 48) break;
  }

  const returnItems = [
    'n AS entityId',
    `n.\`${SYS.Name}\` AS name`,
    `n.\`${SYS.Description}\` AS description`,
    ...propertyColumns.map(col => `n.\`${col.propertyId}\` AS ${col.alias}`),
  ];

  return {
    query: `MATCH (n) WHERE n = $target RETURN ${returnItems.join(', ')} LIMIT 1`,
    params: { target: geoRef(entityHex) },
    propertyColumns,
  };
}
