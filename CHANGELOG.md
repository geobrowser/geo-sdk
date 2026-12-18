# @geoprotocol/geo-sdk

## 1.0.0-rc.1

### Major Changes

- Unified `@geoprotocol/geo-sdk` onto the frozen **Geo API v1** (`/v1/*`) across both `createGeoClient` and `@geoprotocol/geo-sdk/search` (zero legacy `/v1/knowledge/*` or `/v1/files/upload` paths).
- Added full v1 primitives: 4-kind `GeoReadScope` (`spaces | topic | branch | all`), `perspectives`, `topics`, `proposals` (including unified `reviews` and `PATCH`), `branches.query`, `spaces.{entities,iterateEntities,entity,blob}`, canonical `Geo-*` response headers (`Geo-Reading`, `Geo-Credits-Remaining`, `Geo-Query-Cost`), and `GeoQueryRefusalError` parsing for HTTP `422` `query_refused` envelopes.
- Added zero-dependency `./types` and isolated `./onchain` entrypoints alongside the 11-type `geo-edit/v1` declarative edit builder (`./edit`), `./identity`, `./gql`, `./geoql`, `./x402`, and multi-space semantic/lexical search (`./search`).

## 0.21.0

### Minor Changes

- d370622: `Ops.ranks.create` and `geo.ranks.update` accept optional `target: { entityId, spaceId }` and `rankingPropertyId`, so a ballot can rank for an entity and a ranking property (e.g. a topic's Top claims) instead of a Ranking Block. They emit "Ranked for" and "Ranking property" relations in the same edit as the votes, and `geo.ranks.update` re-sends a ballot's existing pair on every update. Adds the `RANKED_FOR_RELATION_TYPE`, `RANKING_PROPERTY_RELATION_TYPE` and `RANKING_PROPERTY_TYPE` system ids. Existing callers get the same ops as before.

## 0.20.6

### Patch Changes

- de7445e: Document that `restrictMemberFastPath` can restrict any space, including another editor.

## 0.20.5

### Patch Changes

- 248ce54: `geo.ranks.update` and `geo.entities.delete` now read every row they need instead of only the first 100 (the API's default page size). Before, updating a rank with more than 100 votes left stale vote relations and vote entities behind, and deleting an entity with more than 100 values or relations in a space left the rest in place.

## 0.20.4

### Patch Changes

- 2052f66: Add DAO-space helpers for fast-path access: `proposeUnrestrictMember` (SLOW proposal that lifts a member's `FAST_PATH_RESTRICTED` role), `proposeAddMemberWithFastPath` (SLOW proposal that runs `addMember` then `unrestrictSpace`, the way back in for a space that left while restricted), and `restrictMemberFastPath` (immediate editor restriction through `SpaceRegistry.enter`).

## 0.20.3

### Patch Changes

- 57f58e0: Add the canonical `geo.responses` namespace for curation, stance, and veracity actions while keeping `geo.entityVotes` as a deprecated compatibility API.

## 0.20.2

### Patch Changes

- d2eb23d: Add `Ops.textBlocks.create` and `Ops.dataBlocks.create`, returning `{ id, ops }` and accepting an optional stable block ID. The existing `TextBlock.make` and `DataBlock.make` helpers remain compatible with their `Op[]` return type and are now deprecated in favor of the new builders.

## 0.20.1

### Patch Changes

- Republish 0.20.0 as 0.20.1 because the 0.20.0 npm package was incomplete.

## 0.20.0

### Minor Changes

- 1966e31: Upgrade DAO-space helpers and encoders to contracts v2, including seven-field voting settings, six-argument DAO factory calldata, version-aware proposal votes/edits, and direct DAO proposal helpers on `geo.daoSpaces`.

### Patch Changes

- 70a28a0: Fix `createRank`/`updateRank` throwing `TypeError: Invalid UUID` for valid Geo IDs that are not RFC 4122 UUIDs. The vote duplicate check now normalizes IDs as plain hex instead of parsing them as UUIDs.
- 9eb3548: `uploadImage` / `Graph.createImage` now throw an `IpfsUploadError` when a source URL fetch returns a non-image body (e.g. an HTML error page served with status 200), instead of silently uploading it to IPFS and publishing a broken image. Content fetched from a URL is accepted when its `content-type` is `image/*` or its bytes parse as an image.
- 630c562: Use the current Geo testnet GraphQL API hostname in the built-in testnet network configuration.
- 9eb3548: Document why `deleteEntity` is async and requires a `spaceId`, unlike the other op builders: GRC-20 defines a delete-entity op but the Indexer does not support it yet, so the SDK must fetch the entity's current values and relations first, and deletion is scoped to one space's data.
- 7c3b38c: Add `durationInSeconds` for DAO voting settings and keep `durationInDays` as a deprecated compatibility option.
- 2e46b4e: Make `createGeoWalletClient` the default sponsored wallet helper.

  Before, sponsored transactions used the experimental ZeroDev-specific helper:

  ```ts
  const walletClient = await createGeoZeroDev7702WalletClient({
    signer,
    chain: GeoTestnetConfig.chain,
    zeroDevRpcUrl: process.env.GEO_ZERODEV_RPC_URL,
  });
  ```

  After, use the Geo network config directly. `GeoTestnetConfig` includes the default Geo-sponsored testnet RPC URL:

  ```ts
  const walletClient = await createGeoWalletClient({
    signer,
    network: GeoTestnetConfig,
  });
  ```

  The older Safe/Pimlico `getSmartAccountWalletClient`, plain `getWalletClient`, and `TESTNET_RPC_URL` helpers were removed.

- 835df94: Update the built-in Geo testnet config and support ZeroDev-sponsored EOA e2e transactions.
- a03db1e: Adapt DAO proposal helpers to the latest DAO contracts. SDK-built proposals now target DAO spaces by `daoSpaceId`/`spaceId`, so callers should remove `daoSpaceAddress` from `proposeEdit`, member/editor proposal helpers, and `proposeUpdateVotingSettings` calls.

  For low-level custom proposal actions, replace `{ to, value, data }` with `{ toAddress, toSpaceId, value, data }`. Use the zero address when targeting a DAO by `toSpaceId`, or use the zero bytes16 space ID when targeting a contract address directly.

- 831defb: fix build
- 54f4f6b: Ranking submissions: extend the ranks module with per-item space, block links, and updates.

  - Rank creation moves to `Ops.ranks.create(...)` (pure op generation), alongside `Ops.properties`/`Ops.types`. **Breaking:** the `Rank.createRank(...)` namespace export is removed.
  - Every vote now requires a `spaceId` (set as `to_space_id` on the vote relation), so a rank can include the same entity across multiple space perspectives. Item uniqueness is keyed on `(entityId, spaceId)`. **Breaking:** votes previously only took `entityId`.
  - `Ops.ranks.create(...)` accepts an optional `blockId` to link the rank to a `Ranking Block` via a `Rank → Ranking Block` relation.
  - Each vote relation now carries a fractional-index `position`, so clients can order votes natively by the relation's `position` field.
  - New `geo.ranks.update(...)` re-submits a rank: it fetches the rank's current vote relations from the configured Geo API, deletes them and their reified vote entities, then re-emits the new ordered votes — no indexer involvement required. The lower-level `updateRank` op-builder is internal.

- 9b309a8: Switch the default Geo testnet sponsorship RPC URL to the self-funded ZeroDev paymaster route.
- 7d07394: Add exported system type IDs for System, Space, Proposal, EOA Space, and DAO Space.
- 6eb04af: Point `TESTNET` at the live SpaceRegistry (`0xCF13491802747e759e1BB8E364bc43045398d1DD`) and
  DAOSpaceFactory (`0x323aF429B85c954D4a161b2A6281c26DF45b7128`) on chain 55516.

  The previous addresses belonged to an abandoned deployment whose owner key is no longer
  available, and which has nothing registered in it — `spaceIdToAddress()` returned the zero
  address for every space. This fails silently: a wrong-but-deployed registry still has bytecode,
  so contract-code guards pass and transactions succeed emitting no events.

- df59d5f: for testnet switch from selfFunded RPC to ULTRA_RELAY

## 0.20.0-beta.11

### Patch Changes

- df59d5f: for testnet switch from selfFunded RPC to ULTRA_RELAY

## 0.20.0-beta.10

### Patch Changes

- 6eb04af: Point `TESTNET` at the live SpaceRegistry (`0xCF13491802747e759e1BB8E364bc43045398d1DD`) and
  DAOSpaceFactory (`0x323aF429B85c954D4a161b2A6281c26DF45b7128`) on chain 55516.

  The previous addresses belonged to an abandoned deployment whose owner key is no longer
  available, and which has nothing registered in it — `spaceIdToAddress()` returned the zero
  address for every space. This fails silently: a wrong-but-deployed registry still has bytecode,
  so contract-code guards pass and transactions succeed emitting no events.

## 0.20.0-beta.9

### Patch Changes

- 9eb3548: `uploadImage` / `Graph.createImage` now throw an `IpfsUploadError` when a source URL fetch returns a non-image body (e.g. an HTML error page served with status 200), instead of silently uploading it to IPFS and publishing a broken image. Content fetched from a URL is accepted when its `content-type` is `image/*` or its bytes parse as an image.
- 630c562: Use the current Geo testnet GraphQL API hostname in the built-in testnet network configuration.
- 9eb3548: Document why `deleteEntity` is async and requires a `spaceId`, unlike the other op builders: GRC-20 defines a delete-entity op but the Indexer does not support it yet, so the SDK must fetch the entity's current values and relations first, and deletion is scoped to one space's data.
- a03db1e: Adapt DAO proposal helpers to the latest DAO contracts. SDK-built proposals now target DAO spaces by `daoSpaceId`/`spaceId`, so callers should remove `daoSpaceAddress` from `proposeEdit`, member/editor proposal helpers, and `proposeUpdateVotingSettings` calls.

  For low-level custom proposal actions, replace `{ to, value, data }` with `{ toAddress, toSpaceId, value, data }`. Use the zero address when targeting a DAO by `toSpaceId`, or use the zero bytes16 space ID when targeting a contract address directly.

## 0.20.0-beta.8

### Patch Changes

- 9b309a8: Switch the default Geo testnet sponsorship RPC URL to the self-funded ZeroDev paymaster route.

## 0.20.0-beta.7

### Patch Changes

- 2e46b4e: Make `createGeoWalletClient` the default sponsored wallet helper.

  Before, sponsored transactions used the experimental ZeroDev-specific helper:

  ```ts
  const walletClient = await createGeoZeroDev7702WalletClient({
    signer,
    chain: GeoTestnetConfig.chain,
    zeroDevRpcUrl: process.env.GEO_ZERODEV_RPC_URL,
  });
  ```

  After, use the Geo network config directly. `GeoTestnetConfig` includes the default Geo-sponsored testnet RPC URL:

  ```ts
  const walletClient = await createGeoWalletClient({
    signer,
    network: GeoTestnetConfig,
  });
  ```

  The older Safe/Pimlico `getSmartAccountWalletClient`, plain `getWalletClient`, and `TESTNET_RPC_URL` helpers were removed.

## 0.20.0-beta.6

### Patch Changes

- 7d07394: Add exported system type IDs for System, Space, Proposal, EOA Space, and DAO Space.

## 0.20.0-beta.5

### Patch Changes

- 835df94: Update the built-in Geo testnet config and support ZeroDev-sponsored EOA e2e transactions.

## 0.20.0-beta.4

### Patch Changes

- fix build

## 0.20.0-beta.3

### Patch Changes

- 70a28a0: Fix `createRank`/`updateRank` throwing `TypeError: Invalid UUID` for valid Geo IDs that are not RFC 4122 UUIDs. The vote duplicate check now normalizes IDs as plain hex instead of parsing them as UUIDs.

## 0.20.0-beta.2

### Patch Changes

- 54f4f6b: Ranking submissions: extend the ranks module with per-item space, block links, and updates.

  - Rank creation moves to `Ops.ranks.create(...)` (pure op generation), alongside `Ops.properties`/`Ops.types`. **Breaking:** the `Rank.createRank(...)` namespace export is removed.
  - Every vote now requires a `spaceId` (set as `to_space_id` on the vote relation), so a rank can include the same entity across multiple space perspectives. Item uniqueness is keyed on `(entityId, spaceId)`. **Breaking:** votes previously only took `entityId`.
  - `Ops.ranks.create(...)` accepts an optional `blockId` to link the rank to a `Ranking Block` via a `Rank → Ranking Block` relation.
  - Each vote relation now carries a fractional-index `position`, so clients can order votes natively by the relation's `position` field.
  - New `geo.ranks.update(...)` re-submits a rank: it fetches the rank's current vote relations from the configured Geo API, deletes them and their reified vote entities, then re-emits the new ordered votes — no indexer involvement required. The lower-level `updateRank` op-builder is internal.

## 0.20.0-beta.1

### Patch Changes

- 7c3b38c: Add `durationInSeconds` for DAO voting settings and keep `durationInDays` as a deprecated compatibility option.

## 0.20.0-beta.0

### Minor Changes

- 1966e31: Upgrade DAO-space helpers and encoders to contracts v2, including seven-field voting settings, six-argument DAO factory calldata, version-aware proposal votes/edits, and direct DAO proposal helpers on `geo.daoSpaces`.

## 0.19.0

### Minor Changes

- 18dd87e: Introduce the lightweight `Ops` namespace, configured `createGeoClient` workflows, first-class network configs, typed subpath exports, and deprecated compatibility adapters for legacy Graph/IPFS/space APIs.
- d0c6ae4: Add `geo.personalSpaces.setTopic` for setting a personal space topic after creation and default DAO space topic to the generated space entity ID.

## 0.18.3

### Patch Changes

- d4111cf: Add Graph helpers for creating entity upvote, downvote, and vote withdrawal calldata.

## 0.18.2

### Patch Changes

- 42c0369: Add `daoSpace.proposeAddEditor` and `daoSpace.proposeRemoveEditor` for proposing to add or remove an editor in a DAO space.

## 0.18.1

### Patch Changes

- 7032bd5: Add optional `content` parameter to `Graph.createProposalReview` and `Graph.updateProposalReview`.

## 0.18.0

### Minor Changes

- 83d084f: Add `Graph.createProposalReview` and `Graph.updateProposalReview` for creating and updating bounty proposal reviews with pass/fail status and optional star ratings.

### Patch Changes

- 78efd6b: Fix README typos, outdated type names (INT64/FLOAT64 to INTEGER/FLOAT, bool to boolean), and legacy ID format. Add documentation for updateEntity, deleteEntity, relations, positions, personalSpace.publishEdit (with author parameter clarification), and daoSpace (proposeEdit, requestMembership).
- ab85f59: Order reply-to relations by position in `Graph.createComment` — immediate parent gets the lowest position, root entity gets the highest.

## 0.17.0

### Minor Changes

- 3a2bebe: Add bounty status and payout system IDs: `BOUNTY_TASK_STATUS_PROPERTY`, `BOUNTY_TASK_STATUS_TYPE`, six bounty status entity IDs (Backlog, Todo, In Progress, In Review, Done, Cancelled), and five payout IDs (`PAYOUT_TYPE`, `PAYOUT_AMOUNT_PROPERTY`, `PAYOUT_RECIPIENT_PROPERTY`, `PAYOUT_BOUNTY_PROPERTY`, `PAYOUT_SUBMISSION_PROPERTY`).

## 0.16.0

### Minor Changes

- 3c389d9: Add `Graph.createComment` for creating comment entities with reply-to relations and optional resolved status.
- 00c2f0e: Add `Graph.updateComment` for updating a comment's content and/or resolved status.
- fa6c822: Remove proto module and related exports. The SDK now uses the custom GRC-20 binary encoding exclusively, so the legacy proto re-exports are no longer needed.

## 0.15.2

### Patch Changes

- Fix build.

## 0.15.1

### Patch Changes

- 9fe928d: Move viem back from peer dependency to regular dependency.

## 0.15.0

### Minor Changes

- 4106020: Move `viem` from dependencies to peerDependencies. This is a breaking change: consumers must now install `viem` themselves (e.g. add `viem` to your project's `dependencies`) to avoid runtime/module resolution errors.

### Patch Changes

- c7dc5e9: Add `COMMENT_TYPE` to content IDs.
- c7dc5e9: Add `@geoprotocol/geo-sdk/lite` subpath export for a lightweight entry point.

## 0.14.0

### Minor Changes

- 0c0a8a2: feat(dao-space): add executeProposal function for executing passed DAO proposals
- a2db1f5: Throw an error when an edit exceeds the 10MB size limit before uploading to IPFS.

### Patch Changes

- aaaad27: Fix outdated JSDoc in `createImage` and `proposeAddMember`, and fix variable typo in `proposeAddMember`.
- c3a010b: Fix README examples to use personal space ID (`spaceId`) instead of wallet address for the `author` field in `publishEdit`.

## 0.13.1

### Patch Changes

- 747fd66: Fix stale JSDoc that described the `author` field as "Person Entity ID" — updated to "personal space ID" across the SDK.
- b06043d: Add `proposeAddMember` function to `dao-space` module.

  Encodes a governance proposal that calls `addMember()` on a DAO space contract, submitted via `SpaceRegistry.enter()`. Returns `to`, `calldata`, and `proposalId` — no IPFS publication required.

- 8db4cb5: Upgrade @geoprotocol/grc-20 from ^0.4.0 to ^0.4.1

## 0.13.0

### Minor Changes

- 3b42341: Add `daoSpace.proposeRemoveMember` for creating governance proposals to remove a member from a DAO space
- 02d7ad1: Add `daoSpace.proposeRequestMembership` for requesting membership in a DAO space via `SpaceRegistry.enter()` with the `MEMBERSHIP_REQUESTED` action.

## 0.12.0

### Minor Changes

- 7efbb2b: Fix `deleteEntity` to properly remove an entity's values and relations. Breaking change: the function is now async and requires a `spaceId` parameter.

## 0.11.0

### Minor Changes

- 7c96e9d: Add daoSpace.voteProposal for voting on DAO proposals

### Patch Changes

- e4f8f7b: fix: use correct `removeEditor` function name instead of `removeMember` in getRemoveEditorArguments
- 7faad31: Update entities and knowledge graphs link and remove pluralism link from README

## 0.10.1

### Patch Changes

- ef5ad47: Add MAINTAINER_PROPERTY, ALLOCATE_PROPERTY, SUBMISSION_PROPERTY and deprecate CREATOR_PROPERTY

## 0.10.0

### Minor Changes

- 35e9844: Fix `createProperty` with `RELATION` dataType missing `DATA_TYPE` relation

### Patch Changes

- 681547e: Throw error when `publishEdit` is called with an empty ops array

## 0.9.0

### Minor Changes

- fixes publishing to use author entity id instead of derived uuid

## 0.8.0

### Minor Changes

- ae84dcc: **BREAKING:** Migrate to `@geoprotocol/grc-20` v0.4.0 type name changes.

  The following `TypedValue` type discriminants have been renamed:

  - `float64` → `float`
  - `int64` → `integer`
  - `bool` → `boolean`

  The following `ValueDataType` values have been renamed:

  - `INT64` → `INTEGER`
  - `FLOAT64` → `FLOAT`

  The following system ID exports have been renamed:

  - `INT64` → `INTEGER`
  - `FLOAT64` → `FLOAT`

## 0.7.0

### Minor Changes

- a56c52d: Add `personalSpace.hasSpace()` utility and export `TESTNET_RPC_URL` and `EMPTY_SPACE_ID` constants
- e9913b5: Update getSmartAccountWalletClient to support TESTNET and set it as default
- a7c1cb1: Remove `Graph.createSpace` in favor of `personalSpace.createSpace` and `daoSpace.createSpace`

## 0.6.0

### Minor Changes

- 75b0a34: Fix IPFS CID encoding in `publishEdit()` to use ABI-encoded string format, enabling the indexer to properly decode published edits.

## 0.5.0

### Minor Changes

- 87e08ea: Add `daoSpace.proposeEdit()` function for creating proposals to publish edits to DAO spaces.

  This function:

  - Publishes ops to IPFS using the GRC-20 binary format
  - Generates a unique proposal ID (or accepts a custom one)
  - Encodes the calldata for the SpaceRegistry's `enter()` function with PROPOSAL_CREATED action

  The proposal, when executed, will call the DAO space's `publish()` function. Since `publish()` is a valid fast-path action, with FAST voting mode and sufficient votes, the proposal will auto-execute.

  Example usage:

  ```ts
  import { daoSpace, Graph } from "@geoprotocol/geo-sdk";

  const { ops } = Graph.createEntity({ name: "New Entity" });
  const { editId, cid, to, calldata, proposalId } = await daoSpace.proposeEdit({
    name: "Add new entity",
    ops,
    author: "0x1234...",
    callerSpaceId: "0xCallerBytes16SpaceId...",
    daoSpaceId: "0xDAOBytes16SpaceId...",
  });

  await walletClient.sendTransaction({ to, data: calldata });
  ```

## 0.4.0

### Minor Changes

- b305747: Upgrade to the latest grc-20 version

### Patch Changes

- 474a749: Add `daoSpace.createSpace` function for creating DAO spaces. This function generates a space entity, uploads the initial edit to IPFS, and returns the calldata needed to submit a transaction to the DAO Space Factory contract.

  ```ts
  import { daoSpace } from "@geoprotocol/geo-sdk";

  const { to, calldata, spaceEntityId, cid } = await daoSpace.createSpace({
    name: "My DAO Space",
    votingSettings: {
      slowPathPercentageThreshold: 50, // 50% approval needed
      fastPathFlatThreshold: 3, // 3 editors for fast path
      quorum: 2, // minimum 2 editors must vote
      durationInDays: 7, // 7 day voting period
    },
    initialEditorSpaceIds: ["0x01234567890abcdef01234567890abcd"],
    author: "0x1234567890abcdef1234567890abcdef12345678",
  });

  // Using viem
  const hash = await walletClient.sendTransaction({
    to,
    data: calldata,
  });
  ```

## 0.3.1

### Patch Changes

- 74ce4e7: Add missing datatype options to TypedValue: `int64`, `decimal`, `bytes`, and `embedding`
- 5b0dcfb: Add new IDs for GitHub property, LinkedIn property, works at property, bounty-related types and properties, and community call types and properties
- 168356f: Deprecate ROLE_PROPERTY and add ROLE_TYPE with the same ID

## 0.3.0

### Minor Changes

- da51eb5: Add property unsetting support to `Graph.updateEntity`

  **Breaking changes:**

  - `updateEntity` now generates `updateEntity` ops instead of `createEntity` ops
  - Uses grc-20's `updateEntity()` function with proper `set` and `unset` arrays

  **New features:**

  - Added `unset` parameter to `updateEntity` for unsetting property values
  - Supports language-aware unsetting using grc-20's `languages` helpers

  ```typescript
  import { languages, languageId } from "@geoprotocol/grc-20";

  updateEntity({
    id: entityId,
    unset: [
      { property: propertyId }, // unset all languages
      { property: propertyId2, language: languages.english() }, // specific language
      { property: propertyId3, language: languageId("de") }, // by BCP 47 code
    ],
  });
  ```

## 0.2.2

### Patch Changes

- 2573d63: Add `personalSpace` module with helper functions for personal spaces:

  - `personalSpace.createSpace()` - returns `{ to, calldata }` for creating a personal space
  - `personalSpace.publishEdit()` - publishes ops to IPFS and returns `{ editId, cid, to, calldata }` for on-chain submission

  The validation for `Id` and `isValid` has been relaxed from strict UUID validation to a simple hex-pattern match, accepting UUID-like strings with or without dashes (any 32 hex characters), which may include values that are not spec-compliant UUIDs.

## 0.2.1

### Patch Changes

- 4be9218: upgrade grc-20 with a validation improvement

## 0.2.0

### Minor Changes

- 6779290: upgrade grc-20 with changed date, datetime, time encoding (date now will always return a timezone as well)

## 0.1.1

### Minor Changes

- only expose TESTNET and use it as the default network
- initial release
