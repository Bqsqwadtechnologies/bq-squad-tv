/**
 * Where each watcher's tile sits around the movie in party fullscreen.
 *
 * - The first two people go on the right; the 3rd and 4th on the left; after that they
 *   alternate right, left, so 1 → one side, 4 → two and two, 6 → three and three.
 * - Nobody already on screen moves when someone new joins.
 * - A viewer can move a tile to the other side or up its side; that choice wins.
 */
export type TheaterSide = "left" | "right";

export function defaultSide(index: number): TheaterSide {
  if (index < 2) return "right";
  if (index < 4) return "left";
  return index % 2 === 0 ? "right" : "left";
}

export function arrangeSides(
  ids: string[],
  overrides: Record<string, TheaterSide> = {},
  order: string[] = [],
): { left: string[]; right: string[] } {
  const left: string[] = [];
  const right: string[] = [];
  ids.forEach((id, index) => {
    if ((overrides[id] ?? defaultSide(index)) === "left") left.push(id);
    else right.push(id);
  });
  const rank = (id: string) => {
    const at = order.indexOf(id);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  const sortSide = (list: string[]) =>
    list
      .map((id, i) => ({ id, i }))
      .sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i)
      .map((x) => x.id);
  return { left: sortSide(left), right: sortSide(right) };
}

/** Moves one id a step up within its side (used by the "move up" button). */
export function moveUp(order: string[], sideIds: string[], id: string): string[] {
  const at = sideIds.indexOf(id);
  if (at <= 0) return order.length ? order : sideIds;
  const side = [...sideIds];
  [side[at - 1], side[at]] = [side[at]!, side[at - 1]!];
  const rest = order.filter((x) => !side.includes(x));
  return [...side, ...rest];
}
