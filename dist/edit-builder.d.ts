/**
 * Ergonomic builder for declarative `geo-graph-edit/v1` payloads accepted by Geo Relay.
 */
import type { GeoEditQualifierSpec, GeoEditStatementSpec, GeoEditValueType, GeoGraphEditV1 } from './types';
interface MutableEntitySpec {
    types: string[];
    name?: string;
    description?: string;
    statements: GeoEditStatementSpec[];
}
export declare class GeoEntityBuilder {
    #private;
    constructor(spec: MutableEntitySpec);
    type(typeId: string): this;
    name(value: string): this;
    description(value: string): this;
    setValue(property: string, value: string | number | boolean, valueType: GeoEditValueType, qualifiers?: readonly GeoEditQualifierSpec[]): this;
    setReference(property: string, target: string, qualifiers?: readonly GeoEditQualifierSpec[]): this;
    remove(property: string, target?: string): this;
}
export declare class GeoEditBuilder {
    #private;
    /** Adds or updates an entity by canonical 32-hex EntityId or local `$handle`. */
    entity(idOrHandle: string, configure?: (builder: GeoEntityBuilder) => void): this;
    /** Optimistic concurrency guard: refuses the edit if the branch head differs from `seq`. */
    whenExpectedHead(seq: number): this;
    build(): GeoGraphEditV1;
}
/** Creates a fluent builder for declarative `geo-graph-edit/v1` payloads. */
export declare function createEdit(): GeoEditBuilder;
export {};
//# sourceMappingURL=edit-builder.d.ts.map