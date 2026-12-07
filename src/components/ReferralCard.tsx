import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Gift, Copy, Share2, Check } from "lucide-react";
import { getActiveWebIdToken, getWebAuthHeaders } from "@/lib/firebase-web-auth";
import {
  clearStoredInviteCode,
  normalizeInviteCode,
  readStoredInviteCode,
} from "@/lib/referral-capture";
import { formatMinor } from "@/lib/money-format";

type ReferralData = {
  enabled: boolean;
  code: string;
  link: string;
  stats: { invited: number; rewarded: number; earnedMinor: number };
  rewards: {
    currency: string;
    referrerRewardMinor: number;
    refereeRewardMinor: number;
    minFirstTopupMinor: number;
    claimWindowDays: number;
  };
  referredBy: { status: string; rewardMinor: number } | null;
};

async function readError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { message?: string };
  return body.message || fallback;
}

export function ReferralCard() {
  const [data, setData] = useState<ReferralData | null>(null);
  const [error, setError] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [claimMessage, setClaimMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const token = await getActiveWebIdToken();
    if (!token) return null;
    const response = await fetch("/api/public/v1/referrals/", {
      headers: await getWebAuthHeaders(token),
      cache: "no-store",
    });
    if (!response.ok) {
      setError(await readError(response, "Invites aren't available right now."));
      return null;
    }
    const next = (await response.json()) as ReferralData;
    setData(next);
    return next;
  }, []);

  const claim = useCallback(
    async (rawCode: string, automatic: boolean) => {
      const code = normalizeInviteCode(rawCode);
      if (!code) {
        if (!automatic) setClaimMessage("Invite codes are 8 letters and numbers.");
        return;
      }
      const token = await getActiveWebIdToken();
      if (!token) return;
      setBusy(true);
      try {
        const response = await fetch("/api/public/v1/referrals/", {
          method: "POST",
          headers: { ...(await getWebAuthHeaders(token)), "content-type": "application/json" },
          body: JSON.stringify({ code }),
        });
        if (response.ok) {
          clearStoredInviteCode();
          setClaimMessage("Invite added. Your bonus arrives after your first top-up.");
          setCodeInput("");
          await load();
        } else {
          const message = await readError(response, "That invite code couldn't be added.");
          if (automatic) clearStoredInviteCode();
          setClaimMessage(message);
        }
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  useEffect(() => {
    void (async () => {
      const loaded = await load();
      const stored = readStoredInviteCode();
      if (!loaded || !stored) return;
      if (loaded.referredBy || stored === loaded.code) {
        clearStoredInviteCode();
        return;
      }
      await claim(stored, true);
    })();
  }, [load, claim]);

  if (error) return null;
  if (!data) return null;

  const share = async () => {
    const text = `Join me on BQ SQWAD TV with my invite code ${data.code}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "BQ SQWAD TV", text, url: data.link });
        return;
      } catch {
        // fall back to copy
      }
    }
    await copy();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data.link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const { rewards } = data;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void claim(codeInput, false);
  };

  return (
    <div className="mt-6 border-t border-slate-200 pt-5 dark:border-white/10">
      <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-cyan-700 dark:text-cyan-300">
        <Gift className="h-4 w-4" /> Invite friends
      </p>
      {data.enabled ? (
        <p className="mt-2 text-sm text-muted-foreground">
          You get {formatMinor(rewards.referrerRewardMinor, rewards.currency)} and your friend gets{" "}
          {formatMinor(rewards.refereeRewardMinor, rewards.currency)} in wallet credit the first
          time they top up {formatMinor(rewards.minFirstTopupMinor, rewards.currency)} or more.
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">Invite rewards are paused right now.</p>
      )}

      <div className="mt-3 flex items-center gap-2">
        <code className="flex-1 rounded-xl border border-border bg-background px-3 py-2.5 text-center font-mono text-lg font-black tracking-[0.3em] text-foreground">
          {data.code}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label="Copy invite link"
          className="rounded-xl border border-border p-3 text-foreground hover:bg-muted"
        >
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={() => void share()}
          aria-label="Share invite link"
          className="rounded-xl border border-border p-3 text-foreground hover:bg-muted"
        >
          <Share2 className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-muted/50 p-2">
          <p className="text-lg font-black text-foreground">{data.stats.invited}</p>
          <p className="text-[10px] text-muted-foreground">Joined</p>
        </div>
        <div className="rounded-xl bg-muted/50 p-2">
          <p className="text-lg font-black text-foreground">{data.stats.rewarded}</p>
          <p className="text-[10px] text-muted-foreground">Topped up</p>
        </div>
        <div className="rounded-xl bg-muted/50 p-2">
          <p className="text-lg font-black text-foreground">
            {formatMinor(data.stats.earnedMinor, rewards.currency)}
          </p>
          <p className="text-[10px] text-muted-foreground">Earned</p>
        </div>
      </div>

      {data.referredBy ? (
        <p className="mt-3 text-xs text-muted-foreground">
          {data.referredBy.status === "rewarded"
            ? `You joined with an invite and received ${formatMinor(data.referredBy.rewardMinor, rewards.currency)}.`
            : "You joined with an invite. Your welcome bonus arrives after your first qualifying top-up."}
        </p>
      ) : data.enabled ? (
        <form onSubmit={onSubmit} className="mt-3 flex gap-2">
          <input
            value={codeInput}
            onChange={(event) => setCodeInput(event.target.value)}
            placeholder="Have an invite code?"
            aria-label="Invite code"
            maxLength={12}
            className="flex-1 rounded-xl border border-input bg-background px-3 py-2 text-sm uppercase text-foreground"
          />
          <button
            type="submit"
            disabled={busy || !codeInput.trim()}
            className="rounded-xl bg-cyan-500 px-4 py-2 text-sm font-bold text-slate-950 disabled:opacity-50"
          >
            Add
          </button>
        </form>
      ) : null}
      {claimMessage ? (
        <p role="status" className="mt-2 text-xs text-cyan-700 dark:text-cyan-300">
          {claimMessage}
        </p>
      ) : null}
    </div>
  );
}
