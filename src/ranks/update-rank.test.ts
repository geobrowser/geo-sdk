import type { CreateEntity, CreateRelation, DeleteEntity, DeleteRelation } from '@geoprotocol/grc-20';
import { describe, expect, it } from 'vitest';
import {
  RANK_VOTES_RELATION_TYPE,
  RANKED_FOR_RELATION_TYPE,
  RANKING_PROPERTY_RELATION_TYPE,
  VOTE_ORDINAL_VALUE_PROPERTY,
} from '../core/ids/system.js';
import { Id } from '../id.js';
import { toGrcId } from '../id-utils.js';
import { updateRank } from './update-rank.js';

describe('updateRank', () => {
  const rankId = Id('b1dc6e5c-63e1-43ba-b3d4-755b251a4ea1');
  const movie1Id = Id('f47ac10b-58cc-4372-a567-0e02b2c3d479');
  const movie2Id = Id('550e8400-e29b-41d4-a716-446655440000');
  const spaceId = Id('0e8d692f-1c2d-4f6b-9a0e-7b6d2c1f3a4b');
  const existingRel1 = Id('aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa');
  const existingRel2 = Id('bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb');
  const existingVote1 = Id('cccccccc-3333-4333-8333-cccccccccccc');
  const existingVote2 = Id('dddddddd-4444-4444-8444-dddddddddddd');

  it('deletes the existing vote relations and their entities then re-emits the new votes', () => {
    const result = updateRank({
      rankId,
      rankType: 'ORDINAL',
      votes: [
        { entityId: movie2Id, spaceId }, // reordered to 1st
        { entityId: movie1Id, spaceId },
      ],
      existingVotes: [
        { relationId: existingRel1, voteEntityId: existingVote1 },
        { relationId: existingRel2, voteEntityId: existingVote2 },
      ],
    });

    expect(result.id).toBe(rankId);
    expect(result.voteIds).toHaveLength(2);

    // (2 deleteRelation + 2 deleteEntity) + 2 vote relations + 2 vote entities
    expect(result.ops).toHaveLength(8);

    // Deletes come first: each relation is deleted with its reified vote entity
    const del1 = result.ops[0] as DeleteRelation;
    const delEntity1 = result.ops[1] as DeleteEntity;
    const del2 = result.ops[2] as DeleteRelation;
    const delEntity2 = result.ops[3] as DeleteEntity;
    expect(del1.type).toBe('deleteRelation');
    expect(del1.id).toEqual(toGrcId(existingRel1));
    expect(delEntity1.type).toBe('deleteEntity');
    expect(delEntity1.id).toEqual(toGrcId(existingVote1));
    expect(del2.type).toBe('deleteRelation');
    expect(del2.id).toEqual(toGrcId(existingRel2));
    expect(delEntity2.type).toBe('deleteEntity');
    expect(delEntity2.id).toEqual(toGrcId(existingVote2));

    // New vote relations follow
    const voteRel1 = result.ops[4] as CreateRelation;
    expect(voteRel1.type).toBe('createRelation');
    expect(voteRel1.from).toEqual(toGrcId(rankId));
    expect(voteRel1.to).toEqual(toGrcId(movie2Id));
    expect(voteRel1.relationType).toEqual(toGrcId(RANK_VOTES_RELATION_TYPE));
    expect(voteRel1.toSpace).toEqual(toGrcId(spaceId));
    expect(typeof voteRel1.position).toBe('string');

    // Vote entity carries the ordinal value
    const voteEntity1 = result.ops[5] as CreateEntity;
    expect(voteEntity1.type).toBe('createEntity');
    const ordinalValue = voteEntity1.values.find(v =>
      v.property.every((b, i) => b === toGrcId(VOTE_ORDINAL_VALUE_PROPERTY)[i]),
    );
    expect(ordinalValue?.value.type).toBe('text');
  });

  it('emits only new votes when there are no existing votes', () => {
    const result = updateRank({
      rankId,
      rankType: 'ORDINAL',
      votes: [{ entityId: movie1Id, spaceId }],
      existingVotes: [],
    });

    // 1 vote relation + 1 vote entity, no deletes
    expect(result.ops).toHaveLength(2);
    expect(result.ops.some(op => op.type === 'deleteRelation')).toBe(false);
    expect(result.ops.some(op => op.type === 'deleteEntity')).toBe(false);
  });

  it('emits only delete ops when the new vote list is empty', () => {
    const result = updateRank({
      rankId,
      rankType: 'ORDINAL',
      votes: [],
      existingVotes: [{ relationId: existingRel1, voteEntityId: existingVote1 }],
    });

    // deleteRelation + deleteEntity for the superseded vote
    expect(result.ops).toHaveLength(2);
    expect(result.ops[0]?.type).toBe('deleteRelation');
    expect(result.ops[1]?.type).toBe('deleteEntity');
    expect(result.voteIds).toHaveLength(0);
  });

  it('throws an error if the rankId is invalid', () => {
    expect(() =>
      updateRank({
        rankId: 'invalid',
        rankType: 'ORDINAL',
        votes: [{ entityId: movie1Id, spaceId }],
        existingVotes: [],
      }),
    ).toThrow('Invalid id: "invalid" for `rankId` in `updateRank`');
  });

  it('throws an error if an existing relationId is invalid', () => {
    expect(() =>
      updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [{ entityId: movie1Id, spaceId }],
        existingVotes: [{ relationId: 'invalid', voteEntityId: existingVote1 }],
      }),
    ).toThrow('Invalid id: "invalid" for `relationId` in `existingVotes` in `updateRank`');
  });

  it('throws an error if an existing voteEntityId is invalid', () => {
    expect(() =>
      updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [{ entityId: movie1Id, spaceId }],
        existingVotes: [{ relationId: existingRel1, voteEntityId: 'invalid' }],
      }),
    ).toThrow('Invalid id: "invalid" for `voteEntityId` in `existingVotes` in `updateRank`');
  });

  it('throws an error on duplicate (entityId, spaceId) in new votes', () => {
    expect(() =>
      updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [
          { entityId: movie1Id, spaceId },
          { entityId: movie1Id, spaceId },
        ],
        existingVotes: [],
      }),
    ).toThrow(`Duplicate (entityId, spaceId) in votes: "${movie1Id}:${spaceId}".`);
  });

  it('accepts ids that are not RFC 4122 UUIDs (arbitrary 16-byte hex)', () => {
    // Geo space IDs are arbitrary 16-byte values; this one has non-spec
    // version ('f') and variant ('f') nibbles.
    const nonRfcSpaceId = Id('73a82967cb12f604f9589ac4bc8024cb');
    expect(() =>
      updateRank({
        rankId,
        rankType: 'WEIGHTED',
        votes: [{ entityId: movie1Id, spaceId: nonRfcSpaceId, value: 1 }],
        existingVotes: [{ relationId: existingRel1, voteEntityId: existingVote1 }],
      }),
    ).not.toThrow();
  });

  describe('ranking target', () => {
    const topicId = Id('3c9a1f2e-7b4d-4e8a-9f10-2a3b4c5d6e7f');
    const otherTopicId = Id('4d0b2a3f-8c5e-4f9b-a021-3b4c5d6e7f80');
    const topicSpaceId = Id('7d6c5b4a-3928-4170-8a9b-0c1d2e3f4a5b');
    const rankingPropertyId = Id('5e4d3c2b-1a09-4f8e-8d7c-6b5a49382716');
    const linkRel1 = Id('eeeeeeee-5555-4555-8555-eeeeeeeeeeee');
    const linkEntity1 = Id('ffffffff-6666-4666-8666-ffffffffffff');
    const linkRel2 = Id('12121212-7777-4777-8777-121212121212');
    const linkEntity2 = Id('34343434-8888-4888-8888-343434343434');
    const target = { entityId: topicId, spaceId: topicSpaceId };
    const existingLinks = [
      { relationId: linkRel1, linkEntityId: linkEntity1 },
      { relationId: linkRel2, linkEntityId: linkEntity2 },
    ];

    it('deletes old links, then old votes, then emits the pair, then the votes', () => {
      const result = updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [{ entityId: movie1Id, spaceId }],
        existingVotes: [{ relationId: existingRel1, voteEntityId: existingVote1 }],
        target,
        rankingPropertyId,
        existingLinks,
      });

      // 2×(link delete + entity delete) + vote delete + entity delete + 2 links + vote relation + vote entity
      expect(result.ops).toHaveLength(10);
      expect(result.ops.slice(0, 6).map(op => [op.type, (op as DeleteRelation | DeleteEntity).id])).toEqual([
        ['deleteRelation', toGrcId(linkRel1)],
        ['deleteEntity', toGrcId(linkEntity1)],
        ['deleteRelation', toGrcId(linkRel2)],
        ['deleteEntity', toGrcId(linkEntity2)],
        ['deleteRelation', toGrcId(existingRel1)],
        ['deleteEntity', toGrcId(existingVote1)],
      ]);

      const rankedFor = result.ops[6] as CreateRelation;
      expect(rankedFor.from).toEqual(toGrcId(rankId));
      expect(rankedFor.to).toEqual(toGrcId(topicId));
      expect(rankedFor.toSpace).toEqual(toGrcId(topicSpaceId));
      expect(rankedFor.relationType).toEqual(toGrcId(RANKED_FOR_RELATION_TYPE));
      const property = result.ops[7] as CreateRelation;
      expect(property.from).toEqual(toGrcId(rankId));
      expect(property.to).toEqual(toGrcId(rankingPropertyId));
      expect(property.relationType).toEqual(toGrcId(RANKING_PROPERTY_RELATION_TYPE));

      expect((result.ops[8] as CreateRelation).relationType).toEqual(toGrcId(RANK_VOTES_RELATION_TYPE));
      expect(result.ops[9]?.type).toBe('createEntity');
    });

    it('emits the pair when the rank has no links yet', () => {
      const result = updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [{ entityId: movie1Id, spaceId }],
        existingVotes: [],
        target,
        rankingPropertyId,
        existingLinks: [],
      });

      expect(result.ops.map(op => op.type)).toEqual([
        'createRelation',
        'createRelation',
        'createRelation',
        'createEntity',
      ]);
      expect((result.ops[0] as CreateRelation).relationType).toEqual(toGrcId(RANKED_FOR_RELATION_TYPE));
    });

    it('emits the pair with an empty vote list, so clearing a ballot still carries its target', () => {
      const result = updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [],
        existingVotes: [{ relationId: existingRel1, voteEntityId: existingVote1 }],
        target,
        rankingPropertyId,
        existingLinks: [{ relationId: linkRel1, linkEntityId: linkEntity1 }],
      });

      expect(result.ops.map(op => op.type)).toEqual([
        'deleteRelation',
        'deleteEntity',
        'deleteRelation',
        'deleteEntity',
        'createRelation',
        'createRelation',
      ]);
      expect(result.voteIds).toHaveLength(0);
    });

    it('retargets the ballot: deletes the old pair and emits one for the new target', () => {
      const result = updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [],
        existingVotes: [],
        target: { entityId: otherTopicId, spaceId: topicSpaceId },
        rankingPropertyId,
        existingLinks,
      });

      expect(result.ops.filter(op => op.type === 'deleteRelation')).toHaveLength(2);
      const rankedFor = result.ops.filter(
        (op): op is CreateRelation =>
          op.type === 'createRelation' &&
          (op as CreateRelation).relationType.every((b, i) => b === toGrcId(RANKED_FOR_RELATION_TYPE)[i]),
      );
      expect(rankedFor).toHaveLength(1);
      expect(rankedFor[0]?.to).toEqual(toGrcId(otherTopicId));
    });

    it('emits no link ops when target is omitted (votes only, as before)', () => {
      const result = updateRank({
        rankId,
        rankType: 'ORDINAL',
        votes: [{ entityId: movie1Id, spaceId }],
        existingVotes: [{ relationId: existingRel1, voteEntityId: existingVote1 }],
        existingLinks: [],
      });

      expect(result.ops.map(op => op.type)).toEqual([
        'deleteRelation',
        'deleteEntity',
        'createRelation',
        'createEntity',
      ]);
      expect((result.ops[2] as CreateRelation).relationType).toEqual(toGrcId(RANK_VOTES_RELATION_TYPE));
    });

    it('throws when target is passed without existingLinks', () => {
      expect(() =>
        updateRank({ rankId, rankType: 'ORDINAL', votes: [], existingVotes: [], target, rankingPropertyId }),
      ).toThrow('`existingLinks` is required with `target` in `updateRank`');
    });

    it('throws when existingLinks are passed without target', () => {
      expect(() => updateRank({ rankId, rankType: 'ORDINAL', votes: [], existingVotes: [], existingLinks })).toThrow(
        '`existingLinks` can only be passed with `target` and `rankingPropertyId` in `updateRank`',
      );
    });

    it('throws when only half of the pair is passed', () => {
      expect(() =>
        updateRank({ rankId, rankType: 'ORDINAL', votes: [], existingVotes: [], target, existingLinks: [] }),
      ).toThrow('`target` and `rankingPropertyId` must be passed together in `updateRank`');
      expect(() =>
        updateRank({ rankId, rankType: 'ORDINAL', votes: [], existingVotes: [], rankingPropertyId }),
      ).toThrow('`target` and `rankingPropertyId` must be passed together in `updateRank`');
    });

    it('throws on an invalid existingLinks relationId', () => {
      expect(() =>
        updateRank({
          rankId,
          rankType: 'ORDINAL',
          votes: [],
          existingVotes: [],
          target,
          rankingPropertyId,
          existingLinks: [{ relationId: 'invalid', linkEntityId: linkEntity1 }],
        }),
      ).toThrow('Invalid id: "invalid" for `relationId` in `existingLinks` in `updateRank`');
    });

    it('throws on an invalid existingLinks linkEntityId', () => {
      expect(() =>
        updateRank({
          rankId,
          rankType: 'ORDINAL',
          votes: [],
          existingVotes: [],
          target,
          rankingPropertyId,
          existingLinks: [{ relationId: linkRel1, linkEntityId: 'invalid' }],
        }),
      ).toThrow('Invalid id: "invalid" for `linkEntityId` in `existingLinks` in `updateRank`');
    });
  });
});
