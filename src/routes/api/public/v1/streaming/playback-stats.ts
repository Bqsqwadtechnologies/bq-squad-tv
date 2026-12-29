import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { headerCountryFromRequest } from "@/lib/server/country-detection";

const HOUR = 3_600_000;
const schema = z.object({
  kind: z.enum(["vod", "live", "party", "trailer"]).default("vod"),
  contentId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .nullable()
    .optional(),
  startupMs: z.number().int().min(0).max(120_000).nullable(),
  stallMs: z
    .number()
    .int()
    .min(0)
    .max(12 * HOUR),
  stallCount: z.number().int().min(0).max(10_000),
  watchMs: z
    .number()
    .int()
    .min(0)
    .max(12 * HOUR),
  bytes: z.number().int().min(0).max(200_000_000_000),
  errors: z.number().int().min(0).max(10_000),
  fatal: z.boolean(),
  height: z.number().int().min(0).max(4320).nullable(),
  platform: z.enum(["web", "android", "tv"]).default("web"),
});

/**
 * Players post one summary when a viewing ends (sendBeacon, no sign-in needed). Rate limited
 * per address. Delivery and Status pages build their numbers from these records only.
 */
export const Route = createFileRoute("/api/public/v1/streaming/playback-stats")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const text = await request.text();
          if (text.length > 4000) return new Response(null, { status: 413 });
          const parsed = schema.safeParse(JSON.parse(text || "{}"));
          if (!parsed.success) return new Response(null, { status: 400 });
          const body = parsed.data;
          // Empty viewings (opened and closed straight away) say nothing about delivery.
          if (body.watchMs < 1000 && body.startupMs === null && !body.fatal)
            return new Response(null, { status: 204 });
          const fs = await Firestore.create();
          const ip =
            request.headers.get("cf-connecting-ip") ??
            request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
            "unknown";
          await enforceRateLimit(fs, "playback-stats:" + ip, { limit: 120, windowMs: HOUR });
          const now = new Date().toISOString();
          const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
          await fs.setDoc("playbackStats/" + id, {
            ...body,
            contentId: body.contentId ?? null,
            country: headerCountryFromRequest(request),
            createdAt: now,
          });
          return new Response(null, { status: 204 });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
