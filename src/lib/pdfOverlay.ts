import { createCanvas, type SKRSContext2D, type Canvas } from "@napi-rs/canvas";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import path from "node:path";

// Avoids `require.resolve`, which bundlers can rewrite into a numeric module id instead of
// leaving it alone even for externalized packages.
const pdfjsDir = path.join(process.cwd(), "node_modules", "pdfjs-dist");
const STANDARD_FONT_DATA_URL = `${path.join(pdfjsDir, "standard_fonts")}/`;
const CMAP_URL = `${path.join(pdfjsDir, "cmaps")}/`;

// Rendering the page bitmap at a higher pixel density than the CSS layout (1 CSS px = 1 PDF pt)
// keeps the background crisp once Chromium rasterizes the final PDF.
const RENDER_SCALE = 2;
// Two text items are treated as being on the same visual line only if their baselines are this
// close together, in CSS px (i.e. PDF points).
const LINE_Y_TOLERANCE = 1.5;
// Two same-baseline items are only merged into one line/cell if the horizontal gap between them
// is below this multiple of their font size. Small enough to not bridge table-column gutters or
// multi-column body text, large enough to keep ordinary word spacing together.
const MAX_GAP_FONT_RATIO = 0.9;
// Padding (CSS px) added around a text run's tight glyph box before sampling/painting over it.
const BOX_PADDING = 1.5;
// A pixel counts as "ink" (part of a glyph) if its color distance from the sampled background
// exceeds this threshold (0-441 range for RGB euclidean distance).
const INK_DISTANCE_THRESHOLD = 60;
// Gap (CSS px) kept between a box's widened right edge and whatever sits to its right, so
// translated text that runs long has real room to grow without touching the next element.
const NEIGHBOR_GUTTER = 2;
// Fallback right margin (CSS px) when a box has no right-hand neighbor on the page.
const PAGE_RIGHT_MARGIN = 8;
// Hard cap on how far a box may grow rightward, expressed as a multiple of its own font size,
// so short labels can grow a lot in absolute terms while larger headings don't run unchecked
// into artwork that isn't tracked as a "neighbor".
const GROWTH_CAP_FONT_MULTIPLIER = 6;

interface CanvasAndContext {
  canvas: Canvas;
  context: SKRSContext2D;
}

class NodeCanvasFactory {
  create(width: number, height: number): CanvasAndContext {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    return { canvas, context };
  }
  reset(canvasAndContext: CanvasAndContext, width: number, height: number) {
    canvasAndContext.canvas.width = width;
    canvasAndContext.canvas.height = height;
  }
  destroy(canvasAndContext: CanvasAndContext) {
    canvasAndContext.canvas.width = 0;
    canvasAndContext.canvas.height = 0;
  }
}

interface PositionedItem {
  str: string;
  left: number;
  baseline: number;
  top: number;
  width: number;
  height: number;
  fontName: string;
}

export interface OverlayResult {
  pageHtmls: string[];
  lines: string[];
  pageWidth: number;
  pageHeight: number;
}

