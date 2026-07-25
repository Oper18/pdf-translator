const DEEPL_API_URL = process.env.DEEPL_API_URL ?? "https://api.deepl.com/v2/translate";
const BATCH_SIZE = 50;

interface DeepLTranslation {
  detected_source_language: string;
  text: string;
}

interface DeepLResponse {
  translations: DeepLTranslation[];
}

export async function translateTexts(texts: string[], targetLang: string): Promise<string[]> {
  const apiKey = process.env.DEEPL_API_KEY;
  if (!apiKey) {
    throw new Error("DEEPL_API_KEY is not configured on the server.");
  }

  const results: string[] = [];

  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);

    const response = await fetch(DEEPL_API_URL, {
      method: "POST",
      headers: {
        Authorization: `DeepL-Auth-Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: batch,
        target_lang: targetLang,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`DeepL API error (${response.status}): ${errorBody}`);
    }

    const data = (await response.json()) as DeepLResponse;
    results.push(...data.translations.map((t) => t.text));
  }

  return results;
}
