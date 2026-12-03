import { createRelation as grcCreateRelation, type Op } from '@geoprotocol/grc-20';
import { RANKED_FOR_RELATION_TYPE, RANKING_PROPERTY_RELATION_TYPE } from '../core/ids/system.js';
import type { Id } from '../id.js';
import { assertValid, generate, toGrcId } from '../id-utils.js';
import type { RankTarget } from './types.js';

type RankLinkParams = {
  target?: RankTarget;
  rankingPropertyId?: Id | string;
  blockId?: Id | string;
};

/**
 * Validates a ballot's target. `target` and `rankingPropertyId` must be passed
 * together: the ranking aggregate is keyed on the pair, so half a pair is a
 * ballot nobody counts. A ballot is either a Ranking Block ballot or a
 * ranking-property ballot, so `target` can't be combined with `blockId`.
 *
 * @throws When only half of the pair is passed, `target` is combined with
 *   `blockId`, or any ID is invalid.
 */
export function validateRankLink({ target, rankingPropertyId, blockId }: RankLinkParams, context: string): void {
  if (target === undefined && rankingPropertyId === undefined) {
    return;
  }
  if (target === undefined || rankingPropertyId === undefined) {
    throw new Error(`\`target\` and \`rankingPropertyId\` must be passed together in \`${context}\``);
  }
  if (blockId) {
    throw new Error(`\`target\` can't be combined with \`blockId\` in \`${context}\``);
  }
  assertValid(target.entityId, `\`target.entityId\` in \`${context}\``);
  assertValid(target.spaceId, `\`target.spaceId\` in \`${context}\``);
  assertValid(rankingPropertyId, `\`rankingPropertyId\` in \`${context}\``);
}

/**
 * Builds the two relations that say what a ballot ranks: "Ranked for"
 * (Rank → target, `toSpace` = `target.spaceId`) and "Ranking property"
 * (Rank → the ranking property). Both are emitted in the same edit as the
 * ballot's votes so the indexer always sees the full pair.
 */
export function buildRankLinkOps(rankId: Id | string, target: RankTarget, rankingPropertyId: Id | string): Op[] {
  return [
    grcCreateRelation({
      id: toGrcId(generate()),
      entity: toGrcId(generate()),
      from: toGrcId(rankId),
      to: toGrcId(target.entityId),
      toSpace: toGrcId(target.spaceId),
      relationType: toGrcId(RANKED_FOR_RELATION_TYPE),
    }),
    grcCreateRelation({
      id: toGrcId(generate()),
      entity: toGrcId(generate()),
      from: toGrcId(rankId),
      to: toGrcId(rankingPropertyId),
      relationType: toGrcId(RANKING_PROPERTY_RELATION_TYPE),
    }),
  ];
}
