/** Minimal WebVTT / SRT handling: enough to translate caption text and keep every timing. */
export type Cue = { timing: string; text: string };

const TIMING =
  /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/;

export function parseCaptions(source: string): Cue[] {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = text.split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((line) => line.length > 0);
    const index = lines.findIndex((line) => TIMING.test(line));
    if (index < 0) continue; // header, NOTE, STYLE or REGION blocks
    const match = TIMING.exec(lines[index]!)!;
    const start = match[1]!.replace(",", ".");
    const end = match[2]!.replace(",", ".");
    const settings = match[3]!.trim();
    const body = lines
      .slice(index + 1)
      .join("\n")
      .trim();
    if (!body) continue;
    cues.push({ timing: `${start} --> ${end}${settings ? " " + settings : ""}`, text: body });
  }
  return cues;
}

export function serializeVtt(cues: Cue[]): string {
  return "WEBVTT\n\n" + cues.map((cue) => `${cue.timing}\n${cue.text}`).join("\n\n") + "\n";
}