export async function buildOverlayPages(buffer: Buffer): Promise<OverlayResult> {
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    cMapUrl: CMAP_URL,
    cMapPacked: true,
  });
  const doc = await loadingTask.promise;

  const canvasFactory = new NodeCanvasFactory();
  const lines: string[] = [];
  const pageHtmls: string[] = [];
  let pageWidth = 0;
  let pageHeight = 0;

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const viewport1 = page.getViewport({ scale: 1 });
      const viewportHi = page.getViewport({ scale: RENDER_SCALE });

      if (pageNum === 1) {
        pageWidth = viewport1.width;
        pageHeight = viewport1.height;
      }

      const canvasAndContext = canvasFactory.create(viewportHi.width, viewportHi.height);
      // pdf.js's documented Node.js render pattern (DOM-shaped context + a canvasFactory) isn't
      // fully reflected in its published types, which assume a browser Canvas2D context.
      await page.render({
        canvasContext: canvasAndContext.context,
        viewport: viewportHi,
        canvasFactory,
      } as unknown as Parameters<typeof page.render>[0]).promise;

      const fontStyles = await collectFontStyles(page);
      const textContent = await page.getTextContent();

      const items: PositionedItem[] = [];
      for (const raw of textContent.items as Array<{
        str: string;
        transform: number[];
        width: number;
        fontName: string;
      }>) {
        if (!raw.str || !raw.str.trim()) continue;
        const combined = pdfjsLib.Util.transform(viewport1.transform, raw.transform);
        const fontHeight = Math.hypot(combined[2], combined[3]);
        if (fontHeight <= 0) continue;
        const baseline = combined[5];
        items.push({
          str: raw.str,
          left: combined[4],
          baseline,
          top: baseline - fontHeight * 0.88,
          width: raw.width,
          height: fontHeight,
          fontName: raw.fontName,
        });
      }

      items.sort((a, b) => a.baseline - b.baseline || a.left - b.left);

      const lineGroups: PositionedItem[][] = [];
      for (const item of items) {
        let target: PositionedItem[] | null = null;
        for (const group of lineGroups) {
          const last = group[group.length - 1];
          if (Math.abs(last.baseline - item.baseline) > LINE_Y_TOLERANCE) continue;
          const gap = item.left - (last.left + last.width);
          const maxGap = Math.max(last.height, item.height) * MAX_GAP_FONT_RATIO;
          if (gap >= -2 && gap <= maxGap) {
            target = group;
            break;
          }
        }
        if (target) {
          target.push(item);
        } else {
          lineGroups.push([item]);
        }
      }

      const canvas = canvasAndContext.canvas;
      const ctx = canvasAndContext.context;
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

      interface LineBox {
        text: string;
        left: number;
        top: number;
        right: number;
        bottom: number;
        fontSize: number;
        fontWeight: number;
        fg: string;
      }

      const boxes: LineBox[] = [];

      for (const group of lineGroups) {
        group.sort((a, b) => a.left - b.left);
        const text = group
          .map((g) => g.str)
          .join("")
          .replace(/\s+/g, " ")
          .trim();
        if (!text) continue;

        const left = Math.min(...group.map((g) => g.left));
        const right = Math.max(...group.map((g) => g.left + g.width));
        const top = Math.min(...group.map((g) => g.top));
        const bottom = Math.max(...group.map((g) => g.top + g.height));
        const fontSize = Math.max(...group.map((g) => g.height));

        const hx0 = clamp(Math.floor((left - BOX_PADDING) * RENDER_SCALE), 0, canvas.width);
        const hy0 = clamp(Math.floor((top - BOX_PADDING) * RENDER_SCALE), 0, canvas.height);
        const hx1 = clamp(Math.ceil((right + BOX_PADDING) * RENDER_SCALE), 0, canvas.width);
        const hy1 = clamp(Math.ceil((bottom + BOX_PADDING) * RENDER_SCALE), 0, canvas.height);
        if (hx1 <= hx0 || hy1 <= hy0) continue;

        const { bg, fg } = sampleColors(imageData, hx0, hy0, hx1, hy1);

        ctx.fillStyle = bg;
        ctx.fillRect(hx0, hy0, hx1 - hx0, hy1 - hy0);

        const style = fontStyles.get(group[0].fontName);
        const fontWeight = style?.bold ? 700 : 400;

        boxes.push({ text, left, top, right, bottom, fontSize, fontWeight, fg });
      }

      // Translated text is rarely the same length as the source. Give each box room to grow
      // rightward — up to whatever sits next to it on the same visual row — instead of locking
      // it to the original (often very tight) glyph width.
      const lineDivs: string[] = [];
      for (const box of boxes) {
        let availableRight = viewport1.width - PAGE_RIGHT_MARGIN;
        for (const other of boxes) {
          if (other === box) continue;
          if (other.left <= box.right) continue;
          const verticalOverlap = other.bottom > box.top && other.top < box.bottom;
          if (!verticalOverlap) continue;
          availableRight = Math.min(availableRight, other.left - NEIGHBOR_GUTTER);
        }

        // Neighboring text boxes are a reliable "don't grow past this" signal, but there's often
        // no text box between a line and a photo, icon, or other graphic sitting to its right —
        // nothing would otherwise stop growth from running straight into that artwork. Capping
        // growth to a modest multiple of the font size keeps it plausible either way.
        const boxWidth = Math.max(box.right - box.left, 1);
        const boxHeight = Math.max(box.bottom - box.top, 1);
        const growthCap = box.left + boxWidth + box.fontSize * GROWTH_CAP_FONT_MULTIPLIER;
        const width = Math.max(boxWidth, Math.min(availableRight, growthCap) - box.left, 1);

        const index = lines.length;
        lines.push(box.text);

        lineDivs.push(
          `<div class="ov" data-i="${index}" style="position:absolute; left:${box.left.toFixed(2)}pt; top:${box.top.toFixed(2)}pt; width:${width.toFixed(2)}pt; height:${boxHeight.toFixed(2)}pt; font-size:${box.fontSize.toFixed(2)}pt; line-height:${(box.fontSize * 1.05).toFixed(2)}pt; font-weight:${box.fontWeight}; color:${box.fg}; font-family: Arial, 'Helvetica Neue', sans-serif; white-space:nowrap; overflow:visible;"> </div>`,
        );
      }

      const pngBuffer = canvas.toBuffer("image/png");
      const dataUrl = `data:image/png;base64,${pngBuffer.toString("base64")}`;

      pageHtmls.push(
        `<section class="pdf-page" style="position:relative; width:${viewport1.width.toFixed(2)}pt; height:${viewport1.height.toFixed(2)}pt; overflow:hidden;">` +
          `<img src="${dataUrl}" style="position:absolute; top:0; left:0; width:100%; height:100%; display:block;" />` +
          lineDivs.join("\n") +
          `</section>`,
      );
    }
  } finally {
    await doc.destroy();
  }

  return { pageHtmls, lines, pageWidth, pageHeight };
}

