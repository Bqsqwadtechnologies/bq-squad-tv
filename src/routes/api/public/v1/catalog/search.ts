import { PLATFORM_PAGE_NAME, ensurePlatformPage } from "@/lib/server/platform-page";
import { viewerCountryFor } from "@/lib/server/residency";
import { createFileRoute } from "@tanstack/react-router";
import { Firestore, type QueryFilter } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile, requireUser } from "@/lib/server/api";
import { toChannelSummary, visibleChannels } from "./-shared";
import { isAvailableInRegion } from "@/lib/server/region-availability";
import { listLiveTitles } from "@/lib/server/published-titles";
import { matchCast } from "@/lib/cast";
import { cachedValue, cachingFirestore } from "@/lib/server/catalog-cache";
import { listSearchRules, popularSearchTerms, recordSearch } from "@/lib/server/discovery";
import { rankSearchResults, expandQuery, normalizeSearch } from "@/lib/discovery/search";

export const Route = createFileRoute("/api/public/v1/catalog/search")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const queryText = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
          const category = url.searchParams.get("category")?.slice(0, 60);
          const language = url.searchParams.get("language")?.slice(0, 60);

          // suggest=1: a short list of matching titles for the box under the search field.
          const suggestOnly = url.searchParams.get("suggest") === "1";
          // log=1: the viewer finished typing; count the search for popular searches.
          const shouldLog = url.searchParams.get("log") === "1";

          const fs = await Firestore.create();

          // popular=1: the most searched terms this week (real searches, no fixed list).
          if (url.searchParams.get("popular") === "1") {
            const popular = await cachedValue(
              "catalog-search:popular",
              () => popularSearchTerms(fs, 8),
              5 * 60_000,
            ).catch(() => []);
            return Response.json(
              { popularSearches: popular.map((row) => row.term) },
              { headers: { "cache-control": "public, max-age=300" } },
            );
          }

          // Check if request has authenticated user; if signed out, default to safe mode (adultEligible = false)
          let adultEligible = false;
          let viewerUid: string | null = null;
          const auth = request.headers.get("authorization");
          if (auth && auth.startsWith("Bearer ")) {
            try {
              const user = await requireUser(request);
              viewerUid = user.uid;
              const profile = await getUserProfile(fs, user.uid);
              adultEligible = profile.adultEligible;
            } catch {
              adultEligible = false;
            }
          }

          const filters: QueryFilter[] = [{ field: "published", op: "EQUAL", value: true }];
          if (category) filters.push({ field: "category", op: "EQUAL", value: category });
          if (language) filters.push({ field: "language", op: "EQUAL", value: language });

          const viewerCountry = await viewerCountryFor(fs, viewerUid, request);
          // Shared catalog reads are cached for a minute so typing a search does not re-read
          // hundreds of documents on every keystroke.
          const catalogFs = cachingFirestore(fs);
          let results = visibleChannels(
            await catalogFs.query("channels", { filters, limit: 200 }),
            adultEligible,
          ).filter((channel) => isAvailableInRegion(channel["regionAvailability"], viewerCountry));
          // Zillionaire → Search Tuning rules (synonyms, pins, boosts, hidden titles).
          const searchRules = await cachedValue(
            "catalog-search:rules",
            () => listSearchRules(fs),
            60_000,
          ).catch(() => []);
          const searchTerms = expandQuery(queryText, searchRules);
          if (queryText) {
            results = results.filter((channel) => {
              const name = normalizeSearch(
                typeof channel["title"] === "string" ? (channel["title"] as string) : "",
              );
              return searchTerms.some((term) => name.includes(term));
            });
          }
          const summaries = results.map((channel) => ({
            ...toChannelSummary(channel),
            kind: "channel" as const,
          }));

          // Approved, live movies, series and videos are searchable by title, category, genre
          // and by the real names and character names of the cast the producer tagged.
          const liveTitles = await listLiveTitles(catalogFs, {
            adultEligible,
            viewerCountry,
            limit: 500,
            includeCast: true,
          }).catch(() => []);
          // Best matches first: titles starting with the letters typed, then words inside
          // the title, then cast, genre, category and producer (see src/lib/discovery/search.ts).
          const inCategory = liveTitles.filter(
            (title) => !category || title.category.toLowerCase() === category.toLowerCase(),
          );
          const ranked = queryText
            ? rankSearchResults(
                inCategory.map((title) => ({
                  ...title,
                  castNames: (title.castMembers ?? []).flatMap((member) =>
                    [member.actorName, member.characterName].filter(
                      (name): name is string => typeof name === "string" && name !== "",
                    ),
                  ),
                })),
                queryText,
                searchRules,
              )
            : inCategory;
          const titleMatches = ranked
            .slice(0, suggestOnly ? 8 : 60)
            .map((title) => ({ title, castMatches: matchCast(title.castMembers ?? [], queryText) }))
            .map(({ title, castMatches }, index) => ({
              rank: index + 1,
              castMatches,
              id: title.id,
              kind: "title" as const,
              title: title.title,
              category: title.category,
              genre: title.genre,
              posterUrl: title.posterUrl,
              channelId: title.channelId,
              channelTitle: title.channelTitle,
              isLive: false,
              currentProgramme: null,
              language: null,
              isFree: title.pricingMode === "free",
              viewsCount: title.viewsCount,
              likesCount: title.likesCount,
              averageStars: title.averageStars,
              ratingCount: title.ratingCount,
            }));

          if (shouldLog && queryText.length >= 2 && titleMatches.length + summaries.length > 0) {
            await recordSearch(fs, queryText);
          }

          if (suggestOnly) {
            return Response.json(
              {
                suggestions: titleMatches.map((title) => ({
                  id: title.id,
                  title: title.title,
                  producerName: title.channelTitle.replace(/\s+Titles$/i, ""),
                  posterUrl: title.posterUrl,
                  category: title.category,
                })),
              },
              { headers: { "cache-control": "private, no-store" } },
            );
          }

          // Rule N10: Search by producer name returns the producer page
          let matchingProducers: Array<{
            slug: string;
            name: string;
            avatarUrl: string | null;
            verified: boolean;
            followerCount: number;
          }> = [];

          if (queryText) {
            // The verified BQ SQWAD TV page is created on first search for it.
            if (queryText.length >= 2 && PLATFORM_PAGE_NAME.toLowerCase().includes(queryText)) {
              await cachedValue(
                "platform-page:ensure",
                () => ensurePlatformPage(fs).catch(() => null),
                10 * 60_000,
              );
            }
            const allProducers = await catalogFs.query("producers", { limit: 100 });
            matchingProducers = allProducers
              .filter((p) => {
                const name = String(p["displayName"] || p["name"] || "").toLowerCase();
                const slug = String(p["slug"] || "").toLowerCase();
                const publicId = String(p["publicId"] || "").toLowerCase();
                return (
                  name.includes(queryText) ||
                  slug.includes(queryText) ||
                  publicId.includes(queryText)
                );
              })
              .slice(0, 8)
              .map((p) => ({
                slug: (p["slug"] as string) || (p["publicId"] as string) || p.__id,
                name: (p["displayName"] as string) || (p["name"] as string) || "Producer",
                avatarUrl: (p["avatarUrl"] as string) || null,
                verified: p["verificationStatus"] === "APPROVED",
                followerCount: Math.max(0, Number(p["followerCount"]) || 0),
              }));
          }

          // People: each tagged actor or actress matching the search, with the titles they
          // appear in, so viewers searching a name see that person first.
          const peopleByName = new Map<
            string,
            { actorName: string; photoUrl: string | null; characters: string[]; titleIds: string[] }
          >();
          for (const match of titleMatches) {
            for (const member of match.castMatches) {
              const key = member.actorName.toLowerCase();
              const person = peopleByName.get(key) ?? {
                actorName: member.actorName,
                photoUrl: null,
                characters: [],
                titleIds: [],
              };
              if (!person.photoUrl && member.photoUrl) person.photoUrl = member.photoUrl;
              if (member.characterName && !person.characters.includes(member.characterName))
                person.characters.push(member.characterName);
              if (!person.titleIds.includes(match.id)) person.titleIds.push(match.id);
              peopleByName.set(key, person);
            }
          }
          const people = [...peopleByName.values()].slice(0, 12);

          return Response.json({
            people,
            results: [...titleMatches, ...summaries],
            titles: titleMatches,
            channels: summaries,
            producers: matchingProducers,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
