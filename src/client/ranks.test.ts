import type { CreateEntity, CreateRelation, DeleteEntity, DeleteRelation } from '@geoprotocol/grc-20';
import { describe, expect, it, vi } from 'vitest';
import { createGeoClient } from '../client.js';
import {
  RANK_BLOCK_RELATION_TYPE,
  RANK_VOTES_RELATION_TYPE,
  RANKED_FOR_RELATION_TYPE,
  RANKING_PROPERTY_RELATION_TYPE,
} from '../core/ids/system.js';
import { toGrcId } from '../id-utils.js';
import { defineGeoNetworkConfig } from '../networks.js';

const RANK_ID = 'b1dc6e5c63e143bab3d4755b251a4ea1';
const MOVIE_1 = 'f47ac10b58cc4372a5670e02b2c3d479';
const MOVIE_2 = '550e8400e29b41d4a716446655440000';
const SPACE_ID = 'd4bc2f205e2d415e971eb0b9fbf6b6fc';
const EXISTING_REL_1 = 'aaaaaaaa11114111811aaaaaaaaaaaaa';
const EXISTING_REL_2 = 'bbbbbbbb22224222822bbbbbbbbbbbbb';
const EXISTING_VOTE_1 = 'cccccccc33334333833ccccccccccccc';
const EXISTING_VOTE_2 = 'dddddddd44444444844ddddddddddddd';

function customNetwork() {
  return defineGeoNetworkConfig({
    id: 'LOCAL',
    name: 'Local Geo',
    apiOrigin: 'http://localhost:3000',
  });
}

function relationsOfType(ops: Array<{ type: string }>, typeId: string) {
  return ops.filter(
    (op): op is CreateRelation =>
      op.type === 'createRelation' &&
      (op as CreateRelation).relationType.every((byte, index) => byte === toGrcId(typeId)[index]),
  );
}

function voteRelations(ops: Array<{ type: string }>) {
  return relationsOfType(ops, RANK_VOTES_RELATION_TYPE);
}

type VoteNode = { id: string; entityId: string };
type RelationNode = VoteNode & { typeId: string; toEntityId: string; toSpaceId: string | null };

/**
 * A GraphQL response for one page of a rank's relations, as `geo.ranks.update` reads them.
 * Nodes without a `typeId` are votes.
 */
function votesPage(
  nodes: Array<VoteNode | RelationNode>,
  { rankExists, endCursor = null }: { rankExists?: boolean; endCursor?: string | null } = {},
) {
  const relations = nodes.map(node =>
    'typeId' in node ? node : { ...node, typeId: RANK_VOTES_RELATION_TYPE, toEntityId: MOVIE_1, toSpaceId: SPACE_ID },
  );
  return {
    data: {
      ...(rankExists === undefined ? {} : { entity: rankExists ? { id: RANK_ID } : null }),
      relationsConnection: { nodes: relations, pageInfo: { hasNextPage: endCursor !== null, endCursor } },
    },
  };
}

const TOPIC_1 = '3c9a1f2e7b4d4e8a9f102a3b4c5d6e7f';
const TOPIC_2 = '4d0b2a3f8c5e4f9ba0213b4c5d6e7f80';
const TOPIC_SPACE = '7d6c5b4a392841708a9b0c1d2e3f4a5b';
const RANKING_PROPERTY = '5e4d3c2b1a094f8e8d7c6b5a49382716';
const BLOCK_ID = '9f8e7d6c5b4a49388271605f4e3d2c1b';
const LINK_REL_1 = 'eeeeeeee55554555855eeeeeeeeeeeee';
const LINK_ENTITY_1 = 'ffffffff66664666866fffffffffffff';
const LINK_REL_2 = '12121212777747778777121212121212';
const LINK_ENTITY_2 = '34343434888848888888343434343434';

/** A rank's current "Ranked for" + "Ranking property" pair, pointing at `topic`. */
function pairNodes(topic = TOPIC_1): RelationNode[] {
  return [
    {
      id: LINK_REL_1,
      entityId: LINK_ENTITY_1,
      typeId: RANKED_FOR_RELATION_TYPE,
      toEntityId: topic,
      toSpaceId: TOPIC_SPACE,
    },
    {
      id: LINK_REL_2,
      entityId: LINK_ENTITY_2,
      typeId: RANKING_PROPERTY_RELATION_TYPE,
      toEntityId: RANKING_PROPERTY,
      toSpaceId: null,
    },
  ];
}

