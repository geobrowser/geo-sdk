import { deleteEntity as grcDeleteEntity, deleteRelation as grcDeleteRelation, type Op } from '@geoprotocol/grc-20';
import { Id } from '../id.js';
import { assertValid, toGrcId } from '../id-utils.js';
import { buildRankLinkOps, validateRankLink } from './rank-link.js';
import type { UpdateRankParams, UpdateRankResult } from './types.js';
import { buildVoteOps, validateVotes } from './vote-ops.js';

/**
 * Updates an existing rank's votes (a re-submission). This is the pure
 * op-builder: it deletes the rank's current `RANK_VOTES` relations and their
 * reified vote entities (passed in `existingVotes`) and re-emits the new ordered
 * votes. Deleting the reified vote entity prevents the prior submission from
 * leaving orphaned entities behind.
 *
 * Because the SDK does not read from the graph, callers must supply the current
 * vote relations to supersede. Prefer the `geo.ranks.update(...)` client helper,
 * which fetches them from the configured Geo API and delegates here.
 *
 * The new votes follow the same rules as {@link createRank}: each vote carries a
 * `spaceId` (set as `to_space_id`), uniqueness is keyed on `(entityId, spaceId)`,
 * and a fractional index is generated per vote and set as the relation
 * `position`.
 *
 * When `target` and `rankingPropertyId` are passed, the ballot's "Ranked for"
 * and "Ranking property" relations are replaced too: the relations in
 * `existingLinks` (and their reified entities) are deleted and the pair is
 * emitted again on every update, even when it is unchanged, so every edit of a
 * ranking-property ballot carries the full pair alongside its votes. A different
 * `target` retargets the ballot. `existingLinks` is required with `target`
 * (pass `[]` when the rank has none). Without `target`, the output is
 * votes-only and `existingLinks` must be omitted or empty.
 *
 * Op order: link deletes, vote deletes, new links, new votes. Deletes come
 * before creates, and never delete an id this update created.
 *
 * @example
 * ```ts
 * const { id, ops, voteIds } = updateRank({
 *   rankId,
 *   rankType: 'ORDINAL',
 *   votes: [
 *     { entityId: movie2Id, spaceId }, // promoted to 1st
 *     { entityId: movie1Id, spaceId },
 *   ],
 *   existingVotes: [
 *     { relationId: existingRelation1Id, voteEntityId: existingVote1Id },
 *     { relationId: existingRelation2Id, voteEntityId: existingVote2Id },
 *   ],
 * });
 * ```
 *
 * @param params – {@link UpdateRankParams}
 * @returns – {@link UpdateRankResult}
 * @throws Will throw an error if any provided ID is invalid
 * @throws Will throw an error if any `(entityId, spaceId)` pair is duplicated in votes
 * @throws Will throw an error if only one of `target` / `rankingPropertyId` is
 *   passed, `existingLinks` is missing with `target`, or `existingLinks` is
 *   non-empty without `target`
 */
export const updateRank = ({
  rankId,
  rankType,
  votes,
  existingVotes,
  target,
  rankingPropertyId,
  existingLinks,
}: UpdateRankParams): UpdateRankResult => {
  assertValid(rankId, '`rankId` in `updateRank`');
  for (const existing of existingVotes) {
    assertValid(existing.relationId, '`relationId` in `existingVotes` in `updateRank`');
    assertValid(existing.voteEntityId, '`voteEntityId` in `existingVotes` in `updateRank`');
  }
  validateRankLink({ target, rankingPropertyId }, 'updateRank');
  if (target && existingLinks === undefined) {
    // Without the current links the old pair would survive next to the new one.
    throw new Error('`existingLinks` is required with `target` in `updateRank` (pass `[]` if the rank has none)');
  }
  if (!target && existingLinks && existingLinks.length > 0) {
    // The links would be deleted with nothing written back.
    throw new Error('`existingLinks` can only be passed with `target` and `rankingPropertyId` in `updateRank`');
  }
  for (const existing of existingLinks ?? []) {
    assertValid(existing.relationId, '`relationId` in `existingLinks` in `updateRank`');
    assertValid(existing.linkEntityId, '`linkEntityId` in `existingLinks` in `updateRank`');
  }
  validateVotes(votes, rankType, 'updateRank');

  const ops: Op[] = [];

  // Delete the rank's current "Ranked for" / "Ranking property" relations and
  // their reified entities, so a rank never carries two targets.
  for (const existing of existingLinks ?? []) {
    ops.push(grcDeleteRelation(toGrcId(existing.relationId)));
    ops.push(grcDeleteEntity(toGrcId(existing.linkEntityId)));
  }

  // Delete the rank's current vote relations and their reified vote entities to
  // supersede the prior submission without leaving orphaned entities behind.
  for (const existing of existingVotes) {
    ops.push(grcDeleteRelation(toGrcId(existing.relationId)));
    ops.push(grcDeleteEntity(toGrcId(existing.voteEntityId)));
  }

  // Re-emit the pair, so this edit carries the ballot's target with its votes.
  if (target && rankingPropertyId) {
    ops.push(...buildRankLinkOps(rankId, target, rankingPropertyId));
  }

  // Re-emit the new ordered votes.
  const { ops: voteOps, voteIds } = buildVoteOps(rankId, rankType, votes);
  ops.push(...voteOps);

  return { id: Id(rankId), ops, voteIds };
};
