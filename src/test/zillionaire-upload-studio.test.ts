import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { Route as UploadRoute } from "@/routes/api/public/v1/zillionaire/upload/index";
import { Firestore } from "@/lib/server/firebase-admin";
import * as apiModule from "@/lib/server/api";
import * as rolesModule from "@/lib/server/roles";
import * as auditModule from "@/lib/server/audit";

function createMemoryFirestore() {
  const storedDocs: Record<string, Record<string, unknown>> = {
    "channels/ch_main": {
      __id: "ch_main",
      title: "BQ SQWAD Action Channel",
      published: true,
    },
  };

  const fs = {
    docName: (path: string) => `projects/test-project/databases/(default)/documents/${path}`,
    getDoc: vi.fn(async (path: string) => {
      return storedDocs[path] ? { ...storedDocs[path] } : null;
    }),
    setDoc: vi.fn(
      async (path: string, fields: Record<string, unknown>, opts?: { merge?: boolean }) => {
        if (opts?.merge && storedDocs[path]) {
          storedDocs[path] = { ...storedDocs[path], ...fields };
        } else {
          storedDocs[path] = { ...fields };
        }
      },
    ),
    patchDoc: vi.fn(async (path: string, fields: Record<string, unknown>) => {
      storedDocs[path] = { ...(storedDocs[path] || {}), ...fields };
    }),
    deleteDoc: vi.fn(async (path: string) => {
      delete storedDocs[path];
    }),
    query: vi.fn(async (collectionId: string, options: unknown) => {
      if (collectionId === "contentAssets") {
        return Object.entries(storedDocs)
          .filter(([k]) => k.startsWith("contentAssets/"))
          .map(([k, v]) => ({ __id: k.replace("contentAssets/", ""), ...v }));
      }
      if (collectionId === "channels") {
        return [
          {
            __id: "ch_main",
            title: "BQ SQWAD Action Channel",
            published: true,
          },
        ];
      }
      return [];
    }),
    storedDocs,
  };

  return fs;
}

