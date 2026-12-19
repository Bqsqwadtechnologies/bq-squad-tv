import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Route as ReactionsRoute } from "@/routes/api/public/v1/reactions";
import { Route as LikedLibraryRoute } from "@/routes/api/public/v1/user/library/liked";
import { Route as CommentReportsRoute } from "@/routes/api/public/v1/comment-reports";
import { Route as WatchPartiesRoute } from "@/routes/api/public/v1/watch-parties/index";
import { Route as WatchPartyInstanceRoute } from "@/routes/api/public/v1/watch-parties/$partyId";
import { Route as NotificationPrefsRoute } from "@/routes/api/public/v1/user/notification-preferences";
import { Firestore, ApiError, decodeValue, type FirestoreValue } from "@/lib/server/firebase-admin";
import * as apiModule from "@/lib/server/api";
import type { VerifiedUser } from "@/lib/server/firebase-auth";

const reactions = ReactionsRoute.options.server as unknown as {
  handlers: {
    GET: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
    POST: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
  };
};

const likedLibrary = LikedLibraryRoute.options.server as unknown as {
  handlers: {
    GET: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
  };
};

const commentReports = CommentReportsRoute.options.server as unknown as {
  handlers: {
    POST: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
  };
};

const watchParties = WatchPartiesRoute.options.server as unknown as {
  handlers: {
    GET: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
    POST: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
  };
};

const watchPartyInstance = WatchPartyInstanceRoute.options.server as unknown as {
  handlers: {
    GET: (ctx: { request: Request; params: { partyId: string } }) => Promise<Response>;
    POST: (ctx: { request: Request; params: { partyId: string } }) => Promise<Response>;
  };
};

const notificationPrefs = NotificationPrefsRoute.options.server as unknown as {
  handlers: {
    GET: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
    POST: (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
  };
};

class MemoryFirestore {
  docs = new Map<string, Record<string, unknown>>();

  async getDoc(path: string): Promise<Record<string, unknown> | null> {
    const data = this.docs.get(path);
    return data ? JSON.parse(JSON.stringify(data)) : null;
  }

  async setDoc(path: string, data: Record<string, unknown>): Promise<void> {
    this.docs.set(path, JSON.parse(JSON.stringify(data)));
  }

  async patchDoc(path: string, patch: Record<string, unknown>): Promise<void> {
    const existing = this.docs.get(path) ?? {};
    this.docs.set(path, { ...existing, ...JSON.parse(JSON.stringify(patch)) });
  }

  async deleteDoc(path: string): Promise<void> {
    this.docs.delete(path);
  }

  docName(path: string): string {
    return path;
  }

  async query(collection: string): Promise<Array<Record<string, unknown> & { __id: string }>> {
    const rows: Array<Record<string, unknown> & { __id: string }> = [];
    for (const [key, val] of this.docs.entries()) {
      const rest = key.startsWith(collection + "/") ? key.slice(collection.length + 1) : null;
      if (rest && !rest.includes("/"))
        rows.push({ ...JSON.parse(JSON.stringify(val)), __id: rest });
    }
    return rows;
  }

  async commit(writes: Array<{ delete?: string }>): Promise<void> {
    for (const w of writes) if (w.delete) this.docs.delete(w.delete);
  }

  async transact<T>(
    paths: string[],
    fn: (docs: Array<Record<string, unknown> | null>) => {
      result: T;
      writes: Array<{ update: { name: string; fields: Record<string, unknown> } }>;
    },
  ): Promise<T> {
    const docs = await Promise.all(paths.map((p) => this.getDoc(p)));
    const { result, writes } = fn(docs);
    for (const w of writes) {
      const plain: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(w.update.fields))
        plain[k] = decodeValue(v as FirestoreValue);
      await this.patchDoc(w.update.name, plain);
    }
    return result;
  }

  async listDocs(prefix: string): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
    const results: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const [key, val] of this.docs.entries()) {
      if (key.startsWith(prefix + "/")) {
        const id = key.slice(prefix.length + 1);
        results.push({ id, data: JSON.parse(JSON.stringify(val)) });
      }
    }
    return results;
  }
}

