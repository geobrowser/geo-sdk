import { Brand } from 'effect';

/**
 * A globally unique knowledge graph identifier.
 *
 * Canonical form is a UUID v4 **without dashes** (32 hex chars).
 * For compatibility, UUIDs **with dashes** are also accepted anywhere an `Id` is validated.
 */
export type Id = string & Brand.Brand<'Id'>;

export const Id = Brand.refined<Id>(
  id => isValid(id),
  id => Brand.error(`Expected ${id} to be a valid Id`),
);

const UUID_DASHED_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const UUID_DASHLESS_REGEX = /^[0-9a-fA-F]{32}$/;
const ALL_ZERO_HEX = '00000000000000000000000000000000';
const WILDCARD_SUFFIX_HEX = 'ffffffffffffffffffffffff';

/**
 * Returns true when `id` is a syntactically valid 16-byte hex/UUID identifier that is
 * neither the all-zero sentinel `0^16` nor a wildcard sentinel (`bytes[4..16] == 0xFF^12`)
 * per GRC-20 Core §3.1.
 */
export function isValid(id: string): boolean {
  if (!UUID_DASHED_REGEX.test(id) && !UUID_DASHLESS_REGEX.test(id)) {
    return false;
  }
  const hex = id.replaceAll('-', '').toLowerCase();
  return hex !== ALL_ZERO_HEX && !hex.endsWith(WILDCARD_SUFFIX_HEX);
}
