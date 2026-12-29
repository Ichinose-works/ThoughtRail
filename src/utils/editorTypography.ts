// ThoughtRail deliberately uses more # marks for larger headings (D-017).
export const EDITOR_HEADING_SCALES = [1.15, 1.25, 1.38, 1.52, 1.68, 1.85] as const;
export const EDITOR_BOLD_STYLE = { fontWeight: "700", fontSynthesisWeight: "auto" } as const;

export function editorHeadingStyle(level: number) {
  // A little more room above than below keeps a heading with the text it introduces.
  return { ...EDITOR_BOLD_STYLE, paddingTop: ".3em", paddingBottom: ".1em", fontSize: `${EDITOR_HEADING_SCALES[level - 1] ?? 1}em`, lineHeight: "calc(1.65 * var(--editor-line-height-scale, 1))" };
}
