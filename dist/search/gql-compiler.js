/**
 * Pure, Injection-Safe ISO GQL Search Plan Compiler & Wire Row Decoder (`POST /v1/knowledge/query`).
 *
 * Architectural fixes over legacy `gql-search.ts`:
 *   1. Three-valued `NULL` safety: `(n.\`desc\` IS NULL OR NOT toLower(n.\`desc\`) CONTAINS $p)`
 *      so entities lacking a description statement are NEVER silently dropped.
 *   2. `WITH ONTOLOGY ALIGNMENT` emitted uniformly on `role_scan` and `authority_scan` as well as
 *      join plans, ensuring sub-types (`BoutiqueHotel` under `Hotel`) always match.
 *   3. Preserves per-row `spaceId` provenance instead of stamping `spaces[0]` on every row.
 *   4. Uses explicit `CircuitBreaker` state machine (never tripped by `AbortError`).
 */
import { GEO, isValidHexId, normalizeHexId, ONTOLOGY_SPACE_ID, SYS } from '../identity';
import { expandLocationAdminVariants, foldDiacritics, normalizeLocationSync, SURNAME_PARTICLES, titleCaseName, } from './lexicon';
import { CircuitBreaker, isAbortError } from './state-machines';
export { ONTOLOGY_SPACE_ID };
export const SHOULD_INDEX_PROP_ID = '7aec2d9bdf1e4c159e6b40aeea35da3b';
/** Canonical Secondary Cover Property ID (`55162417122542c8b042d47858958a02` / `GEO.Cover`). */
const SECONDARY_COVER_ID = GEO.Cover;
/** Inline `ValueKey24` payload cap in GeoDB (`<= 22` UTF-8 bytes enables exact `.pv` B-tree seek). */
const PV_EXACT_MAX_UTF8_BYTES = 22;
const utf8Encoder = new TextEncoder();
function escapeIdent(raw) {
    const cleaned = raw.trim().replaceAll('-', '').replaceAll('`', '').toLowerCase();
    return isValidHexId(cleaned) ? normalizeHexId(cleaned) : '';
}
function canUseExactPvSeek(value) {
    if (!value || utf8Encoder.encode(value).length > PV_EXACT_MAX_UTF8_BYTES)
        return false;
    return /^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(value);
}
function buildLocationPredicate(varName, nameProp, canonicalLoc, bind) {
    const variants = expandLocationAdminVariants(canonicalLoc);
    if (variants.length > 1 && variants.every(canUseExactPvSeek)) {
        return `(${variants.map(v => `${varName}.\`${nameProp}\` = ${bind(v)}`).join(' OR ')})`;
    }
    const param = bind(canonicalLoc);
    if (canUseExactPvSeek(canonicalLoc)) {
        return `${varName}.\`${nameProp}\` = ${param}`;
    }
    return `toLower(${varName}.\`${nameProp}\`) = toLower(${param})`;
}
function buildCreatorPredicate(varName, nameProp, rawCreator, bind) {
    const cleaned = rawCreator.trim().replace(/\s+/g, ' ');
    const tokens = cleaned.split(/\s+/).filter(Boolean);
    const isParticleSurnameOnly = tokens.length === 2 && SURNAME_PARTICLES.has(tokens[0].toLowerCase());
    if (tokens.length >= 2 && !isParticleSurnameOnly) {
        const titleCreator = titleCaseName(cleaned);
        if (canUseExactPvSeek(titleCreator)) {
            return `${varName}.\`${nameProp}\` = ${bind(titleCreator)}`;
        }
    }
    return `toLower(${varName}.\`${nameProp}\`) CONTAINS toLower(${bind(cleaned)})`;
}
/**
 * Compiles a structured `ParsedNlIntent` into 1..2 parameterized ISO GQL plans.
 */
