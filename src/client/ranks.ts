import {
  RANK_BLOCK_RELATION_TYPE,
  RANK_VOTES_RELATION_TYPE,
  RANKED_FOR_RELATION_TYPE,
  RANKING_PROPERTY_RELATION_TYPE,
} from '../core/ids/system.js';
import type { Id } from '../id.js';
import { assertValid } from '../id-utils.js';
import { validateRankLink } from '../ranks/rank-link.js';
import type {
  ExistingRankLink,
  ExistingVoteRelation,
  RankTarget,
  RankType,
  UpdateRankResult,
  Vote,
} from '../ranks/types.js';
import { updateRank } from '../ranks/update-rank.js';
import { graphqlData } from './api.js';
import type { GeoClientContext } from './context.js';
import { type ConnectionPage, collectPages, PAGE_INFO_FIELDS, pageArgs } from './paginate.js';

class UpdateRankError extends Error {
  readonly _tag = 'UpdateRankError';
}

type RankRelationNode = {
  id: string;
  entityId: string;
  typeId: string;
  toEntityId: string;
  toSpaceId: string | null;
};

type RankRelationsResponse = {
  entity?: { id: string } | null;
  relationsConnection: ConnectionPage<RankRelationNode> | null;
};

/** The relation types on a rank that `update` reads: votes, the block link, and the target pair. */
const RANK_RELATION_TYPES = [
  RANK_VOTES_RELATION_TYPE,
  RANK_BLOCK_RELATION_TYPE,
  RANKED_FOR_RELATION_TYPE,
  RANKING_PROPERTY_RELATION_TYPE,
];

function rankRelationsQuery(rankId: string, after: string | null): string {
  // The first page also checks the rank exists; later pages only need the relations.
  const rankCheck = after === null ? `entity(id: "${rankId}") { id }` : '';
  const typeIds = RANK_RELATION_TYPES.map(typeId => JSON.stringify(typeId)).join(', ');
  return `query rankRelations {
    ${rankCheck}
    relationsConnection(
      ${pageArgs(after)}
      filter: { fromEntityId: { is: "${rankId}" }, typeId: { in: [${typeIds}] } }
    ) {
      nodes {
        id
        entityId
        typeId
        toEntityId
        toSpaceId
      }
      ${PAGE_INFO_FIELDS}
    }
  }`;
}

function normalizeId(id: string): string {
  return id.replaceAll('-', '').toLowerCase();
}

type RankRelations = {
  votes: ExistingVoteRelation[];
  blockLinks: RankRelationNode[];
  rankedFor: RankRelationNode[];
  rankingProperty: RankRelationNode[];
};

/**
 * Reads every vote, Ranking Block link, "Ranked for" and "Ranking property"
 * relation on the rank in one paged query (following cursors until the last
 * page, so large ballots are fully superseded), and splits them by type.
 */
async function fetchRankRelations(context: GeoClientContext, rankId: string): Promise<RankRelations> {
  const fetchPage = async (after: string | null): Promise<RankRelationsResponse> => {
    try {
      return await graphqlData<RankRelationsResponse>(context, rankRelationsQuery(rankId, after));
    } catch (error) {
      throw new UpdateRankError(`Could not fetch existing votes for rank ${rankId}: ${error}`);
    }
  };
  const relationsOf = (response: RankRelationsResponse): ConnectionPage<RankRelationNode> => {
    if (!response.relationsConnection) {
      throw new UpdateRankError(`Could not fetch existing votes for rank ${rankId}: missing relationsConnection`);
    }
    return response.relationsConnection;
  };

  const first = await fetchPage(null);
  if (!first.entity) {
    throw new UpdateRankError(`Rank ${rankId} not found`);
  }

  const nodes = await collectPages(
    relationsOf(first),
    async after => relationsOf(await fetchPage(after)),
    reason => new UpdateRankError(`Could not fetch existing votes for rank ${rankId}: ${reason}`),
  );

  const relations: RankRelations = { votes: [], blockLinks: [], rankedFor: [], rankingProperty: [] };
  for (const node of nodes) {
    switch (normalizeId(node.typeId)) {
      case RANK_VOTES_RELATION_TYPE:
        relations.votes.push({ relationId: node.id, voteEntityId: node.entityId });
        break;
      case RANK_BLOCK_RELATION_TYPE:
        relations.blockLinks.push(node);
        break;
      case RANKED_FOR_RELATION_TYPE:
        relations.rankedFor.push(node);
        break;
      case RANKING_PROPERTY_RELATION_TYPE:
        relations.rankingProperty.push(node);
        break;
    }
  }
  return relations;
}

/**
 * The rank's current target and ranking property, read from its existing
 * links, so an update without `target` can carry the same pair again.
 * Returns `null` when the rank has no links.
 *
 * @throws When the links are half a pair, point at more than one target or
 *   property, or the "Ranked for" link has no space.
 */
