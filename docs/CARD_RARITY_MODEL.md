# Card fame and rarity model

## Core distinction

Sherlock separates three facts that must not be conflated:

1. **Fame** is recognizability, derived from Wikimedia pageviews over a rolling 12-month window.
2. **Football achievements** are structured, source-backed honours. They validate the Legendary tier; popularity alone does not make someone a legend.
3. **Market value** is a dated Transfermarkt snapshot. It can promote a current player independently of Fame, but never fabricates Fame.

A missing source observation is not a low score. A player with incomplete pageview collection is \`unranked\`, not \`common\`.

## Pageview collection state machine

\`cards.pageviews_status\` records the completeness of evidence for the current card identity:

| State | Meaning | Next retry |
|---|---|---|
| \`pending\` | No verified collection has completed for this identity | Next run |
| \`partial\` | One or more Wikimedia language requests failed; failed languages are removed from the cached keyset so they are retried | 1 day |
| \`scoped\` | Country/home-language plus application-locale pass completed, but this is not a world-language census | Immediate in the all-language pass; 90 days for a home-only refresh when Fame is unknown |
| \`unresolved\` | No human Wikidata entity could be verified for the card | 30 days |
| \`complete\` | All current language-Wikipedia sitelinks for the verified Wikidata human were checked | 180 days; 90 days if global Fame is still unknown |
| \`no_data\` | A full all-language pass completed but returned no positive pageviews / no usable language article | 90 days |

Every attempt writes \`pageviews_checked_at\`. A 404 from Wikimedia is a checked zero; timeouts, rate limits, 5xx responses, and incomplete Wikidata batches are not zeros and must not be stored as successful measurements.

Name, Wikidata QID, or category changes invalidate the old identity's pageviews and Fame. Country changes invalidate only the home-language checkpoint and \`fame_home\`; they do not erase a valid world snapshot.

The collector:
- processes active \`player\` and \`woman\` cards;
- sorts null Fame first, then oldest collection timestamp, then stable ID;
- checks P31=Q5 for both existing and newly-resolved QIDs;
- clears a non-human stored QID using a compare-and-set RPC;
- merges successful language values while removing keys whose refresh failed;
- replaces the language map only after a fully successful all-language refresh;
- refreshes the rolling 12-month window at least every 180 days;
- checkpoints every small batch so an interrupted run resumes without restarting successful work.

This removes the previous starvation bug: the old queue sorted by Fame descending, so the same popular cards occupied each daily limit and the long tail without Fame never entered the queue. Failed languages are retried ahead of the initial backlog, and pending cards cannot repeatedly push a failing card out of the retry window.

## Fame calculation

The collector resolves the card's verified Wikidata entity, reads all language-Wikipedia sitelinks, and requests pageviews for the trailing 12 complete months. Existing non-null Fame on migration is preserved as `scoped` historical evidence and queued for a full world pass; null-Fame cards remain `pending` and are backfilled first.

Global \`fame\` is a 0–100 percentile of the maximum pageview count across language editions. \`fame_world\` is the companion percentile using the sum of pageviews across editions. \`fame_home\` is calculated from the strongest available language belonging to the player's country.

The percentile cohort is independent:
- \`player\`: men's/player-category football cards;
- \`woman\`: women's football cards, ranked against the women's football cohort rather than all clubs and non-player entities;
- \`other\`: non-player football entities.

Only \`complete\` and \`no_data\` rows participate in global Fame and world Fame. \`scoped\`, \`pending\`, \`partial\`, and \`unresolved\` rows cannot pull down the scale or receive a fictitious percentile. A scoped home pass may update home Fame only. A partial refresh preserves the last verified Fame until a complete replacement snapshot is available.

## Tier assignment

Tiers are deterministic and are not random pack-drop probabilities.

| Tier | Rule |
|---|---|
| **Icon** | Manual editorial designation. Automated refresh never overwrites it. |
| **Legendary** | Fame ≥ 99 plus at least one source-backed structured winning honour with a valid timezone-aware sync timestamp, matching the card category: player/women cards require player-role honours, coach cards require manager-role honours, and club cards require club/team-level honours. Other categories are not eligible for Legendary. |
| **Epic** | Fame ≥ 95 (top 5% of the measured cohort), or current, dated Transfermarkt value ≥ €100m. |
| **Prospect** | Current value ≥ €20m at age 16–20, or ≥ €40m at age 21–23, provided the €100m Epic threshold is not met. |
| **Rare** | Fame ≥ 75 but below 95, or current value ≥ €50m. |
| **Common** | Fame evidence is complete and below the Rare cutoff, or a full world pass confirms no pageviews; value signals do not promote the card. |
| **Unranked** | Fame is absent because collection is pending, partial, scoped, unresolved, or awaiting the percentile refresh immediately after a complete snapshot. Neutral presentation; not a rarity judgment. |

Transfermarkt values older than 548 days, future-dated values, and undated values are ignored. Current market value may promote an unranked card to Rare, Prospect, or Epic, but never creates or changes Fame. A structured winning honour is required for Legendary; finalist, semi-finalist, runner-up, silver/bronze medal, third-place, participant, role-mismatched, unsourced, unsynchronized, or malformed records do not qualify.

The read-only production projection on 2026-12-06, across all 27,529 active cards, is: 80 Legendary (0.29%), 265 Epic (0.96%), 100 Prospect (0.36%), 1,218 Rare (4.42%), 5,413 Common (19.66%), and 20,453 Unranked (74.30%); no active card is currently Icon. Within the 25,969 active player/women cards the projection is 79 Legendary, 228 Epic, 100 Prospect, 1,086 Rare, 4,023 Common, and 20,453 Unranked. Within the 25,935 player-category cards, 5,430 have Fame and 20,505 do not. For measured player cards the Fame rule partitions Epic/Legendary at ≥95, Rare at 75–94, and Common below 75; current-value promotions are applied independently. The 74.30% Unranked share across the full deck is a data-coverage backlog, not a rarity judgment. This is a read-only projection, not a production backfill result. The final distribution is evidence-driven, not forced to a fixed global quota.

## Operational acceptance

A release of the new collection model is not accepted until:
- isolated PostgreSQL applies the migration and passes \`card_pageviews_queue.test.sql\`;
- the pageview queue offline tests cover retries, active-only selection, Fame-null priority, and refresh age;
- the full CI Python/type/build gates pass on the exact PR head;
- a bounded live collection is run only after release approval and verifies exact QID, language values, status, Fame recomputation, tier, and read-after-write counts;
- a second run demonstrates that completed cards leave the queue while failed language keys are retried.

CI or Preview alone does not prove that the production collector has drained the backlog. No bulk production Fame/tier rewrite is implied by this design.
