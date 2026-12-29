import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { highlightMatch } from "./highlight";

describe("highlightMatch", () => {
  const html = (text: string, typed: string) =>
    renderToStaticMarkup(<span>{highlightMatch(text, typed)}</span>);

  it("marks every place the typed letters appear, ignoring case", () => {
    const out = html("Love and Lovers", "lov");
    expect(out.match(/<mark/g)).toHaveLength(2);
    expect(out).toContain(">Lov</mark>");
    expect(out).toContain("text-sky-400");
  });

  it("leaves text alone when nothing is typed or nothing matches", () => {
    expect(html("Hello", "")).toBe("<span>Hello</span>");
    expect(html("Hello", "zz")).toBe("<span>Hello</span>");
  });
});
