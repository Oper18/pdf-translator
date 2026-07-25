import { NextRequest, NextResponse } from "next/server";
import { buildOverlayPages } from "@/lib/pdfOverlay";
import { translateTexts } from "@/lib/deepl";
import { applyTranslations } from "@/lib/applyTranslations";
import { htmlToPdfBuffer } from "@/lib/htmlToPdf";

export const runtime = "nodejs";
export const maxDuration = 300;

// Matches strings that contain no letters at all (pure numbers, punctuation, symbols like "3+",
// "40", "APL" icons rendered as glyphs, etc.) — not worth spending translation calls on.
const HAS_LETTERS = /\p{L}/u;

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");
    const targetLang = formData.get("targetLang");

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No PDF file was uploaded." }, { status: 400 });
    }
    if (typeof targetLang !== "string" || targetLang.trim() === "") {
      return NextResponse.json({ error: "No target language was specified." }, { status: 400 });
    }
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ error: "Uploaded file must be a PDF." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const { pageHtmls, lines, pageWidth, pageHeight } = await buildOverlayPages(buffer);

    if (lines.length === 0) {
      return NextResponse.json(
        { error: "No extractable text was found in the PDF." },
        { status: 422 },
      );
    }

    const uniqueTranslatable = Array.from(new Set(lines.filter((line) => HAS_LETTERS.test(line))));
    const translatedUnique =
      uniqueTranslatable.length > 0 ? await translateTexts(uniqueTranslatable, targetLang) : [];
    const translationByText = new Map(
      uniqueTranslatable.map((text, i) => [text, translatedUnique[i]]),
    );
    const translations = lines.map((line) => translationByText.get(line) ?? line);

    const combinedHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { margin: 0; font-family: Arial, "Helvetica Neue", sans-serif; }
  .pdf-page { page-break-after: always; }
  .pdf-page:last-child { page-break-after: auto; }
</style>
</head>
<body>
${pageHtmls.join("\n")}
</body>
</html>`;

    const translatedHtml = applyTranslations(combinedHtml, translations);
    const pdfBuffer = await htmlToPdfBuffer(translatedHtml, pageWidth, pageHeight);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="translated.pdf"',
      },
    });
  } catch (error) {
    console.error("Translation failed:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
