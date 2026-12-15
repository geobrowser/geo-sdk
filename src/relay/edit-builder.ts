/**
 * Ergonomic builder for declarative `geo-graph-edit/v1` payloads accepted by Geo Relay.
 */

import { isValidHexId, normalizeHexId } from './identity.js';
import type {
  GeoEditEntitySpec,
  GeoEditQualifierSpec,
  GeoEditStatementSpec,
  GeoEditValueType,
  GeoGraphEditV1,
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
  if (trimmed.startsWith('sys.') || trimmed.startsWith('geo.')) return trimmed;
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
    value: string | number | boolean,
    valueType: GeoEditValueType,
    qualifiers?: readonly GeoEditQualifierSpec[]
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      value,
      valueType,
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  setReference(
    property: string,
    target: string,
    qualifiers?: readonly GeoEditQualifierSpec[]
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      target: normalizeTargetRef(target),
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  remove(property: string, target?: string): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      remove: true,
      ...(target ? { target: normalizeTargetRef(target) } : {}),
    });
    return this;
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

  build(): GeoGraphEditV1 {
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
      format: 'geo-graph-edit/v1',
      entities,
      ...(this.#expectedHead !== undefined ? { when: { expectedHead: this.#expectedHead } } : {}),
    };
  }
}

/** Creates a fluent builder for declarative `geo-graph-edit/v1` payloads. */
export function createEdit(): GeoEditBuilder {
  return new GeoEditBuilder();
}
