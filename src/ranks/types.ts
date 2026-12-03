import type { Id } from '../id.js';
import type { CreateResult } from '../types.js';

export type RankType = 'ORDINAL' | 'WEIGHTED';

/**
 * Vote with ordinal positioning.
 * Position is derived from the array order; fractional indexing is generated internally.
 */
export type VoteOrdinal = {
  entityId: Id | string;
  spaceId: Id | string;
};

/**
 * Vote with weighted numeric scoring.
 * Used for ranked lists where the magnitude of the score matters.
 */
export type VoteWeighted = {
  entityId: Id | string;
  spaceId: Id | string;
  value: number;
};

export type Vote = VoteOrdinal | VoteWeighted;

/**
 * What a ballot ranks: an entity as seen in a space (e.g. a Topic in the space
 * whose perspective the ballot ranks).
 */
export type RankTarget = {
  entityId: Id | string;
  spaceId: Id | string;
};

export type CreateRankParams = {
  id?: Id | string;
  name: string;
  description?: string;
  rankType: RankType;
  /** Links the rank to a Ranking Block ("Submitted to"). Can't be combined with `target`. */
  blockId?: Id | string;
  /**
   * The entity this ballot ranks for. Must be passed together with
   * `rankingPropertyId`; emits a "Ranked for" relation (Rank → target, with
   * `toSpace` set to `target.spaceId`). Can't be combined with `blockId`.
   */
  target?: RankTarget;
  /**
   * The ranking property this ballot is for (e.g. Top claims). Must be passed
   * together with `target`; emits a "Ranking property" relation.
   */
  rankingPropertyId?: Id | string;
  votes: Vote[];
};

export type CreateRankResult = CreateResult & {
  voteIds: Id[]; // IDs of created vote entities for reference
};

/**
 * An existing vote relation on a rank, used by {@link UpdateRankParams} to
 * supersede the previous submission. `relationId` is the `RANK_VOTES` relation
 * to delete; `voteEntityId` is its reified vote entity (the relation's `entity`),
 * deleted alongside it so the prior submission leaves no orphaned vote entity.
 */
export type ExistingVoteRelation = {
  /** The `RANK_VOTES` relation to delete. */
  relationId: Id | string;
  /** The reified vote entity carried by the relation, deleted to avoid orphans. */
  voteEntityId: Id | string;
};

/**
 * An existing "Ranked for" or "Ranking property" relation on a rank, used by
 * {@link UpdateRankParams} to replace the rank's target. `relationId` is the
 * relation to delete; `linkEntityId` is its reified entity (the relation's
 * `entity`), deleted alongside it so no orphaned entity is left behind.
 */
export type ExistingRankLink = {
  /** The "Ranked for" or "Ranking property" relation to delete. */
  relationId: Id | string;
  /** The reified entity carried by the relation, deleted to avoid orphans. */
  linkEntityId: Id | string;
};

export type UpdateRankParams = {
  /** The `Rank` entity to update. */
  rankId: Id | string;
  rankType: RankType;
  /** The new, ordered list of votes that replaces the rank's current votes. */
  votes: Vote[];
  /**
   * The rank's current `RANK_VOTES` relations (and their reified vote entities),
   * which will be deleted.
   */
  existingVotes: ExistingVoteRelation[];
  /**
   * The entity this ballot ranks for. Must be passed together with
   * `rankingPropertyId` and `existingLinks`; the "Ranked for" and "Ranking
   * property" relations are re-emitted on every update.
   */
  target?: RankTarget;
  /** The ranking property this ballot is for. Must be passed together with `target`. */
  rankingPropertyId?: Id | string;
  /**
   * The rank's current "Ranked for" and "Ranking property" relations (and their
   * reified entities), which will be deleted before the new pair is emitted.
   * Required when `target` is passed (`[]` if the rank has none); must be
   * omitted or empty otherwise.
   */
  existingLinks?: ExistingRankLink[];
};

export type UpdateRankResult = CreateResult & {
  voteIds: Id[]; // IDs of the newly created vote entities for reference
};
