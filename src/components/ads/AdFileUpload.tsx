import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { getActiveWebIdToken, getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

export type AdUploadKind = "image" | "video" | "document";

const ACCEPT: Record<AdUploadKind, string> = {
  image: "image/jpeg,image/png,image/webp,image/gif",
  video: "video/mp4,video/webm,video/quicktime",
  document: "application/pdf,image/jpeg,image/png,image/webp",
};

async function authHeaders(): Promise<Record<string, string>> {
  let token = await getActiveWebIdToken();
  if (!token) token = await restoreWebSession();
  if (!token) throw new Error("Sign in to upload files.");
  return { ...(await getWebAuthHeaders(token)), "Content-Type": "application/json" };
}

async function errorMessage(response: Response) {
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    return body.error?.message ?? "The upload failed.";
  } catch {
    return "The upload failed.";
  }
}

/**
 * Resizes a picture before upload so it fits the banner and poster slots: very large photos
 * are scaled down (keeping their shape) and saved lighter, so they load fast and are shown
 * whole. Animated GIFs and pictures that are already small are uploaded as they are.
 */
export async function fitImageForSlots(file: File, maxSide = 1920): Promise<File> {
  if (typeof document === "undefined" || !file.type.startsWith("image/")) return file;
  if (file.type === "image/gif") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= 1_500_000) {
      bitmap.close();
      return file;
    }
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const type = file.type === "image/png" ? "image/webp" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86));
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]+$/, "") + (type === "image/webp" ? ".webp" : ".jpg");
    return new File([blob], name, { type });
  } catch {
    return file;
  }
}

/** Uploads one file straight to the Lovable Cloud ads pool and returns its streaming link. */
export async function uploadAdFile(
  original: File,
  kind: AdUploadKind,
  onProgress: (fraction: number) => void,
): Promise<string> {
  const file = kind === "image" ? await fitImageForSlots(original) : original;
  const headers = await authHeaders();
  const start = await fetch("/api/public/v1/advertise/uploads", {
    method: "POST",
    headers,
    body: JSON.stringify({ kind, contentType: file.type, sizeBytes: file.size }),
  });
  if (!start.ok) throw new Error(await errorMessage(start));
  const { uploadId, uploadUrl } = (await start.json()) as { uploadId: string; uploadUrl: string };
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error("The upload was interrupted. Try again."));
    xhr.onerror = () => reject(new Error("The upload was interrupted. Check your connection."));
    xhr.send(file);
  });
  const done = await fetch(`/api/public/v1/advertise/uploads/${uploadId}/complete`, {
    method: "POST",
    headers,
  });
  if (!done.ok) throw new Error(await errorMessage(done));
  return ((await done.json()) as { url: string }).url;
}

/** "Upload file" button that fills a link field with the uploaded file's link. */
export function AdFileUpload({
  kind,
  onUploaded,
  label = "Upload file",
}: {
  kind: AdUploadKind;
  onUploaded: (url: string) => void;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mt-1.5">
      <input
        ref={input}
        type="file"
        accept={ACCEPT[kind]}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setError(null);
          setProgress(0);
          try {
            onUploaded(await uploadAdFile(file, kind, setProgress));
          } catch (err) {
            setError(err instanceof Error ? err.message : "The upload failed.");
          } finally {
            setProgress(null);
          }
        }}
      />
      <button
        type="button"
        disabled={progress !== null}
        onClick={() => input.current?.click()}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
      >
        <Upload size={14} />
        {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : label}
      </button>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