describe("Batch 10 Viewer features", () => {
  let memoryDb: MemoryFirestore;
  let currentUser: VerifiedUser;

  beforeEach(() => {
    memoryDb = new MemoryFirestore();
    vi.spyOn(Firestore, "create").mockImplementation(async () => memoryDb as unknown as Firestore);

    currentUser = {
      uid: "viewer_101",
      email: "viewer@bqsqwad.tv",
      emailVerified: true,
      authTime: Math.floor(Date.now() / 1000),
      issuedAt: Math.floor(Date.now() / 1000),
      customClaims: {},
      role: "viewer",
      claims: {},
    } as any;

    vi.spyOn(apiModule, "requireUser").mockImplementation(async () => currentUser);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("handles like and dislike reactions and updates liked library", async () => {
    // 1. Post a like
    const likeRes = await reactions.handlers.POST({
      request: new Request("http://localhost/api/public/v1/reactions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "video",
          targetId: "mov_nollywood_gold",
          reaction: "like",
          title: "Nollywood Gold",
        }),
      }),
      params: {},
    });
    expect(likeRes.status).toBe(200);
    const likeData = await likeRes.json();
    expect(likeData.likeCount).toBe(1);
    expect(likeData.dislikeCount).toBe(0);
    expect(likeData.userReaction).toBe("like");

    // 2. Verify item is in user's liked library
    const libraryRes = await likedLibrary.handlers.GET({
      request: new Request("http://localhost/api/public/v1/user/library/liked"),
      params: {},
    });
    expect(libraryRes.status).toBe(200);
    const libraryItems = await libraryRes.json();
    expect(libraryItems).toHaveLength(1);
    expect(libraryItems[0].targetId).toBe("mov_nollywood_gold");
    expect(libraryItems[0].title).toBe("Nollywood Gold");

    // 3. Switch vote from like to dislike
    const dislikeRes = await reactions.handlers.POST({
      request: new Request("http://localhost/api/public/v1/reactions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "video",
          targetId: "mov_nollywood_gold",
          reaction: "dislike",
        }),
      }),
      params: {},
    });
    expect(dislikeRes.status).toBe(200);
    const dislikeData = await dislikeRes.json();
    expect(dislikeData.likeCount).toBe(0);
    expect(dislikeData.dislikeCount).toBe(1);
    expect(dislikeData.userReaction).toBe("dislike");

    // 4. Verify removed from liked library
    const updatedLibraryRes = await likedLibrary.handlers.GET({
      request: new Request("http://localhost/api/public/v1/user/library/liked"),
      params: {},
    });
    const updatedItems = await updatedLibraryRes.json();
    expect(updatedItems).toHaveLength(0);
  });

  it("creates watch party, enforces kids safe mode, and handles room sync & billing", async () => {
    await memoryDb.setDoc("contentAssets/mov_action_pack", { channelId: "ch_action" });
    await memoryDb.setDoc("contentAssets/mov_adult_rated", { channelId: "ch_adult" });
    // 1. Create party (a stream link sent by the host is never stored)
    const createRes = await watchParties.handlers.POST({
      request: new Request("http://localhost/api/public/v1/watch-parties", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "movie",
          targetId: "mov_action_pack",
          title: "Action Pack Movie",
          maxParticipants: 15,
          contentRating: "PG-13",
          streamUrl: "https://example.test/host-only-stream.m3u8",
        }),
      }),
      params: {},
    });
    expect(createRes.status).toBe(200);
    const createData = await createRes.json();
    expect(createData.success).toBe(true);
    expect(createData.party.roomCode).toHaveLength(6);
    expect(createData.party.maxParticipants).toBe(15);
    expect(createData.party.channelId).toBe("ch_action");
    expect(createData.party.streamUrl).toBeUndefined();
    expect(JSON.stringify(createData.party)).not.toContain("@");

    const partyId = createData.party.id;

    // 2. Second viewer joins
    currentUser = { ...currentUser, uid: "friend_202", email: "friend@bqsqwad.tv" };
    const joinRes = await watchPartyInstance.handlers.POST({
      request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "join" }),
      }),
      params: { partyId },
    });
    expect(joinRes.status).toBe(200);

    // 3. Party heartbeat is presence only; each viewer's own playback session is billed
    const hbRes = await watchPartyInstance.handlers.POST({
      request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "heartbeat" }),
      }),
      params: { partyId },
    });
    expect(hbRes.status).toBe(200);
    const hbData = await hbRes.json();
    expect(hbData.inParty).toBe(true);
    expect(hbData.billedMinutes).toBeUndefined();

    // Guests cannot control playback until the host allows it
    const guestSync = await watchPartyInstance.handlers.POST({
      request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "sync", playbackState: "paused", currentTime: 10 }),
      }),
      params: { partyId },
    });
    expect(guestSync.status).toBe(403);
    const friend = currentUser;
    currentUser = { ...currentUser, uid: createData.party.hostUid };
    const allow = await watchPartyInstance.handlers.POST({
      request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_control", targetUid: "friend_202", canControl: true }),
      }),
      params: { partyId },
    });
    expect(allow.status).toBe(200);
    currentUser = friend;
    const allowedSync = await watchPartyInstance.handlers.POST({
      request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "sync", playbackState: "paused", currentTime: 10 }),
      }),
      params: { partyId },
    });
    expect(allowedSync.status).toBe(200);

    // The friend pays for the host; the host can decline
    const sponsorRes = await watchPartyInstance.handlers.POST({
      request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "sponsor", targetUids: [createData.party.hostUid] }),
      }),
      params: { partyId },
    });
    expect(sponsorRes.status).toBe(200);
    const sponsorData = await sponsorRes.json();
    expect(sponsorData.sponsors[createData.party.hostUid].payerUid).toBe("friend_202");
    const strangerRes = await watchPartyInstance.handlers.POST({
      request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "sponsor", targetUids: ["not_in_room"] }),
      }),
      params: { partyId },
    });
    expect(strangerRes.status).toBe(400);

    // The friend joins the call and sends the host a connection message
    const post = async (body: Record<string, unknown>) =>
      watchPartyInstance.handlers.POST({
        request: new Request(`http://localhost/api/public/v1/watch-parties/${partyId}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        params: { partyId },
      });
    expect((await post({ action: "call_state", inCall: true, micOn: true })).status).toBe(200);
    expect(
      (
        await post({
          action: "signal",
          targetUid: createData.party.hostUid,
          kind: "offer",
          sdp: "v=0",
        })
      ).status,
    ).toBe(200);
    currentUser = { ...currentUser, uid: createData.party.hostUid };
    const inbox = await (await post({ action: "signals" })).json();
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0].from).toBe("friend_202");
    expect((await (await post({ action: "signals" })).json()).messages).toHaveLength(0);
    expect((await post({ action: "call_mute", targetUid: "friend_202", muted: true })).status).toBe(
      200,
    );
    const room = await memoryDb.getDoc(`watch_parties/${partyId}`);
    const friendEntry = (room?.["participants"] as Array<Record<string, unknown>>).find(
      (p) => p["uid"] === "friend_202",
    );
    expect(friendEntry?.["inCall"]).toBe(true);
    expect(friendEntry?.["hostMuted"]).toBe(true);
    currentUser = friend;

    // 4. Test Kids mode restriction: user with kidsModeLocked cannot create or join 18+ party
    currentUser = { ...currentUser, uid: "child_user", email: "child@bqsqwad.tv" };
    await memoryDb.setDoc("users/child_user", { isUnder18: true, kidsModeLocked: true });

    const kidsRestrictedRes = await watchParties.handlers.POST({
      request: new Request("http://localhost/api/public/v1/watch-parties", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "movie",
          targetId: "mov_adult_rated",
          title: "Mature Thriller",
          contentRating: "18+",
        }),
      }),
      params: {},
    });
    expect(kidsRestrictedRes.status).toBe(403);
    const kidsRestrictedData = await kidsRestrictedRes.json();
    expect(kidsRestrictedData.code).toBe("AGE_RESTRICTED");
  });

  it("submits comment report and updates flag counters", async () => {
    // Seed a comment
    await memoryDb.setDoc("content_comments/cmt_abc", {
      id: "cmt_abc",
      body: "Spam comment here",
      flagCount: 0,
      moderationStatus: "approved",
    });

    const reportRes = await commentReports.handlers.POST({
      request: new Request("http://localhost/api/public/v1/comment-reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          commentId: "cmt_abc",
          assetId: "mov_123",
          reason: "spam",
          details: "Promoting phishing links",
        }),
      }),
      params: {},
    });

    expect(reportRes.status).toBe(200);
    const reportData = await reportRes.json();
    expect(reportData.success).toBe(true);

    const updatedComment = await memoryDb.getDoc("content_comments/cmt_abc");
    expect(updatedComment?.["flagCount"]).toBe(1);
  });

  it("gets and updates user notification preferences", async () => {
    // 1. Initial GET
    const getRes = await notificationPrefs.handlers.GET({
      request: new Request("http://localhost/api/public/v1/user/notification-preferences"),
      params: {},
    });
    expect(getRes.status).toBe(200);
    const initialPrefs = await getRes.json();
    expect(initialPrefs.emailWatchlist).toBe(true);

    // 2. Update preferences
    const postRes = await notificationPrefs.handlers.POST({
      request: new Request("http://localhost/api/public/v1/user/notification-preferences", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          emailWatchlist: false,
          pushLiveBroadcasts: true,
          watchPartyInvites: true,
          billingReceipts: true,
          marketingUpdates: true,
        }),
      }),
      params: {},
    });
    expect(postRes.status).toBe(200);
    const postData = await postRes.json();
    expect(postData.preferences.emailWatchlist).toBe(false);
    expect(postData.preferences.marketingUpdates).toBe(true);

    // 3. Verify persistence
    const reGetRes = await notificationPrefs.handlers.GET({
      request: new Request("http://localhost/api/public/v1/user/notification-preferences"),
      params: {},
    });
    const savedPrefs = await reGetRes.json();
    expect(savedPrefs.emailWatchlist).toBe(false);
    expect(savedPrefs.marketingUpdates).toBe(true);
  });
});
