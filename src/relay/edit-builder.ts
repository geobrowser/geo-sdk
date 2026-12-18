/**
 * Ergonomic builder for declarative `geo-edit/v1` payloads accepted by Geo Relay.
 */

import { GEO, isValidHexId, normalizeHexId } from './identity.js';
import type {
  GeoEditEntitySpec,
  GeoEditExtensionValue,
  GeoEditOptionsSpec,
  GeoEditQualifierSpec,
  GeoEditStatementClaimSpec,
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
  deleteEntity?: true;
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
    position?: string,
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      value,
      valueType,
      ...(position !== undefined ? { position } : {}),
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
    position?: string,
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      op: 'put',
      value,
      valueType,
      ...(position !== undefined ? { position } : {}),
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  /** Sets a registered extension envelope (e.g. `geo.ext.dense_vector.v1`). */
  setExtension(property: string, value: GeoEditExtensionValue, qualifiers?: readonly GeoEditQualifierSpec[]): this {
    return this.setValue(property, value, 'extension', qualifiers);
  }

  /** Appends a registered extension envelope (`op: 'put'`). */
  putExtension(property: string, value: GeoEditExtensionValue, qualifiers?: readonly GeoEditQualifierSpec[]): this {
    return this.putValue(property, value, 'extension', qualifiers);
  }

  setReference(
    property: string,
    target: string,
    qualifiers?: readonly GeoEditQualifierSpec[],
    position?: string,
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      target: normalizeTargetRef(target),
      ...(position !== undefined ? { position } : {}),
      ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
    });
    return this;
  }

  /** Appends a reference statement (`op: 'put'`) without replacing existing references on `property`. */
  putReference(
    property: string,
    target: string,
    qualifiers?: readonly GeoEditQualifierSpec[],
    position?: string,
  ): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      op: 'put',
      target: normalizeTargetRef(target),
      ...(position !== undefined ? { position } : {}),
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
      op: 'deactivate',
      statementId: normalizeHexId(statementId, 'statementId'),
    });
    return this;
  }

  /** Re-activates one previously deactivated statement by its 32-hex `statementId`. */
  activateStatement(property: string, statementId: string): this {
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      op: 'activate',
      statementId: normalizeHexId(statementId, 'statementId'),
    });
    return this;
  }

  /** Repositions one ordered statement to a new fractional `position` string. */
  repositionStatement(property: string, statementId: string, position: string): this {
    if (!position.trim()) throw new Error('repositionStatement requires a non-empty position');
    this.#spec.statements.push({
      property: normalizePropertyRef(property),
      op: 'reposition',
      statementId: normalizeHexId(statementId, 'statementId'),
      position,
    });
    return this;
  }

  /** Marks this entity for full deactivation in the target Space. */
  deleteEntity(): this {
    this.#spec.deleteEntity = true;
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
  readonly #statementClaims: GeoEditStatementClaimSpec[] = [];
  #options?: GeoEditOptionsSpec;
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

  /** Adds a statement-on-statement claim (`StatementRef` subject) for qualifiers or commentary. */
  statementClaim(
    statementId: string,
    property: string,
    valueOrTarget:
      | { readonly value: GeoEditValueInput; readonly valueType: GeoEditValueType }
      | { readonly target: string },
  ): this {
    const sid = normalizeHexId(statementId, 'statementId');
    const prop = normalizePropertyRef(property);
    if ('target' in valueOrTarget) {
      this.#statementClaims.push({
        statementId: sid,
        property: prop,
        target: normalizeTargetRef(valueOrTarget.target),
      });
    } else {
      this.#statementClaims.push({
        statementId: sid,
        property: prop,
        value: valueOrTarget.value,
        valueType: valueOrTarget.valueType,
      });
    }
    return this;
  }

  /** Sets edit commit/seal options (e.g. `{ seal: true, label: 'v1' }`). */
  options(opts: GeoEditOptionsSpec): this {
    this.#options = { ...this.#options, ...opts };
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
        deleteEntity?: true;
        statements?: readonly GeoEditStatementSpec[];
      } = {};
      if (spec.types.length > 0) out.types = [...spec.types];
      if (spec.name !== undefined) out.name = spec.name;
      if (spec.description !== undefined) out.description = spec.description;
      if (spec.deleteEntity) out.deleteEntity = true;
      if (spec.statements.length > 0) out.statements = [...spec.statements];
      entities[key] = out;
    }
    return {
      format: 'geo-edit/v1',
      entities,
      ...(this.#statementClaims.length > 0 ? { statementClaims: [...this.#statementClaims] } : {}),
      ...(this.#options ? { options: { ...this.#options } } : {}),
      ...(this.#expectedHead !== undefined ? { when: { expectedHead: this.#expectedHead } } : {}),
    };
  }
}

/** Creates a fluent builder for declarative `geo-edit/v1` payloads. */
export function createEdit(): GeoEditBuilder {
  return new GeoEditBuilder();
}
