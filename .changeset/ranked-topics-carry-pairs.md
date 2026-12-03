---
"@geoprotocol/geo-sdk": minor
---

`Ops.ranks.create` and `geo.ranks.update` accept optional `target: { entityId, spaceId }` and `rankingPropertyId`, so a ballot can rank for an entity and a ranking property (e.g. a topic's Top claims) instead of a Ranking Block. They emit "Ranked for" and "Ranking property" relations in the same edit as the votes, and `geo.ranks.update` re-sends a ballot's existing pair on every update. Adds the `RANKED_FOR_RELATION_TYPE`, `RANKING_PROPERTY_RELATION_TYPE` and `RANKING_PROPERTY_TYPE` system ids. Existing callers get the same ops as before.