export function compileSearchIntentToGql(opts) {
    const { intent, ontology, targetType } = opts;
    const P = ontology.propIds;
    const typeHex = escapeIdent(targetType.id);
    if (!typeHex)
        return [];
    const authProp = targetType.authorityPropId ?? P.wikipediaViews;
    const rawProps = [...opts.projectedProps];
    if (authProp && isValidHexId(authProp)) {
        const normAuth = normalizeHexId(authProp);
        if (!rawProps.some(p => isValidHexId(p) && normalizeHexId(p) === normAuth)) {
            rawProps.push(normAuth);
        }
    }
    // Keep `1 + props.length <= 13 <= MAX_KEY_COLS (16)` so `RETURN DISTINCT` always fits GeoDB's key cap.
    const props = [...new Set(rawProps.map(escapeIdent).filter(Boolean))].slice(0, 12);
    const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
    const orderClause = authProp && isValidHexId(authProp) ? ` ORDER BY n.\`${escapeIdent(authProp)}\` DESC` : '';
    const limit = Math.max(5, Math.min(40, opts.limit ?? 25));
    const nameProp = SYS.Name;
    const rawLoc = (opts.locationName || intent.locationPhrase || '').trim();
    const normLoc = rawLoc ? normalizeLocationSync(rawLoc) : null;
    const canonicalLoc = normLoc?.canonicalName ?? '';
    const isCountry = opts.locationIsCountry ?? normLoc?.isCountry ?? false;
    const locProp = P.locatedIn ? escapeIdent(P.locatedIn) : null;
    const countryProp = P.country ? escapeIdent(P.country) : null;
    const originProp = P.countryOfOrigin ? escapeIdent(P.countryOfOrigin) : null;
    const hasAnyLocProp = Boolean(locProp || countryProp || originProp);
    const creatorPhrase = (intent.creatorPhrase || '').trim();
    const creatorEdges = creatorPhrase
        ? [...new Set((opts.creatorProps ?? []).map(escapeIdent).filter(Boolean))].slice(0, 2)
        : [];
    const buildPlan = (spec) => {
        const params = {};
        let paramIdx = 0;
        const bind = (val) => {
            const key = `p${paramIdx++}`;
            params[key] = val;
            return `$${key}`;
        };
        const predicates = [];
        spec.addEdgePredicates(bind, predicates);
        if (intent.yearRange && P.year) {
            const yearProp = escapeIdent(P.year);
            if (yearProp) {
                predicates.push(`n.\`${yearProp}\` >= ${bind(intent.yearRange.min)}`);
                predicates.push(`n.\`${yearProp}\` <= ${bind(intent.yearRange.max)}`);
            }
        }
        // NULL-safe OpenStreetMap stub exclusion (three-valued logic: `n.desc IS NULL` MUST pass!).
        if (intent.wantsAuthoritySort && canonicalLoc) {
            const descProp = SYS.Description;
            const stubParam = bind('linked to openstreetmap');
            predicates.push(`(n.\`${descProp}\` IS NULL OR NOT toLower(n.\`${descProp}\`) CONTAINS ${stubParam})`);
        }
        const whereClause = predicates.length > 0 ? ` WHERE ${predicates.join(' AND ')}` : '';
        const distinctKw = spec.useDistinct ? 'DISTINCT ' : '';
        const query = `WITH ONTOLOGY ALIGNMENT ${spec.matchClause}${whereClause} RETURN ${distinctKw}${returnCols.join(', ')}${orderClause} LIMIT ${limit}`;
        return {
            kind: spec.kind,
            query,
            params,
            projectedProps: props,
            targetType,
            matchedEdge: spec.matchedEdge,
        };
    };
    if (creatorEdges.length > 0 && canonicalLoc && hasAnyLocProp) {
        const primaryLocEdge = intent.isOriginLocation && originProp
            ? originProp
            : isCountry && !locProp && countryProp
                ? countryProp
                : (locProp ?? countryProp ?? originProp);
        return creatorEdges.map(cp => buildPlan({
            kind: 'creator_join',
            matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${cp}\`]->(c), (n)-[:\`${primaryLocEdge}\`]->(p)`,
            useDistinct: true,
            matchedEdge: true,
            addEdgePredicates: (bind, preds) => {
                preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
                preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
            },
        }));
    }
    if (creatorEdges.length > 0) {
        if (opts.useMultiPropEdge && creatorEdges.length >= 2) {
            const edgeUnion = creatorEdges.map(cp => `\`${cp}\``).join('|');
            return [
                buildPlan({
                    kind: 'creator_join',
                    matchClause: `MATCH (n:\`${typeHex}\`)-[:${edgeUnion}]->(c)`,
                    useDistinct: true,
                    matchedEdge: true,
                    addEdgePredicates: (bind, preds) => {
                        preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
                    },
                }),
            ];
        }
        return creatorEdges.map(cp => buildPlan({
            kind: 'creator_join',
            matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${cp}\`]->(c)`,
            useDistinct: true,
            matchedEdge: true,
            addEdgePredicates: (bind, preds) => {
                preds.push(buildCreatorPredicate('c', nameProp, creatorPhrase, bind));
            },
        }));
    }
    if (opts.orLocations && opts.orLocations.length >= 2 && hasAnyLocProp) {
        const singleEdge = (locProp ?? countryProp ?? originProp);
        return opts.orLocations
            .slice(0, 2)
            .map(locRaw => normalizeLocationSync(locRaw).canonicalName)
            .filter(Boolean)
            .map(locCanonical => buildPlan({
            kind: 'location_join',
            matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${singleEdge}\`]->(p)`,
            useDistinct: true,
            matchedEdge: true,
            addEdgePredicates: (bind, preds) => {
                preds.push(buildLocationPredicate('p', nameProp, locCanonical, bind));
            },
        }));
    }
    if (canonicalLoc && hasAnyLocProp) {
        if (intent.isNearLocation && locProp) {
            return [
                buildPlan({
                    kind: 'near_proximity',
                    matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${locProp}\`]->(p)`,
                    useDistinct: true,
                    matchedEdge: true,
                    addEdgePredicates: (bind, preds) => {
                        preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
                    },
                }),
                buildPlan({
                    kind: 'near_proximity',
                    matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${locProp}\`]->(reg)<-[:\`${locProp}\`]-(p)`,
                    useDistinct: true,
                    matchedEdge: true,
                    addEdgePredicates: (bind, preds) => {
                        preds.push('reg <> p');
                        preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
                    },
                }),
            ];
        }
        if (intent.isOriginLocation || isCountry) {
            const leg1 = intent.isOriginLocation && originProp ? originProp : (locProp ?? originProp ?? countryProp);
            const edges = [leg1];
            if (countryProp && countryProp !== leg1)
                edges.push(countryProp);
            else if (originProp && originProp !== leg1)
                edges.push(originProp);
            else if (locProp && locProp !== leg1)
                edges.push(locProp);
            if (opts.useMultiPropEdge && edges.length >= 2) {
                const edgeUnion = edges.slice(0, 2).map(e => `\`${e}\``).join('|');
                return [
                    buildPlan({
                        kind: 'location_join',
                        matchClause: `MATCH (n:\`${typeHex}\`)-[:${edgeUnion}]->(p)`,
                        useDistinct: true,
                        matchedEdge: true,
                        addEdgePredicates: (bind, preds) => {
                            preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
                        },
                    }),
                ];
            }
            return edges.slice(0, 2).map(edge => buildPlan({
                kind: 'location_join',
                matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${edge}\`]->(p)`,
                useDistinct: true,
                matchedEdge: true,
                addEdgePredicates: (bind, preds) => {
                    preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
                },
            }));
        }
        const singleEdge = (locProp ?? countryProp ?? originProp);
        const legs = [
            buildPlan({
                kind: 'location_join',
                matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${singleEdge}\`]->(p)`,
                useDistinct: true,
                matchedEdge: true,
                addEdgePredicates: (bind, preds) => {
                    preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
                },
            }),
        ];
        const foldedLoc = foldDiacritics(canonicalLoc);
        if (foldedLoc && foldedLoc !== canonicalLoc) {
            legs.push(buildPlan({
                kind: 'location_join',
                matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${singleEdge}\`]->(p)`,
                useDistinct: true,
                matchedEdge: true,
                addEdgePredicates: (bind, preds) => {
                    preds.push(buildLocationPredicate('p', nameProp, foldedLoc, bind));
                },
            }));
        }
        else if (locProp && (opts.includeTwoHop ?? true)) {
            legs.push(buildPlan({
                kind: 'location_join',
                matchClause: `MATCH (n:\`${typeHex}\`)-[:\`${locProp}\`]->(sub)-[:\`${locProp}\`]->(p)`,
                useDistinct: true,
                matchedEdge: true,
                addEdgePredicates: (bind, preds) => {
                    preds.push(buildLocationPredicate('p', nameProp, canonicalLoc, bind));
                },
            }));
        }
        return legs;
    }
    const qualEdges = [...new Set((opts.qualifierProps ?? []).map(escapeIdent).filter(Boolean))].slice(0, 2);
    if (qualEdges.length > 0 && intent.qualifierTokens.length === 1) {
        const qualTerm = intent.qualifierTokens[0].trim();
        if (qualTerm.length >= 3) {
            const edgeSpec = opts.useMultiPropEdge && qualEdges.length >= 2
                ? qualEdges.map(qp => `\`${qp}\``).join('|')
                : `\`${qualEdges[0]}\``;
            return [
                buildPlan({
                    kind: 'typed_filter',
                    matchClause: `MATCH (n:\`${typeHex}\`)-[:${edgeSpec}]->(q)`,
                    useDistinct: true,
                    matchedEdge: true,
                    addEdgePredicates: (bind, preds) => {
                        preds.push(`toLower(q.\`${nameProp}\`) CONTAINS toLower(${bind(qualTerm)})`);
                    },
                }),
            ];
        }
    }
    const hasYearFilter = Boolean(intent.yearRange && P.year && escapeIdent(P.year));
    if (!hasYearFilter && !intent.wantsAuthoritySort)
        return [];
    return [
        buildPlan({
            kind: 'typed_filter',
            matchClause: `MATCH (n:\`${typeHex}\`)`,
            useDistinct: false,
            matchedEdge: hasYearFilter,
            addEdgePredicates: () => { },
        }),
    ];
}
export const compileSearchIntentToGqlPlans = compileSearchIntentToGql;
export function compileFactoidToGql(opts) {
    const P = opts.ontology.propIds;
    const nameProp = SYS.Name;
    const rawEdges = (() => {
        switch (opts.factoid.relation) {
            case 'director': return [P.director, P.creator];
            case 'author': return [P.author, P.authors, P.creator];
            case 'founder': return [P.creator, P.developer, P.author];
            case 'producer': return [P.creator, P.performer];
            case 'composer': return [P.performer, P.creator];
            case 'location': return [P.locatedIn, P.location, P.country, P.headquarters];
            default: return [P.creator, P.director, P.author];
        }
    })();
    const edges = [...new Set(rawEdges.filter((x) => Boolean(x)).map(escapeIdent).filter(Boolean))].slice(0, 2);
    if (edges.length === 0)
        return [];
    const props = [SYS.Name, SYS.Description, GEO.Image, SECONDARY_COVER_ID, P.wikipediaViews]
        .filter((x) => Boolean(x))
        .map(escapeIdent)
        .filter(Boolean);
    const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
    const anchorTitle = titleCaseName(opts.factoid.anchor);
    const limit = Math.max(4, Math.min(16, opts.limit ?? 10));
    const mk = (edgeExpr) => {
        const params = {};
        const bind = (val) => {
            const k = `p${Object.keys(params).length}`;
            params[k] = val;
            return `$${k}`;
        };
        const pred = buildLocationPredicate('e', nameProp, anchorTitle, bind);
        return {
            kind: 'factoid_hop',
            query: `WITH ONTOLOGY ALIGNMENT MATCH (e)-[:${edgeExpr}]->(n) WHERE ${pred} RETURN DISTINCT ${returnCols.join(', ')} LIMIT ${limit}`,
            params,
            projectedProps: props,
            targetType: opts.answerType,
            matchedEdge: true,
        };
    };
    if (opts.useMultiPropEdge && edges.length >= 2) {
        return [mk(edges.map(e => `\`${e}\``).join('|'))];
    }
    return edges.map(e => mk(`\`${e}\``));
}
export function compileLandmarkParentToGql(opts) {
    const locProp = opts.ontology.propIds.locatedIn ? escapeIdent(opts.ontology.propIds.locatedIn) : '';
    if (!locProp)
        return null;
    const nameProp = SYS.Name;
    const params = {};
    const bind = (val) => {
        const k = `p${Object.keys(params).length}`;
        params[k] = val;
        return `$${k}`;
    };
    const pred = buildLocationPredicate('lm', nameProp, titleCaseName(opts.landmarkName), bind);
    return {
        kind: 'landmark_parent',
        query: `WITH ONTOLOGY ALIGNMENT MATCH (lm)-[:\`${locProp}\`]->(n) WHERE ${pred} RETURN DISTINCT n AS entityId, n.\`${nameProp}\` AS p00 LIMIT 4`,
        params,
        projectedProps: [nameProp],
        targetType: opts.placeType,
        matchedEdge: true,
    };
}
export function compileRoleScanToGql(opts) {
    const P = opts.ontology.propIds;
    const typeHex = escapeIdent(opts.roleType.id);
    if (!typeHex || opts.stems.length === 0)
        return null;
    const props = [SYS.Name, SYS.Description, GEO.Image, SECONDARY_COVER_ID, P.wikipediaViews]
        .filter((x) => Boolean(x))
        .map(escapeIdent)
        .filter(Boolean);
    const params = {};
    const descProp = SYS.Description;
    const predicates = opts.stems.slice(0, 3).map((stem, idx) => {
        const key = `s${idx}`;
        params[key] = stem.toLowerCase();
        return `toLower(n.\`${descProp}\`) CONTAINS $${key}`;
    });
    const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
    const orderClause = P.wikipediaViews ? ` ORDER BY n.\`${escapeIdent(P.wikipediaViews)}\` DESC` : '';
    const limit = Math.max(5, Math.min(40, opts.limit ?? 24));
    return {
        kind: 'role_scan',
        query: `WITH ONTOLOGY ALIGNMENT MATCH (n:\`${typeHex}\`) WHERE ${predicates.join(' AND ')} RETURN ${returnCols.join(', ')}${orderClause} LIMIT ${limit}`,
        params,
        projectedProps: props,
        targetType: opts.roleType,
        matchedEdge: true,
    };
}
export function compileAuthorityScanToGql(opts) {
    const { targetType, ontology } = opts;
    const typeHex = escapeIdent(targetType.id);
    const authProp = targetType.authorityPropId ?? ontology.propIds.wikipediaViews;
    const authHex = authProp ? escapeIdent(authProp) : '';
    if (!typeHex || !authHex)
        return null;
    const rawProps = [...opts.projectedProps];
    if (!rawProps.some(p => escapeIdent(p) === authHex)) {
        rawProps.push(authHex);
    }
    const props = [...new Set(rawProps.map(escapeIdent).filter(Boolean))].slice(0, 12);
    const returnCols = ['n AS entityId', ...props.map((p, i) => `n.\`${p}\` AS p${String(i).padStart(2, '0')}`)];
    const limit = Math.max(8, Math.min(36, opts.limit ?? 28));
    return {
        kind: 'authority_scan',
        query: `WITH ONTOLOGY ALIGNMENT MATCH (n:\`${typeHex}\`) RETURN ${returnCols.join(', ')} ORDER BY n.\`${authHex}\` DESC LIMIT ${limit}`,
        params: {},
        projectedProps: props,
        targetType,
        matchedEdge: false,
    };
}
function gqlValueToRawCell(val) {
    if (val === null || val === undefined)
        return { type: 'none' };
    if (Array.isArray(val)) {
        return {
            type: 'list',
            items: val
                .filter(v => v !== null && v !== undefined)
                .map(v => {
                if (typeof v === 'object' && v !== null && 'id' in v) {
                    const raw = String(v.id);
                    const id = isValidHexId(raw) ? normalizeHexId(raw) : raw.trim().toLowerCase();
                    return {
                        type: 'entity',
                        id,
                        name: typeof v.name === 'string' ? v.name : undefined,
                        imageUrl: typeof v.imageUrl === 'string'
                            ? v.imageUrl
                            : undefined,
                    };
                }
                return typeof v === 'number'
                    ? { type: 'scalar', value: v }
                    : { type: 'scalar', value: String(v) };
            }),
        };
    }
    if (typeof val === 'object' && 'id' in val) {
        const obj = val;
        const raw = String(obj.id);
        const id = isValidHexId(raw) ? normalizeHexId(raw) : raw.trim().toLowerCase();
        return {
            type: 'entity',
            id,
            name: typeof obj.name === 'string' ? obj.name : undefined,
            imageUrl: typeof obj.imageUrl === 'string' ? obj.imageUrl : undefined,
        };
    }
    if (typeof val === 'number' || typeof val === 'boolean')
        return { type: 'scalar', value: val };
    return { type: 'scalar', value: String(val) };
}
/**
 * Decodes Relay `POST /v1/knowledge/query` rows while preserving per-row `spaceId` provenance
 * whenever Relay supplies it on the entity cell or row envelope (falling back to `defaultSpaceId`).
 */