function existingPair(
  rankId: string,
  { rankedFor, rankingProperty }: RankRelations,
): { target: RankTarget; rankingPropertyId: string } | null {
  if (rankedFor.length === 0 && rankingProperty.length === 0) {
    return null;
  }
  const targets = new Set(
    rankedFor.map(link => `${normalizeId(link.toEntityId)}:${normalizeId(link.toSpaceId ?? '')}`),
  );
  const properties = new Set(rankingProperty.map(link => normalizeId(link.toEntityId)));
  const [target] = rankedFor;
  const [property] = rankingProperty;
  if (targets.size !== 1 || properties.size !== 1 || !target?.toSpaceId || !property) {
    throw new UpdateRankError(
      `Rank ${rankId} has an incomplete or ambiguous Ranked for / Ranking property pair; pass \`target\` and \`rankingPropertyId\` to set it`,
    );
  }
  return {
    target: { entityId: target.toEntityId, spaceId: target.toSpaceId },
    rankingPropertyId: property.toEntityId,
  };
}

export type UpdateRankClientParams = {
  /** The `Rank` entity to update. */
  rankId: Id | string;
  /** Whether the rank stores ordinal positions or weighted scores. */
  rankType: RankType;
  /** The new, ordered list of votes that replaces the rank's current votes. */
  votes: Vote[];
  /**
   * The entity this ballot ranks for. Must be passed together with
   * `rankingPropertyId`. Replaces the rank's current "Ranked for" / "Ranking
   * property" pair (a different target retargets the ballot). Throws if the
   * rank is linked to a Ranking Block.
   */
  target?: RankTarget;
  /** The ranking property this ballot is for (e.g. Top claims). Must be passed together with `target`. */
  rankingPropertyId?: Id | string;
};

/**
 * Fetches all of the rank's current `RANK_VOTES` relations from the configured Geo API
 * (paging through them, so ranks with more than 100 votes are fully replaced),
 * then builds ops that delete them (and their reified vote entities) and re-emit
 * the new ordered votes.
 *
 * Ranking-property ballots: every update re-emits the rank's "Ranked for" and
 * "Ranking property" pair in the same edit as the votes. With `target` and
 * `rankingPropertyId`, all of the rank's current links are deleted and the given
 * pair is written (so a different target retargets the ballot). Without them, a
 * rank that already has a pair gets that same pair deleted and written again; a
 * rank with no pair, or linked to a Ranking Block, gets votes only, exactly as
 * before.
 *
 * @example
 * ```ts
 * const { ops } = await geo.ranks.update({
 *   rankId,
 *   rankType: 'ORDINAL',
 *   votes: [
 *     { entityId: movie2Id, spaceId }, // reordered submission
 *     { entityId: movie1Id, spaceId },
 *   ],
 * });
 *
 * // A ballot ranking a topic's claims for a ranking property
 * const { ops } = await geo.ranks.update({
 *   rankId,
 *   rankType: 'ORDINAL',
 *   target: { entityId: topicId, spaceId: topicSpaceId },
 *   rankingPropertyId: topClaimsPropertyId,
 *   votes: [{ entityId: claim1Id, spaceId: topicSpaceId }],
 * });
 * ```
 *
 * @param context Client context containing API origin and fetch configuration.
 * @param params Rank ID, type, and the new ordered votes.
 * @returns Rank entity ID, ops, and the created vote entity IDs.
 * @throws When IDs are invalid, fetch is unavailable, GraphQL fails, the response
 *   is malformed, or the rank is not found.
 */
export async function update(
  context: GeoClientContext,
  { rankId, rankType, votes, target, rankingPropertyId }: UpdateRankClientParams,
): Promise<UpdateRankResult> {
  assertValid(rankId, '`rankId` in `updateRank`');
  validateRankLink({ target, rankingPropertyId }, 'updateRank');

  const relations = await fetchRankRelations(context, rankId);
  const existingVotes = relations.votes;
  const links = [...relations.rankedFor, ...relations.rankingProperty];
  const existingLinks: ExistingRankLink[] = links.map(link => ({ relationId: link.id, linkEntityId: link.entityId }));

  if (target !== undefined || rankingPropertyId !== undefined) {
    if (relations.blockLinks.length > 0) {
      // One ballot feeds one aggregate: a Ranking Block ballot can't also rank a target.
      throw new UpdateRankError(
        `Rank ${rankId} is linked to a Ranking Block, so \`target\` can't be set in \`updateRank\``,
      );
    }
    return updateRank({ rankId, rankType, votes, existingVotes, target, rankingPropertyId, existingLinks });
  }

  if (relations.blockLinks.length > 0) {
    // A Ranking Block ballot never carries a pair, so it gets votes only, as
    // before. Reads aren't scoped by space, so any "Ranked for" / "Ranking
    // property" seen here was published elsewhere and is neither re-sent
    // (it would feed a second aggregate) nor allowed to block the update.
    return updateRank({ rankId, rankType, votes, existingVotes });
  }

  const pair = existingPair(rankId, relations);
  if (pair) {
    return updateRank({ rankId, rankType, votes, existingVotes, ...pair, existingLinks });
  }
  return updateRank({ rankId, rankType, votes, existingVotes });
}
