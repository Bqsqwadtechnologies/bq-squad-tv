import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { deliverDueReminders } from "@/lib/server/title-reminders";
import { maybeSendTrendingDigest } from "@/lib/server/trending-digest";
import { runDueReports } from "@/lib/server/scheduled-reports";
import { recordHealthSnapshot } from "@/lib/server/ops-health";

// Scheduled hook: sends every reminder whose time has come. Call it every few minutes with
// `Authorization: Bearer <LOVABLE_CRON_SECRET>`. Reminders are also sent, at most once a minute,
// whenever a signed-in viewer opens their notifications, so delivery does not depend on it.
export const Route = createFileRoute("/api/public/v1/hooks/reminders-deliver")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await authenticateCronRequest(request);
        if (denied) return denied;
        try {
          const fs = await Firestore.create();
          let total = { checked: 0, sent: 0, failed: 0 };
          for (let round = 0; round < 4; round += 1) {
            const result = await deliverDueReminders(fs, new Date(), 25);
            total = {
              checked: total.checked + result.checked,
              sent: total.sent + result.sent,
              failed: total.failed + result.failed,
            };
            if (result.checked < 25) break;
          }
          // Also sends the every-two-days digest of 10 trending or new movies when it is due.
          await maybeSendTrendingDigest(fs);
          // Emails Zillionaire scheduled reports that are due, and saves a status check
          // (at most every 5 minutes) for the status page's 30-day uptime.
          const reports = await runDueReports(fs).catch(() => null);
          await recordHealthSnapshot(fs).catch(() => null);
          return Response.json({ ...total, reports });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
