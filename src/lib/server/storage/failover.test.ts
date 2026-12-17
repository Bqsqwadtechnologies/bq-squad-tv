import { describe, expect, it } from "vitest";
import { choosePlaybackLocation, nextHealthRecoveryState } from "./failover";

const location = (destinationId: string, healthStatus: string) => ({
  destinationId,
  healthStatus,
  mode: "active",
  enabled: true,
});

describe("storage playback failover", () => {
  it("uses the primary while healthy and a healthy replica when the primary fails", () => {
    const primary = location("b2-primary", "unreachable");
    const replicas = [location("lov-replica-1", "healthy")];
    expect(choosePlaybackLocation(primary, replicas)?.destinationId).toBe("lov-replica-1");
  });
  it("never selects disabled, retired, unreachable or misconfigured locations", () => {
    expect(
      choosePlaybackLocation(location("b2", "unreachable"), [
        { ...location("r1", "healthy"), enabled: false },
        { ...location("r2", "healthy"), mode: "retired" },
        location("r3", "misconfigured"),
      ]),
    ).toBeNull();
  });
  it("plays from any approved location, preferring healthy, then unchecked, then degraded", () => {
    expect(
      choosePlaybackLocation(location("p", "degraded"), [
        location("r1", "unknown"),
        location("r2", "healthy"),
      ])?.destinationId,
    ).toBe("r2");
    expect(
      choosePlaybackLocation(location("p", "degraded"), [location("r1", "unknown")])?.destinationId,
    ).toBe("r1");
    expect(choosePlaybackLocation(location("p", "unknown"), [])?.destinationId).toBe("p");
    expect(choosePlaybackLocation(location("p", "degraded"), [])?.destinationId).toBe("p");
    expect(
      choosePlaybackLocation(location("p", "unreachable"), [
        { ...location("r1", "healthy"), mode: "drain" },
      ])?.destinationId,
    ).toBe("r1");
  });
  it("requires three consecutive clean checks before recovery", () => {
    let state = { status: "degraded", cleanChecks: 0 };
    state = nextHealthRecoveryState(state, "clean");
    expect(state.status).toBe("degraded");
    state = nextHealthRecoveryState(state, "clean");
    expect(state.status).toBe("degraded");
    state = nextHealthRecoveryState(state, "clean");
    expect(state.status).toBe("healthy");
    expect(nextHealthRecoveryState(state, "failed")).toEqual({
      status: "degraded",
      cleanChecks: 0,
    });
  });
});