function respondWith(...pages: unknown[]) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const page of pages) {
    fetch.mockResolvedValueOnce(new Response(JSON.stringify(page)));
  }
  return fetch;
}

function deletedIds(ops: Array<{ type: string }>, type: 'deleteRelation' | 'deleteEntity') {
  return ops.filter(op => op.type === type).map(op => (op as DeleteRelation | DeleteEntity).id);
}

/** `count` distinct, valid relation/vote id pairs. */
function existingVotes(count: number, offset = 0): VoteNode[] {
  return Array.from({ length: count }, (_, i) => {
    const n = (offset + i).toString(16).padStart(8, '0');
    return { id: `${n}11114111811aaaaaaaaaaaaa`, entityId: `${n}22224222822bbbbbbbbbbbbb` };
  });
}

function requestBody(fetch: ReturnType<typeof vi.fn>, call: number): string {
  const init = fetch.mock.calls[call]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)).query as string;
}

describe('geo.ranks', () => {
  describe('update', () => {
    it('fetches existing vote relations then supersedes them with new votes', async () => {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        new Response(
          JSON.stringify(
            votesPage(
              [
                { id: EXISTING_REL_1, entityId: EXISTING_VOTE_1 },
                { id: EXISTING_REL_2, entityId: EXISTING_VOTE_2 },
              ],
              { rankExists: true },
            ),
          ),
        ),
      );
      const geo = createGeoClient({ network: customNetwork(), fetch });

      const result = await geo.ranks.update({
        rankId: RANK_ID,
        rankType: 'ORDINAL',
        votes: [{ entityId: MOVIE_2, spaceId: SPACE_ID }],
      });

      expect(fetch).toHaveBeenCalledWith('http://localhost:3000/graphql', expect.objectContaining({ method: 'POST' }));

      // Two relation deletes for the fetched relations
      const deletes = result.ops.filter((op): op is DeleteRelation => op.type === 'deleteRelation');
      expect(deletes).toHaveLength(2);
      expect(deletes[0]?.id).toEqual(toGrcId(EXISTING_REL_1));
      expect(deletes[1]?.id).toEqual(toGrcId(EXISTING_REL_2));

      // Each superseded vote also deletes its reified vote entity
      const entityDeletes = result.ops.filter((op): op is DeleteEntity => op.type === 'deleteEntity');
      expect(entityDeletes).toHaveLength(2);
      expect(entityDeletes[0]?.id).toEqual(toGrcId(EXISTING_VOTE_1));
      expect(entityDeletes[1]?.id).toEqual(toGrcId(EXISTING_VOTE_2));

      // One new vote relation + entity
      expect(voteRelations(result.ops)).toHaveLength(1);
      const voteEntity = result.ops.find((op): op is CreateEntity => op.type === 'createEntity');
      expect(voteEntity).toBeDefined();
      expect(result.voteIds).toHaveLength(1);
    });

    it('emits only new votes when the rank has no existing votes', async () => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response(JSON.stringify(votesPage([], { rankExists: true }))));
      const geo = createGeoClient({ network: customNetwork(), fetch });

      const result = await geo.ranks.update({
        rankId: RANK_ID,
        rankType: 'ORDINAL',
        votes: [{ entityId: MOVIE_1, spaceId: SPACE_ID }],
      });

      expect(result.ops.some(op => op.type === 'deleteRelation')).toBe(false);
      expect(voteRelations(result.ops)).toHaveLength(1);
    });

    it('pages through every existing vote, so ranks with more than 100 votes are fully replaced', async () => {
      const firstPage = existingVotes(1000);
      const secondPage = existingVotes(250, 1000);
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(votesPage(firstPage, { rankExists: true, endCursor: 'cursor-1' }))),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify(votesPage(secondPage))));
      const geo = createGeoClient({ network: customNetwork(), fetch });

      const result = await geo.ranks.update({
        rankId: RANK_ID,
        rankType: 'ORDINAL',
        votes: [{ entityId: MOVIE_1, spaceId: SPACE_ID }],
      });

      expect(fetch).toHaveBeenCalledTimes(2);
      expect(requestBody(fetch, 0)).toContain('first: 1000');
      expect(requestBody(fetch, 0)).not.toContain('after:');
      expect(requestBody(fetch, 1)).toContain('after: "cursor-1"');

      const deletes = result.ops.filter((op): op is DeleteRelation => op.type === 'deleteRelation');
      expect(deletes).toHaveLength(1250);
      expect(deletes[1249]?.id).toEqual(toGrcId(secondPage[249]?.id ?? ''));
      expect(result.ops.filter(op => op.type === 'deleteEntity')).toHaveLength(1250);
      expect(voteRelations(result.ops)).toHaveLength(1);
    });

    it('throws instead of looping when the pagination cursor does not advance', async () => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(votesPage(existingVotes(1), { rankExists: true, endCursor: 'stuck' }))),
        )
        .mockResolvedValue(new Response(JSON.stringify(votesPage(existingVotes(1, 1), { endCursor: 'stuck' }))));
      const geo = createGeoClient({ network: customNetwork(), fetch });

      await expect(
        geo.ranks.update({
          rankId: RANK_ID,
          rankType: 'ORDINAL',
          votes: [{ entityId: MOVIE_1, spaceId: SPACE_ID }],
        }),
      ).rejects.toThrow('pagination cursor did not advance');
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('throws when a page says there is more but gives no cursor', async () => {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              entity: { id: RANK_ID },
              relationsConnection: { nodes: existingVotes(1), pageInfo: { hasNextPage: true, endCursor: null } },
            },
          }),
        ),
      );
      const geo = createGeoClient({ network: customNetwork(), fetch });

      await expect(
        geo.ranks.update({
          rankId: RANK_ID,
          rankType: 'ORDINAL',
          votes: [{ entityId: MOVIE_1, spaceId: SPACE_ID }],
        }),
      ).rejects.toThrow('pagination cursor did not advance');
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('throws when the rank is not found', async () => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response(JSON.stringify(votesPage([], { rankExists: false }))));
      const geo = createGeoClient({ network: customNetwork(), fetch });

      await expect(
        geo.ranks.update({
          rankId: RANK_ID,
          rankType: 'ORDINAL',
          votes: [{ entityId: MOVIE_1, spaceId: SPACE_ID }],
        }),
      ).rejects.toThrow(`Rank ${RANK_ID} not found`);
    });

    it('throws when the rankId is invalid', async () => {
      const fetch = vi.fn<typeof globalThis.fetch>();
      const geo = createGeoClient({ network: customNetwork(), fetch });

      await expect(
        geo.ranks.update({
          rankId: 'invalid',
          rankType: 'ORDINAL',
          votes: [{ entityId: MOVIE_1, spaceId: SPACE_ID }],
        }),
      ).rejects.toThrow('Invalid id: "invalid" for `rankId` in `updateRank`');
    });

    describe('ranking target', () => {
      const vote = { entityId: MOVIE_1, spaceId: SPACE_ID };
      const target = { entityId: TOPIC_1, spaceId: TOPIC_SPACE };

      it('reads votes, block links and the pair in one query', async () => {
        const fetch = respondWith(votesPage([], { rankExists: true }));
        const geo = createGeoClient({ network: customNetwork(), fetch });

        await geo.ranks.update({ rankId: RANK_ID, rankType: 'ORDINAL', votes: [vote] });

        expect(fetch).toHaveBeenCalledTimes(1);
        const query = requestBody(fetch, 0);
        for (const typeId of [
          RANK_VOTES_RELATION_TYPE,
          RANK_BLOCK_RELATION_TYPE,
          RANKED_FOR_RELATION_TYPE,
          RANKING_PROPERTY_RELATION_TYPE,
        ]) {
          expect(query).toContain(typeId);
        }
        expect(query).toContain('toSpaceId');
      });

      it('without target, a block ballot gets the same ops as before: one fetch, votes only', async () => {
        const fetch = respondWith(
          votesPage(
            [
              { id: EXISTING_REL_1, entityId: EXISTING_VOTE_1 },
              {
                id: EXISTING_REL_2,
                entityId: EXISTING_VOTE_2,
                typeId: RANK_BLOCK_RELATION_TYPE,
                toEntityId: BLOCK_ID,
                toSpaceId: null,
              },
            ],
            { rankExists: true },
          ),
        );
        const geo = createGeoClient({ network: customNetwork(), fetch });

        const result = await geo.ranks.update({ rankId: RANK_ID, rankType: 'ORDINAL', votes: [vote] });

        expect(fetch).toHaveBeenCalledTimes(1);
        // The block link is neither deleted nor re-emitted.
        expect(result.ops.map(op => op.type)).toEqual([
          'deleteRelation',
          'deleteEntity',
          'createRelation',
          'createEntity',
        ]);
        expect(deletedIds(result.ops, 'deleteRelation')).toEqual([toGrcId(EXISTING_REL_1)]);
        expect(voteRelations(result.ops)).toHaveLength(1);
      });

      it.each([
        ['half a pair', pairNodes().slice(0, 1)],
        ['a full pair', pairNodes()],
      ])('without target, a block ballot with %s from elsewhere still gets votes only', async (_, links) => {
        const fetch = respondWith(
          votesPage(
            [
              { id: EXISTING_REL_1, entityId: EXISTING_VOTE_1 },
              {
                id: EXISTING_REL_2,
                entityId: EXISTING_VOTE_2,
                typeId: RANK_BLOCK_RELATION_TYPE,
                toEntityId: BLOCK_ID,
                toSpaceId: null,
              },
              ...links,
            ],
            { rankExists: true },
          ),
        );
        const geo = createGeoClient({ network: customNetwork(), fetch });

        const result = await geo.ranks.update({ rankId: RANK_ID, rankType: 'ORDINAL', votes: [vote] });

        expect(result.ops.map(op => op.type)).toEqual([
          'deleteRelation',
          'deleteEntity',
          'createRelation',
          'createEntity',
        ]);
        expect(deletedIds(result.ops, 'deleteRelation')).toEqual([toGrcId(EXISTING_REL_1)]);
        expect(relationsOfType(result.ops, RANKED_FOR_RELATION_TYPE)).toHaveLength(0);
        expect(relationsOfType(result.ops, RANKING_PROPERTY_RELATION_TYPE)).toHaveLength(0);
      });

      it('with target, deletes the votes and emits the pair before the new votes', async () => {
        const fetch = respondWith(votesPage([{ id: EXISTING_REL_1, entityId: EXISTING_VOTE_1 }], { rankExists: true }));
        const geo = createGeoClient({ network: customNetwork(), fetch });

        const result = await geo.ranks.update({
          rankId: RANK_ID,
          rankType: 'ORDINAL',
          votes: [vote],
          target,
          rankingPropertyId: RANKING_PROPERTY,
        });

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(result.ops.map(op => op.type)).toEqual([
          'deleteRelation',
          'deleteEntity',
          'createRelation',
          'createRelation',
          'createRelation',
          'createEntity',
        ]);
        const [rankedFor] = relationsOfType(result.ops, RANKED_FOR_RELATION_TYPE);
        expect(rankedFor?.from).toEqual(toGrcId(RANK_ID));
        expect(rankedFor?.to).toEqual(toGrcId(TOPIC_1));
        expect(rankedFor?.toSpace).toEqual(toGrcId(TOPIC_SPACE));
        expect(relationsOfType(result.ops, RANKING_PROPERTY_RELATION_TYPE)[0]?.to).toEqual(toGrcId(RANKING_PROPERTY));
      });

      it('with a new target, deletes the old pair and retargets the ballot', async () => {
        const fetch = respondWith(
          votesPage([{ id: EXISTING_REL_1, entityId: EXISTING_VOTE_1 }, ...pairNodes(TOPIC_1)], { rankExists: true }),
        );
        const geo = createGeoClient({ network: customNetwork(), fetch });

        const result = await geo.ranks.update({
          rankId: RANK_ID,
          rankType: 'ORDINAL',
          votes: [vote],
          target: { entityId: TOPIC_2, spaceId: TOPIC_SPACE },
          rankingPropertyId: RANKING_PROPERTY,
        });

        expect(deletedIds(result.ops, 'deleteRelation')).toEqual([
          toGrcId(LINK_REL_1),
          toGrcId(LINK_REL_2),
          toGrcId(EXISTING_REL_1),
        ]);
        expect(deletedIds(result.ops, 'deleteEntity')).toEqual([
          toGrcId(LINK_ENTITY_1),
          toGrcId(LINK_ENTITY_2),
          toGrcId(EXISTING_VOTE_1),
        ]);
        const rankedFor = relationsOfType(result.ops, RANKED_FOR_RELATION_TYPE);
        expect(rankedFor).toHaveLength(1);
        expect(rankedFor[0]?.to).toEqual(toGrcId(TOPIC_2));
        expect(relationsOfType(result.ops, RANKING_PROPERTY_RELATION_TYPE)).toHaveLength(1);
      });

      it('without target, re-sends the pair a ranked ballot already has', async () => {
        const fetch = respondWith(
          votesPage([{ id: EXISTING_REL_1, entityId: EXISTING_VOTE_1 }, ...pairNodes(TOPIC_1)], { rankExists: true }),
        );
        const geo = createGeoClient({ network: customNetwork(), fetch });

        const result = await geo.ranks.update({ rankId: RANK_ID, rankType: 'ORDINAL', votes: [vote] });

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(deletedIds(result.ops, 'deleteRelation')).toEqual([
          toGrcId(LINK_REL_1),
          toGrcId(LINK_REL_2),
          toGrcId(EXISTING_REL_1),
        ]);
        const [rankedFor] = relationsOfType(result.ops, RANKED_FOR_RELATION_TYPE);
        expect(rankedFor?.to).toEqual(toGrcId(TOPIC_1));
        expect(rankedFor?.toSpace).toEqual(toGrcId(TOPIC_SPACE));
        expect(relationsOfType(result.ops, RANKING_PROPERTY_RELATION_TYPE)[0]?.to).toEqual(toGrcId(RANKING_PROPERTY));
        expect(voteRelations(result.ops)).toHaveLength(1);
      });

      it('without target, throws when the rank has only half a pair', async () => {
        const [rankedForOnly] = pairNodes();
        const fetch = respondWith(votesPage(rankedForOnly ? [rankedForOnly] : [], { rankExists: true }));
        const geo = createGeoClient({ network: customNetwork(), fetch });

        await expect(geo.ranks.update({ rankId: RANK_ID, rankType: 'ORDINAL', votes: [vote] })).rejects.toThrow(
          'incomplete or ambiguous Ranked for / Ranking property pair',
        );
      });

      it('without target, throws when the rank has two different targets', async () => {
        const second: RelationNode = {
          id: '56565656999949998999565656565656',
          entityId: '78787878aaaa4aaa8aaa787878787878',
          typeId: RANKED_FOR_RELATION_TYPE,
          toEntityId: TOPIC_2,
          toSpaceId: TOPIC_SPACE,
        };
        const fetch = respondWith(votesPage([...pairNodes(TOPIC_1), second], { rankExists: true }));
        const geo = createGeoClient({ network: customNetwork(), fetch });

        await expect(geo.ranks.update({ rankId: RANK_ID, rankType: 'ORDINAL', votes: [vote] })).rejects.toThrow(
          'incomplete or ambiguous Ranked for / Ranking property pair',
        );
      });

      it('with target, throws when the rank is linked to a Ranking Block', async () => {
        const fetch = respondWith(
          votesPage(
            [
              {
                id: LINK_REL_1,
                entityId: LINK_ENTITY_1,
                typeId: RANK_BLOCK_RELATION_TYPE,
                toEntityId: BLOCK_ID,
                toSpaceId: null,
              },
            ],
            { rankExists: true },
          ),
        );
        const geo = createGeoClient({ network: customNetwork(), fetch });

        await expect(
          geo.ranks.update({
            rankId: RANK_ID,
            rankType: 'ORDINAL',
            votes: [vote],
            target,
            rankingPropertyId: RANKING_PROPERTY,
          }),
        ).rejects.toThrow(`Rank ${RANK_ID} is linked to a Ranking Block`);
      });

      it('throws on half a pair before fetching', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>();
        const geo = createGeoClient({ network: customNetwork(), fetch });

        await expect(geo.ranks.update({ rankId: RANK_ID, rankType: 'ORDINAL', votes: [vote], target })).rejects.toThrow(
          '`target` and `rankingPropertyId` must be passed together in `updateRank`',
        );
        expect(fetch).not.toHaveBeenCalled();
      });

      it('deletes links found on a later page', async () => {
        const fetch = respondWith(
          votesPage(existingVotes(1000), { rankExists: true, endCursor: 'cursor-1' }),
          votesPage(pairNodes(TOPIC_1)),
        );
        const geo = createGeoClient({ network: customNetwork(), fetch });

        const result = await geo.ranks.update({
          rankId: RANK_ID,
          rankType: 'ORDINAL',
          votes: [vote],
          target: { entityId: TOPIC_2, spaceId: TOPIC_SPACE },
          rankingPropertyId: RANKING_PROPERTY,
        });

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(requestBody(fetch, 1)).toContain('after: "cursor-1"');
        const relationDeletes = deletedIds(result.ops, 'deleteRelation');
        expect(relationDeletes).toHaveLength(1002);
        expect(relationDeletes.slice(0, 2)).toEqual([toGrcId(LINK_REL_1), toGrcId(LINK_REL_2)]);
        expect(relationsOfType(result.ops, RANKED_FOR_RELATION_TYPE)).toHaveLength(1);
      });
    });
  });
});
