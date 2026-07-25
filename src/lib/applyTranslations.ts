import * as cheerio from "cheerio";

export function applyTranslations(html: string, translations: string[]): string {
  const $ = cheerio.load(html);

  $("[data-i]").each((_, el) => {
    const idxAttr = $(el).attr("data-i");
    if (idxAttr === undefined) return;

    const idx = Number(idxAttr);
    const translated = translations[idx];
    if (translated !== undefined) {
      $(el).text(translated);
    }
  });

  return $.html();
}
