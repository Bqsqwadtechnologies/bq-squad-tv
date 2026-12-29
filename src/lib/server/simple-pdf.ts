/**
 * Minimal text-only PDF writer (A4, Helvetica). Used for signed producer agreements so
 * the download needs no extra library. Supports headings, paragraphs and automatic pages.
 */

export type PdfBlock =
  | { kind: "title"; text: string }
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "small"; text: string }
  | { kind: "space" };

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 56;

const STYLES = {
  title: { font: "F2", size: 16, leading: 22 },
  heading: { font: "F2", size: 11.5, leading: 17 },
  paragraph: { font: "F1", size: 10, leading: 14 },
  small: { font: "F1", size: 8.5, leading: 12 },
} as const;

/** Approximate Helvetica width (in em units) good enough for wrapping. */
function charWidth(ch: string): number {
  if ("il.,:;'|!".includes(ch)) return 0.28;
  if ("ftrIj ()[]".includes(ch)) return 0.33;
  if ("mwMW".includes(ch)) return 0.85;
  if (ch >= "A" && ch <= "Z") return 0.68;
  if (ch >= "0" && ch <= "9") return 0.56;
  return 0.52;
}

function textWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += charWidth(ch);
  return w * size;
}

/** Keep only characters the standard PDF font can show, replacing common Unicode ones. */
export function toPdfSafe(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u20A6/g, "NGN ")
    .replace(/[^\x20-\x7E\n]/g, "?");
}

function escapePdf(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrap(text: string, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const rawLine of text.split("\n")) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size) <= maxWidth || !line) {
        line = next;
      } else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function buildPdf(blocks: PdfBlock[], footer?: string): Uint8Array {
  const pages: string[][] = [[]];
  let y = PAGE_H - MARGIN;
  const maxWidth = PAGE_W - MARGIN * 2;

  const newPage = () => {
    pages.push([]);
    y = PAGE_H - MARGIN;
  };

  for (const block of blocks) {
    if (block.kind === "space") {
      y -= 8;
      continue;
    }
    const style = STYLES[block.kind];
    if (block.kind === "heading" && y - style.leading * 3 < MARGIN) newPage();
    else if (block.kind === "heading") y -= 6;
    for (const line of wrap(toPdfSafe(block.text), style.size, maxWidth)) {
      if (y - style.leading < MARGIN) newPage();
      y -= style.leading;
      pages[pages.length - 1]!.push(
        `BT /${style.font} ${style.size} Tf ${MARGIN} ${y.toFixed(1)} Td (${escapePdf(line)}) Tj ET`,
      );
    }
    if (block.kind === "paragraph") y -= 4;
  }

  const total = pages.length;
  const objects: string[] = [];
  // 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, then page/content pairs.
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  const kids: string[] = [];
  pages.forEach((ops, index) => {
    const pageObj = 5 + index * 2;
    const contentObj = pageObj + 1;
    kids.push(`${pageObj} 0 R`);
    const footerText = toPdfSafe(`${footer ? footer + "  |  " : ""}Page ${index + 1} of ${total}`);
    const stream = [...ops, `BT /F1 7.5 Tf ${MARGIN} 28 Td (${escapePdf(footerText)}) Tj ET`].join(
      "\n",
    );
    objects[pageObj] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObj} 0 R >>`;
    objects[contentObj] =
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });
  objects[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${total} >>`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(out, "latin1");
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
