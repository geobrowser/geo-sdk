/**
 * Ergonomic builder for declarative `geo-edit/v1` payloads accepted by Geo Relay.
 */

import { GEO, isValidHexId, normalizeHexId } from './identity.js';
import type {
  GeoEditEntitySpec,
  GeoEditQualifierSpec,
  GeoEditStatementSpec,
  GeoEditV1,
  GeoEditValueInput,
  GeoEditValueType,
} from './types.js';

function normalizeEntityKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.startsWith('$')) {
    if (trimmed.length < 2) throw new Error('Entity handle must be non-empty after "$"');
    return trimmed;
  }
  return normalizeHexId(trimmed, 'entityId');
}

function normalizePropertyRef(prop: string): string {
  const trimmed = prop.trim();
  if (trimmed.startsWith('sys.')) return trimmed;
  if (trimmed.startsWith('geo.')) {
    const key = trimmed.slice('geo.'.length);
    if (Object.hasOwn(GEO, key)) {
      return GEO[key as keyof typeof GEO];
    }
    throw new Error(
      `Unknown geo.* property alias "${trimmed}"; pass a 32-hex property ID or one of: ${Object.keys(GEO)
        .map(k => `geo.${k}`)
        .join(', ')}`,
    );
  }
  return normalizeHexId(trimmed, 'propertyId');
}

function normalizeTargetRef(target: string): string {
  const trimmed = target.trim();
  if (trimmed.startsWith('$')) {
    if (trimmed.length < 2) throw new Error('Target handle must be non-empty after "$"');
    return trimmed;
  }
  return normalizeHexId(trimmed, 'target');
}

interface MutableEntitySpec {
  types: string[];
  name?: string;
  description?: string;
  statements: GeoEditStatementSpec[];
}

export class GeoEntityBuilder {
  readonly #spec: MutableEntitySpec;

  constructor(spec: MutableEntitySpec) {
    this.#spec = spec;
  }

  type(typeId: string): this {
    const normalized = isValidHexId(typeId) ? normalizeHexId(typeId, 'typeId') : typeId.trim();
    if (!this.#spec.types.includes(normalized)) this.#spec.types.push(normalized);
    return this;
  }

  name(value: string): this {
    this.#spec.name = value;
    return this;
  }

  description(value: string): this {
    this.#spec.description = value;
    return this;
  }

  setValue(
    property: string,
    value: GeoEditValueInput,
    valueType: GeoEditValueType,
    qualifiers?: readonly GeoEditQualifierSpec[],
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      value,
      valueType,
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  /** Appends a multi-valued statement (`op: 'put'`) without replacing existing statements on `property`. */
  putValue(
    property: string,
    value: GeoEditValueInput,
    valueType: GeoEditValueType,
    qualifiers?: readonly GeoEditQualifierSpec[],
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      op: 'put',
      value,
      valueType,
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  setReference(property: string, target: string, qualifiers?: readonly GeoEditQualifierSpec[]): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      target: normalizeTargetRef(target),
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  /** Appends a reference statement (`op: 'put'`) without replacing existing references on `property`. */
  putReference(property: string, target: string, qualifiers?: readonly GeoEditQualifierSpec[]): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      op: 'put',
      target: normalizeTargetRef(target),
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  /** Clears all statements on `(entity, property)` (cell unset). */
  unset(property: string): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      remove: true,
    });
    return this;
  }

  /** Deactivates one specific statement by its 32-hex `statementId` without clearing other values on `property`. */
  deactivateStatement(property: string, statementId: string): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      remove: true,
      statementId: normalizeHexId(statementId, 'statementId'),
    });
    return this;
  }

  /** Alias for `unset(property)`. Use `deactivateStatement(property, statementId)` to remove a single statement. */
  remove(property: string, ...extra: never[]): this {
    if (extra.length > 0) {
      throw new Error(
        'remove(property) clears the entire property cell and does not accept a target; ' +
          'use deactivateStatement(property, statementId) to deactivate a single statement',
      );
    }
    return this.unset(property);
  }
}

export class GeoEditBuilder {
  readonly #entities = new Map<string, MutableEntitySpec>();
  #expectedHead?: number;

  /** Adds or updates an entity by canonical 32-hex EntityId or local `$handle`. */
  entity(idOrHandle: string, configure?: (builder: GeoEntityBuilder) => void): this {
    const key = normalizeEntityKey(idOrHandle);
    let spec = this.#entities.get(key);
    if (!spec) {
      spec = { types: [], statements: [] };
      this.#entities.set(key, spec);
    }
    if (configure) configure(new GeoEntityBuilder(spec));
    return this;
  }

  /** Optimistic concurrency guard: refuses the edit if the branch head differs from `seq`. */
  whenExpectedHead(seq: number): this {
    if (!Number.isInteger(seq) || seq < 0) {
      throw new Error(`Invalid expectedHead: ${seq}`);
    }
    this.#expectedHead = seq;
    return this;
  }

  build(): GeoEditV1 {
    const entities: Record<string, GeoEditEntitySpec> = {};
    for (const [key, spec] of this.#entities.entries()) {
      const out: {
        types?: readonly string[];
        name?: string;
        description?: string;
        statements?: readonly GeoEditStatementSpec[];
      } = {};
      if (spec.types.length > 0) out.types = [...spec.types];
      if (spec.name !== undefined) out.name = spec.name;
      if (spec.description !== undefined) out.description = spec.description;
      if (spec.statements.length > 0) out.statements = [...spec.statements];
      entities[key] = out;
    }
    return {
      format: 'geo-edit/v1',
      entities,
      ...(this.#expectedHead !== undefined ? { when: { expectedHead: this.#expectedHead } } : {}),
    };
  }
}

/** Creates a fluent builder for declarative `geo-edit/v1` payloads. */
export function createEdit(): GeoEditBuilder {
  return new GeoEditBuilder();
}
