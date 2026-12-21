// Browser side of instant Watch Party updates. Subscribes to the public
// Realtime Broadcast topic `party:{partyId}`; each ping only means "fetch the
// latest state now". If Realtime is unavailable the page keeps polling.

type Unsubscribe = () => void;

export function subscribeToParty(
  partyId: string,
  handlers: {
    onChanged?: () => void;
    onSignal?: (toUid: string) => void;
    onStatus?: (connected: boolean) => void;
  },
): Unsubscribe {
  if (typeof window === "undefined") return () => {};
  let cancelled = false;
  let cleanup: Unsubscribe = () => {};
  void (async () => {
    try {
      const { supabase } = await import("@/integrations/supabase/client");
      if (cancelled) return;
      const channel = supabase
        .channel(`party:${partyId}`, { config: { broadcast: { self: false } } })
        .on("broadcast", { event: "changed" }, () => handlers.onChanged?.())
        .on("broadcast", { event: "signal" }, (message) => {
          const to = (message as { payload?: { to?: unknown } }).payload?.to;
          if (typeof to === "string") handlers.onSignal?.(to);
        })
        .subscribe((status) => handlers.onStatus?.(status === "SUBSCRIBED"));
      cleanup = () => {
        handlers.onStatus?.(false);
        void supabase.removeChannel(channel);
      };
      if (cancelled) cleanup();
    } catch {
      handlers.onStatus?.(false);
    }
  })();
  return () => {
    cancelled = true;
    cleanup();
  };
}
