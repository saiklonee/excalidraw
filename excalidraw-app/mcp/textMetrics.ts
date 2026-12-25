import type { TextMetricsProvider } from "@excalidraw/element";

import {
  COMIC_SHANNS_WIDTHS,
  EXCALIFONT_WIDTHS,
  NUNITO_WIDTHS,
} from "./fontWidths";

const toMap = (runs: readonly (readonly number[])[]) =>
  new Map(
    runs.flatMap(([first, ...widths]) =>
      widths.map((width, index) => [first + index, width] as const),
    ),
  );

const EXCALIFONT = toMap(EXCALIFONT_WIDTHS);
const NUNITO = toMap(NUNITO_WIDTHS);
const COMIC_SHANNS = toMap(COMIC_SHANNS_WIDTHS);

const getWidths = (family: string) => {
  if (/^(Excalifont|Virgil)/.test(family)) {
    return EXCALIFONT;
  }
  return /^(Comic Shanns|Cascadia)/.test(family) ? COMIC_SHANNS : NUNITO;
};

const COMBINING = /^\p{M}|\u200d$/u;
const WIDE =
  /^[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uff60]$/u;

const getFallbackWidth = (char: string) => {
  if (COMBINING.test(char)) {
    return 0;
  }
  return WIDE.test(char) ? 1000 : 600;
};

/** Close to what a browser measures, without a canvas. */
export const textMetrics: TextMetricsProvider = {
  getLineWidth: (text, fontString) => {
    const [, fontSize, family] = /^([\d.]+)px (.*)$/.exec(fontString) ?? [];
    const widths = getWidths(family ?? "");
    let width = 0;
    for (const char of text) {
      width += widths.get(char.codePointAt(0)!) ?? getFallbackWidth(char);
    }
    return (width * Number(fontSize ?? 20)) / 1000;
  },
};