interface FontStyle {
  bold: boolean;
}

interface PageLike {
  getTextContent: () => Promise<{ items: unknown[] }>;
  commonObjs: { get: (name: string) => unknown };
}

async function collectFontStyles(page: PageLike): Promise<Map<string, FontStyle>> {
  const styles = new Map<string, FontStyle>();
  const textContent = await page.getTextContent();
  const seen = new Set<string>();
  for (const item of textContent.items as Array<{ fontName?: string }>) {
    const fontName = item.fontName;
    if (!fontName || seen.has(fontName)) continue;
    seen.add(fontName);
    try {
      const fontObj = page.commonObjs.get(fontName) as { name?: string } | undefined;
      const name = fontObj?.name ?? "";
      const bold = /bold|black|heavy|demi|semibold|-bd\b|bdcn/i.test(name);
      styles.set(fontName, { bold });
    } catch {
      styles.set(fontName, { bold: false });
    }
  }
  return styles;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

interface RgbImageData {
  data: Uint8ClampedArray;
  width: number;
}

function sampleColors(imageData: RgbImageData, x0: number, y0: number, x1: number, y1: number) {
  const { data, width } = imageData;
  const bgSamples: number[][] = [];
  for (let x = x0; x < x1; x++) {
    bgSamples.push(getPixel(data, width, x, y0));
    bgSamples.push(getPixel(data, width, x, y1 - 1));
  }
  for (let y = y0; y < y1; y++) {
    bgSamples.push(getPixel(data, width, x0, y));
    bgSamples.push(getPixel(data, width, x1 - 1, y));
  }
  const bg = medianColor(bgSamples);

  const inkSamples: number[][] = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const px = getPixel(data, width, x, y);
      if (colorDistance(px, bg) > INK_DISTANCE_THRESHOLD) inkSamples.push(px);
    }
  }
  const fg = inkSamples.length > 0 ? medianColor(inkSamples) : contrastColor(bg);

  return { bg: rgbToCss(bg), fg: rgbToCss(fg) };
}

function getPixel(data: Uint8ClampedArray, width: number, x: number, y: number): number[] {
  const i = (y * width + x) * 4;
  return [data[i], data[i + 1], data[i + 2]];
}

function medianColor(samples: number[][]): number[] {
  if (samples.length === 0) return [255, 255, 255];
  const r = samples.map((s) => s[0]).sort((a, b) => a - b);
  const g = samples.map((s) => s[1]).sort((a, b) => a - b);
  const b = samples.map((s) => s[2]).sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  return [r[mid], g[mid], b[mid]];
}

function colorDistance(a: number[], b: number[]): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

function contrastColor(bg: number[]): number[] {
  const luminance = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
  return luminance > 140 ? [0, 0, 0] : [255, 255, 255];
}

function rgbToCss([r, g, b]: number[]): string {
  return `rgb(${r}, ${g}, ${b})`;
}
