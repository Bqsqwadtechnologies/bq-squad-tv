import { z } from "zod";

/**
 * Cast tagging: a producer tags the real people who appear in a title, with their real
 * name, the character they play and an optional photo. Viewers can then find the title
 * by searching the actor's real name or the character's name.
 */
export type CastMember = {
  /** The actor's or actress's real name. */
  actorName: string;
  /** The character they play in this title. */
  characterName: string;
  /** Photo uploaded through /api/public/v1/uploads/poster, or null. */
  photoUrl: string | null;
};

export const MAX_CAST_MEMBERS = 50;

/** Only photos saved through BQ SQWAD's own photo upload are accepted. */
export function isCastPhotoUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      /^\/api\/public\/v1\/posters\/[A-Za-z0-9_.-]+$/.test(url.pathname) &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export const castMemberSchema = z.object({
  actorName: z.string().trim().min(2, "Enter the actor's real name (at least 2 letters).").max(100),
  characterName: z.string().trim().max(100).default(""),
  photoUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => value === "" || isCastPhotoUrl(value), {
      message: "Upload the actor's photo with the photo button.",
    })
    .nullable()
    .optional()
    .transform((value) => (value ? value : null)),
});

export const castMembersSchema = z
  .array(castMemberSchema)
  .max(MAX_CAST_MEMBERS, "You can tag up to 50 people.")
  .default([]);

function clean(value: unknown, max = 100): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
}

/**
 * Reads cast from a stored title. New titles store `castMembers`; older titles stored
 * `cast` as a list of names (uploads) or `{ name, role }` (series).
 */
export function normalizeCastMembers(
  asset: Record<string, unknown> | null | undefined,
): CastMember[] {
  if (!asset) return [];
  const out: CastMember[] = [];
  const seen = new Set<string>();
  const push = (actorName: string, characterName: string, photoUrl: string | null) => {
    if (actorName.length < 2) return;
    const key = actorName.toLowerCase() + "|" + characterName.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ actorName, characterName, photoUrl });
  };
  const structured = asset["castMembers"];
  if (Array.isArray(structured)) {
    for (const row of structured) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const photo = clean(r["photoUrl"], 2048);
      push(
        clean(r["actorName"]),
        clean(r["characterName"]),
        photo && isCastPhotoUrl(photo) ? photo : null,
      );
    }
  }
  if (out.length === 0) {
    const legacy = asset["cast"];
    if (Array.isArray(legacy)) {
      for (const row of legacy) {
        if (typeof row === "string") push(clean(row), "", null);
        else if (row && typeof row === "object") {
          const r = row as Record<string, unknown>;
          push(clean(r["name"] ?? r["actorName"]), clean(r["role"] ?? r["characterName"]), null);
        }
      }
    } else if (typeof legacy === "string") {
      for (const name of legacy.split(",")) push(clean(name), "", null);
    }
  }
  return out.slice(0, MAX_CAST_MEMBERS);
}

/** Plain actor names, kept in the old `cast` field so older screens still work. */
export function castNames(members: CastMember[]): string[] {
  return members.map((m) => m.actorName);
}

function fold(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Cast members whose real name or character name matches the search text. */
export function matchCast(members: CastMember[], query: string): CastMember[] {
  const q = fold(query);
  if (q.length < 2) return [];
  return members.filter(
    (m) => fold(m.actorName).includes(q) || (m.characterName && fold(m.characterName).includes(q)),
  );
}