describe("Zillionaire Upload Studio API", () => {
  let memFs: ReturnType<typeof createMemoryFirestore>;

  beforeEach(() => {
    memFs = createMemoryFirestore();
    vi.spyOn(Firestore, "create").mockResolvedValue(memFs as unknown as Firestore);
    vi.spyOn(apiModule, "requireUser").mockResolvedValue({
      uid: "user_owner_1",
      email: "owner@bqsqwad.tv",
      customClaims: {},
      emailVerified: true,
      authTime: Math.floor(Date.now() / 1000),
      issuedAt: Math.floor(Date.now() / 1000),
    });
    vi.spyOn(rolesModule, "requireZillionaireModule").mockResolvedValue(undefined as never);
    vi.spyOn(auditModule, "writeAuditLog").mockResolvedValue("audit-test");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET returns uploads, channels, and stats", async () => {
    const handler = (
      UploadRoute.options.server as unknown as {
        handlers: { GET: (ctx: unknown) => Promise<Response> };
      }
    ).handlers.GET;
    const req = new Request("http://localhost/api/public/v1/zillionaire/upload/");
    const res = await handler({ request: req });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      uploads: unknown[];
      channels: unknown[];
      stats: { total: number };
    };
    expect(Array.isArray(body.uploads)).toBe(true);
    expect(body.channels.length).toBeGreaterThanOrEqual(1);
    expect(typeof body.stats.total).toBe("number");
  });

  it("rejects the legacy fake INITIATE_UPLOAD endpoint", async () => {
    const handler = (
      UploadRoute.options.server as unknown as {
        handlers: { POST: (ctx: unknown) => Promise<Response> };
      }
    ).handlers.POST;
    const response = await handler({
      request: new Request("http://localhost/api/public/v1/zillionaire/upload/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "INITIATE_UPLOAD",
          channelId: "ch_main",
          title: "Test movie",
          filename: "test.mp4",
          sizeBytes: 1024,
          mimeType: "video/mp4",
          licenseType: "owned",
          copyrightHolderName: "BQ Test Studio",
          productionYear: 2025,
        }),
      }),
    });
    expect(response.status).toBe(410);
    expect(memFs.storedDocs["contentAssets/ast_test"]).toBeUndefined();
  });

  it("rejects simulated chunk progress instead of marking bytes as uploaded", async () => {
    memFs.storedDocs["contentAssets/ast_chunk_test"] = {
      channelId: "ch_main",
      status: "uploading",
      chunksReceived: 0,
      totalChunks: 2,
      declaredSizeBytes: 10_000_000,
    };
    const handler = (
      UploadRoute.options.server as unknown as {
        handlers: { POST: (ctx: unknown) => Promise<Response> };
      }
    ).handlers.POST;
    const response = await handler({
      request: new Request("http://localhost/api/public/v1/zillionaire/upload/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPLOAD_CHUNK",
          assetId: "ast_chunk_test",
          chunkIndex: 0,
          totalChunks: 2,
          chunkBytesLength: 5_000_000,
        }),
      }),
    });
    expect(response.status).toBe(410);
    expect(memFs.storedDocs["contentAssets/ast_chunk_test"]).toMatchObject({
      status: "uploading",
      chunksReceived: 0,
    });
    expect(memFs.storedDocs["contentAssets/ast_chunk_test"]).not.toHaveProperty("uploadedBytes");
  });

  it("rejects simulated COMPLETE_UPLOAD and does not mark an unverified file ready", async () => {
    memFs.storedDocs["contentAssets/ast_direct_test"] = {
      channelId: "ch_main",
      status: "verifying",
      sourceFilename: "lagos_night.mp4",
      sourcePath: "producers/user1/ch_main/lagos_night.mp4",
      directPublish: true,
    };
    const handler = (
      UploadRoute.options.server as unknown as {
        handlers: { POST: (ctx: unknown) => Promise<Response> };
      }
    ).handlers.POST;
    const response = await handler({
      request: new Request("http://localhost/api/public/v1/zillionaire/upload/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "COMPLETE_UPLOAD",
          assetId: "ast_direct_test",
          durationSeconds: 3600,
        }),
      }),
    });
    expect(response.status).toBe(410);
    expect(memFs.storedDocs["contentAssets/ast_direct_test"]).toMatchObject({
      status: "verifying",
      directPublish: true,
    });
  });

  it("POST ACTION_UPLOAD direct_publish is rejected and cannot publish", async () => {
    const handler = (
      UploadRoute.options.server as unknown as {
        handlers: { POST: (ctx: unknown) => Promise<Response> };
      }
    ).handlers.POST;

    memFs.storedDocs["contentAssets/ast_action_test"] = {
      channelId: "ch_main",
      status: "needs_review",
      sourceFilename: "indie_pilot.mp4",
    };

    const actionReq = new Request("http://localhost/api/public/v1/zillionaire/upload/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "ACTION_UPLOAD",
        assetId: "ast_action_test",
        operation: "direct_publish",
        reason: "Owner manual direct publish sign-off",
      }),
    });
    const res = await handler({ request: actionReq });
    expect(res.status).toBe(403);

    const doc = memFs.storedDocs["contentAssets/ast_action_test"];
    expect(doc["status"]).toBe("needs_review");
    expect(doc["contentStatus"]).not.toBe("published");
    expect(auditModule.writeAuditLog).not.toHaveBeenCalled();
  });
  it("deletes only the requested asset and audits the destructive upload action", async () => {
    memFs.storedDocs["contentAssets/ast_delete_test"] = {
      channelId: "ch_main",
      status: "needs_review",
    };
    const handler = (
      UploadRoute.options.server as unknown as {
        handlers: { POST: (ctx: unknown) => Promise<Response> };
      }
    ).handlers.POST;
    const res = await handler({
      request: new Request("http://localhost/api/public/v1/zillionaire/upload/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ACTION_UPLOAD",
          assetId: "ast_delete_test",
          operation: "delete",
          reason: "Remove duplicate test asset",
        }),
      }),
    });
    expect(res.status).toBe(200);
    expect(memFs.storedDocs["contentAssets/ast_delete_test"]).toBeUndefined();
    expect(auditModule.writeAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "content.upload_delete", targetId: "ast_delete_test" }),
    );
  });
  it("resumes a paused upload and clears the prior failure reason", async () => {
    memFs.storedDocs["contentAssets/ast_resume_test"] = {
      channelId: "ch_main",
      status: "paused",
      failureReason: "Temporary interruption",
    };
    const handler = (
      UploadRoute.options.server as unknown as {
        handlers: { POST: (ctx: unknown) => Promise<Response> };
      }
    ).handlers.POST;
    const res = await handler({
      request: new Request("http://localhost/api/public/v1/zillionaire/upload/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ACTION_UPLOAD",
          assetId: "ast_resume_test",
          operation: "resume",
          reason: "Continue interrupted upload",
        }),
      }),
    });
    expect(res.status).toBe(200);
    expect(memFs.storedDocs["contentAssets/ast_resume_test"]).toMatchObject({
      status: "uploading",
      failureReason: null,
    });
  });
});
