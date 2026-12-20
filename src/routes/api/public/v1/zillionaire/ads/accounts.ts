import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { accountView } from "@/lib/server/ads-account";
import { AD_ACCOUNTS } from "@/lib/server/self-serve-ads";

/** Every advertiser ads account, newest first, with balance and verification state. */
export const Route = createFileRoute("/api/public/v1/zillionaire/ads/accounts")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          const rows = await fs.query(AD_ACCOUNTS, { limit: 1000 });
          const accounts = rows
            .map((row) => accountView(row.__id, row))
            .filter((row): row is NonNullable<typeof row> => !!row)
            .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
          const counts: Record<string, number> = {};
          const balances: Record<string, number> = {};
          for (const account of accounts) {
            counts[account.status] = (counts[account.status] ?? 0) + 1;
            balances[account.currency] = (balances[account.currency] ?? 0) + account.balanceMinor;
          }
          return Response.json({ accounts, counts, balances });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
