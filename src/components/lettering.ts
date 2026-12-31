export const MAX_NAME = 12;
const TRACKING = 40; // the bevel grows every letter by 14 units per side: keep neighbours apart

/**
 * A name as svg markup, in the same units as dm.svg, so it goes through the logo's own pipeline.
 * null when a character has no glyph. glyphs.json is { char: [advance, path] } at 700 units cap
 * height, made with fontTools from Unbounded 800 (OFL, see app/fonts/); capitals only, no kerning.
 */
export async function lettering(name: string) {
  const glyphs = (await import("./glyphs.json")).default as unknown as Record<string, [number, string]>;
  let x = 0;
  let paths = "";
  for (const char of name.normalize("NFC").toUpperCase()) {
    if (!Object.hasOwn(glyphs, char)) return null;
    const [advance, d] = glyphs[char];
    if (d) paths += `<path transform="translate(${x} 0)" d="${d}"/>`;
    x += advance + TRACKING;
  }
  return paths && `<svg xmlns="http://www.w3.org/2000/svg">${paths}</svg>`;
}