export function decodeRelayGqlRows(rawRows, projectedProps, defaultSpaceId) {
    const out = [];
    for (const rawRow of rawRows) {
        let entityId = '';
        let rowSpace = defaultSpaceId;
        const cells = {};
        if (Array.isArray(rawRow)) {
            const rawId = rawRow[0];
            if (typeof rawId === 'object' && rawId !== null) {
                const obj = rawId;
                const idStr = String(obj.id ?? '');
                entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
                const sp = String(obj.spaceId ?? obj.space ?? '');
                if (isValidHexId(sp))
                    rowSpace = normalizeHexId(sp);
            }
            else {
                const idStr = String(rawId ?? '');
                entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
            }
            for (let i = 0; i < projectedProps.length; i++) {
                const val = rawRow[i + 1];
                const prop = projectedProps[i];
                if (prop && val !== undefined && val !== null) {
                    cells[prop] = gqlValueToRawCell(val);
                }
            }
        }
        else if (rawRow && typeof rawRow === 'object') {
            const obj = rawRow;
            const spRaw = String(obj.spaceId ?? obj.sourceSpace ?? '');
            if (isValidHexId(spRaw))
                rowSpace = normalizeHexId(spRaw);
            const rawId = obj.entityId ?? obj.n ?? obj.id;
            if (typeof rawId === 'object' && rawId !== null) {
                const entObj = rawId;
                const idStr = String(entObj.id ?? '');
                entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
                const entSp = String(entObj.spaceId ?? entObj.space ?? '');
                if (isValidHexId(entSp))
                    rowSpace = normalizeHexId(entSp);
            }
            else {
                const idStr = String(rawId ?? '');
                entityId = isValidHexId(idStr) ? normalizeHexId(idStr) : '';
            }
            for (let i = 0; i < projectedProps.length; i++) {
                const prop = projectedProps[i];
                const alias = `p${String(i).padStart(2, '0')}`;
                const val = obj[alias] ?? obj[prop];
                if (val !== undefined && val !== null) {
                    cells[prop] = gqlValueToRawCell(val);
                }
            }
        }
        if (!entityId)
            continue;
        out.push({ entityId, sourceSpace: rowSpace, cells });
    }
    return out;
}
const defaultGqlBreaker = new CircuitBreaker({ cooldownMs: 5 * 60_000, failureThreshold: 4 });
export function resetGqlCircuitBreaker() {
    defaultGqlBreaker.reset();
}
export function isGqlCircuitOpen() {
    return defaultGqlBreaker.isOpen();
}
function readServerEnv(key) {
    const proc = globalThis.process;
    return (proc?.env?.[key] ?? '').trim();
}
export function isRelayGqlEnabled(explicitToken, breaker = defaultGqlBreaker) {
    if (breaker.isOpen())
        return false;
    if (readServerEnv('GEO_LIVE_TEST') === '0' && explicitToken === undefined)
        return false;
    return Boolean((explicitToken ?? readServerEnv('GEO_RELAY_TOKEN')).trim());
}
/**
 * Executes a compiled ISO GQL search query against Relay (`POST /v1/knowledge/query`).
 */
