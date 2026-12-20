import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { requireViewer } from "@/lib/server/access";
import { getRequiredLegalPages, type LegalAudience } from "@/lib/server/legal-acceptance";
import { notifyLegalUpdateToUser } from "@/lib/server/legal-update-notifications";

export const Route = createFileRoute("/api/public/v1/legal/status")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { user, fs, access } = await requireViewer(request);
          const requested = new URL(request.url).searchParams.get("audience") ?? "public";
          const audience = z
            .enum(["public", "producer", "provider"])
            .parse(requested) as LegalAudience;
          if (access.isZillionaireOwner === true) {
            // The owner authors and publishes these documents; never gate the owner on them.
            return Response.json(
              { audience, pages: [], acceptanceRequired: false, ownerExempt: true },
              { headers: { "cache-control": "no-store", pragma: "no-cache" } },
            );
          }
          const pages = await getRequiredLegalPages(fs, audience);
          const status = await Promise.all(
            pages.map(async (page) => {
              const exact = await fs.getDoc(
                "legalAcceptances/" + user.uid + "_" + page.slug + "_v" + page.version,
              );
              let accepted = Boolean(
                exact &&
                exact["uid"] === user.uid &&
                exact["slug"] === page.slug &&
                exact["version"] === page.version,
              );
              let updatedSinceAccepted = false;
              if (!accepted) {
                for (let version = page.version - 1; version >= 1; version -= 1) {
                  const prior = await fs.getDoc(
                    "legalAcceptances/" + user.uid + "_" + page.slug + "_v" + version,
                  );
                  if (
                    prior &&
                    prior["uid"] === user.uid &&
                    prior["slug"] === page.slug &&
                    prior["version"] === version
                  ) {
                    accepted = true;
                    updatedSinceAccepted = true;
                    break;
                  }
                }
              }
              const source = await fs.getDoc("sitePages/" + page.slug);
              return {
                slug: page.slug,
                title: page.title,
                version: page.version,
                body: String(source?.["body"] ?? ""),
                accepted,
                changeSummary: String(source?.["changeSummary"] ?? ""),
                updatedSinceAccepted,
              };
            }),
          );
          await Promise.allSettled(
            status
              .filter((page) => page.updatedSinceAccepted)
              .map((page) =>
                notifyLegalUpdateToUser(fs, user.uid, {
                  slug: page.slug,
                  title: page.title,
                  version: page.version,
                  changeSummary: page.changeSummary,
                }),
              ),
          );
          return Response.json(
            {
              audience,
              pages: status,
              // Anyone who has accepted before is never asked again; updates arrive as a notification.
              acceptanceRequired: !status.some((page) => page.accepted),
              updatesAvailable: status.some((page) => page.updatedSinceAccepted),
            },
            {
              headers: { "cache-control": "no-store", pragma: "no-cache" },
            },
          );
        } catch (error) {
          const requestedAudience = new URL(request.url).searchParams.get("audience") ?? "public";
          // Unpublished platform documents never lock a viewer, producer or provider out:
          // their console opens and they are asked to accept once the documents are published.
          void requestedAudience;
          if (
            error instanceof ApiError &&
            (error.code === "LEGAL_PAGES_NOT_READY" || error.code === "LEGAL_PAGE_INCOMPLETE")
          ) {
            return Response.json(
              { pages: [], acceptanceRequired: false, documentsUnavailable: true },
              { headers: { "cache-control": "no-store", pragma: "no-cache" } },
            );
          }
          return errorBody(error);
        }
      },
    },
  },
});
