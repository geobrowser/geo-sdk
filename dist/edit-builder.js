/**
 * Ergonomic builder for declarative `geo-graph-edit/v1` payloads accepted by Geo Relay.
 */
import { isValidHexId, normalizeHexId } from './identity';
function normalizeEntityKey(key) {
    const trimmed = key.trim();
    if (trimmed.startsWith('$')) {
        if (trimmed.length < 2)
            throw new Error('Entity handle must be non-empty after "$"');
        return trimmed;
    }
    return normalizeHexId(trimmed, 'entityId');
}
function normalizePropertyRef(prop) {
    const trimmed = prop.trim();
    if (trimmed.startsWith('sys.') || trimmed.startsWith('geo.'))
        return trimmed;
    return normalizeHexId(trimmed, 'propertyId');
}
function normalizeTargetRef(target) {
    const trimmed = target.trim();
    if (trimmed.startsWith('$')) {
        if (trimmed.length < 2)
            throw new Error('Target handle must be non-empty after "$"');
        return trimmed;
    }
    return normalizeHexId(trimmed, 'target');
}
export class GeoEntityBuilder {
    #spec;
    constructor(spec) {
        this.#spec = spec;
    }
    type(typeId) {
        const normalized = isValidHexId(typeId) ? normalizeHexId(typeId, 'typeId') : typeId.trim();
        if (!this.#spec.types.includes(normalized))
            this.#spec.types.push(normalized);
        return this;
    }
    name(value) {
        this.#spec.name = value;
        return this;
    }
    description(value) {
        this.#spec.description = value;
        return this;
    }
    setValue(property, value, valueType, qualifiers) {
        this.#spec.statements.push({
            property: normalizePropertyRef(property),
            value,
            valueType,
            ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
        });
        return this;
    }
    setReference(property, target, qualifiers) {
        this.#spec.statements.push({
            property: normalizePropertyRef(property),
            target: normalizeTargetRef(target),
            ...(qualifiers?.length ? { qualifiers: [...qualifiers] } : {}),
        });
        return this;
    }
    remove(property, target) {
        this.#spec.statements.push({
            property: normalizePropertyRef(property),
            remove: true,
            ...(target ? { target: normalizeTargetRef(target) } : {}),
        });
        return this;
    }
}
export class GeoEditBuilder {
    #entities = new Map();
    #expectedHead;
    /** Adds or updates an entity by canonical 32-hex EntityId or local `$handle`. */
    entity(idOrHandle, configure) {
        const key = normalizeEntityKey(idOrHandle);
        let spec = this.#entities.get(key);
        if (!spec) {
            spec = { types: [], statements: [] };
            this.#entities.set(key, spec);
        }
        if (configure)
            configure(new GeoEntityBuilder(spec));
        return this;
    }
    /** Optimistic concurrency guard: refuses the edit if the branch head differs from `seq`. */
    whenExpectedHead(seq) {
        if (!Number.isInteger(seq) || seq < 0) {
            throw new Error(`Invalid expectedHead: ${seq}`);
        }
        this.#expectedHead = seq;
        return this;
    }
    build() {
        const entities = {};
        for (const [key, spec] of this.#entities.entries()) {
            const out = {};
            if (spec.types.length > 0)
                out.types = [...spec.types];
            if (spec.name !== undefined)
                out.name = spec.name;
            if (spec.description !== undefined)
                out.description = spec.description;
            if (spec.statements.length > 0)
                out.statements = [...spec.statements];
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
export function createEdit() {
    return new GeoEditBuilder();
}
//# sourceMappingURL=edit-builder.js.map