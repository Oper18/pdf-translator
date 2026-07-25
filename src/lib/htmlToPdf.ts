import puppeteer from "puppeteer";

// Translated text can be longer or shorter than the source it replaces. Before printing, shrink
// each overlay box's font down to this fraction of its original size to try to keep it on one
// line; if it still doesn't fit, let it wrap instead of clipping.
const MIN_FONT_SCALE = 0.55;
const FONT_STEP = 0.05;

export async function htmlToPdfBuffer(
  html: string,
  pageWidthPt: number,
  pageHeightPt: number,
): Promise<Buffer> {
  const browser = await puppeteer.launch({
    headless: true,
    // --disable-dev-shm-usage avoids Chromium crashing in containers where /dev/shm is small.
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "load" });

    await page.evaluate(
      (minScale: number, step: number) => {
        const elements = document.querySelectorAll<HTMLElement>(".ov");
        elements.forEach((el) => {
          const maxWidth = el.getBoundingClientRect().width;
          const originalFontSize = parseFloat(el.style.fontSize);
          let fontSize = originalFontSize;

          while (
            el.scrollWidth > maxWidth + 0.5 &&
            fontSize > originalFontSize * minScale
          ) {
            fontSize -= originalFontSize * step;
            el.style.fontSize = `${fontSize}pt`;
            el.style.lineHeight = `${fontSize * 1.05}pt`;
          }

          if (el.scrollWidth > maxWidth + 0.5) {
            el.style.whiteSpace = "normal";
          }
        });
      },
      MIN_FONT_SCALE,
      FONT_STEP,
    );

    // Puppeteer's page.pdf() only accepts px/in/cm/mm for width/height, not pt.
    const pdf = await page.pdf({
      width: `${(pageWidthPt / 72).toFixed(4)}in`,
      height: `${(pageHeightPt / 72).toFixed(4)}in`,
      printBackground: true,
      margin: { top: "0in", bottom: "0in", left: "0in", right: "0in" },
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}
