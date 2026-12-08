import { createFileRoute } from "@tanstack/react-router";
import { POSTER_BUCKET, posterStoragePath } from "@/lib/server/poster-image";

/**
 * Public poster URL. Posters are shown on Home before sign-in, so this needs no account;
 * it redirects to a short-lived signed link for the stored image.
 */
export const Route = createFileRoute("/api/public/v1/posters/$posterId")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const path = posterStoragePath(params.posterId);
        if (!path) return new Response("Not found", { status: 404 });
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { data, error } = await supabaseAdmin.storage
            .from(POSTER_BUCKET)
            .createSignedUrl(path, 6 * 60 * 60);
          if (error || !data?.signedUrl) return new Response("Not found", { status: 404 });
          return new Response(null, {
            status: 302,
            headers: {
              location: data.signedUrl,
              // Shorter than the signed link's lifetime so caches never serve an expired link.
              "cache-control": "public, max-age=3600",
            },
          });
        } catch {
          return new Response("Poster unavailable", { status: 503 });
        }
      },
    },
  },
});