export async function executeRelaySearchGql(opts) {
    if (opts.signal?.aborted)
        return null;
    const breaker = opts.breaker ?? defaultGqlBreaker;
    if (!breaker.canPass())
        return null;
    if (readServerEnv('GEO_LIVE_TEST') === '0' && opts.relayToken === undefined)
        return null;
    const relayToken = (opts.relayToken ?? readServerEnv('GEO_RELAY_TOKEN')).trim();
    if (!relayToken)
        return null;
    const spaces = [...new Set(opts.spaceIds.map(escapeIdent).filter(Boolean))].slice(0, 16);
    if (spaces.length === 0)
        return null;
    const relayOrigin = (opts.relayOrigin ?? (readServerEnv('GEO_RELAY_ORIGIN') || 'https://relay.geobrowser.io')).replace(/\/+$/, '');
    const f = opts.fetchImpl ?? fetch;
    const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 1_500);
    const requestSignal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
    try {
        const res = await f(`${relayOrigin}/v1/knowledge/query`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                accept: 'application/json',
                'user-agent': 'GeoSDK-Search/2.3',
                authorization: `Bearer ${relayToken}`,
            },
            body: JSON.stringify({
                spaceIds: spaces,
                query: opts.compiled.query,
                params: opts.compiled.params,
                limit: 30,
            }),
            signal: requestSignal,
        });
        if (res.status === 401 || res.status === 402 || res.status === 403) {
            breaker.tripAuthOrQuota();
            return null;
        }
        if (!res.ok) {
            breaker.recordFailure({ callerSignal: opts.signal });
            return null;
        }
        const data = (await res.json());
        if (data.ok === false || data.error || !Array.isArray(data.rows)) {
            return null;
        }
        breaker.recordSuccess();
        return decodeRelayGqlRows(data.rows, opts.compiled.projectedProps, spaces[0]);
    }
    catch (err) {
        if (!opts.signal?.aborted && !isAbortError(err)) {
            breaker.recordFailure({ callerSignal: opts.signal, error: err });
        }
        return null;
    }
}
export async function fetchOntologyNonIndexedTypeIds(opts) {
    const breaker = opts?.breaker ?? defaultGqlBreaker;
    if (!isRelayGqlEnabled(opts?.relayToken, breaker))
        return [];
    const relayToken = (opts?.relayToken ?? readServerEnv('GEO_RELAY_TOKEN')).trim();
    if (!relayToken)
        return [];
    const relayOrigin = (opts?.relayOrigin ?? (readServerEnv('GEO_RELAY_ORIGIN') || 'https://relay.geobrowser.io')).replace(/\/+$/, '');
    const f = opts?.fetchImpl ?? fetch;
    try {
        const res = await f(`${relayOrigin}/v1/knowledge/query`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                accept: 'application/json',
                'user-agent': 'GeoSDK-Search/2.3',
                authorization: `Bearer ${relayToken}`,
            },
            body: JSON.stringify({
                spaceIds: [ONTOLOGY_SPACE_ID],
                query: `MATCH (n) WHERE n.\`${SHOULD_INDEX_PROP_ID}\` = false RETURN n AS id LIMIT 200`,
            }),
            signal: AbortSignal.timeout(opts?.timeoutMs ?? 1_500),
        });
        if (res.status === 401 || res.status === 402 || res.status === 403) {
            breaker.tripAuthOrQuota();
            return [];
        }
        if (!res.ok)
            return [];
        const data = (await res.json());
        if (data.ok === false || !Array.isArray(data.rows))
            return [];
        const ids = [];
        for (const row of data.rows) {
            const raw = Array.isArray(row) ? row[0] : (row.id ?? row.n ?? row.entityId);
            const str = typeof raw === 'object' && raw !== null && 'id' in raw
                ? String(raw.id)
                : String(raw ?? '');
            if (isValidHexId(str))
                ids.push(normalizeHexId(str));
        }
        return [...new Set(ids)];
    }
    catch {
        return [];
    }
}
//# sourceMappingURL=gql-compiler.js.map