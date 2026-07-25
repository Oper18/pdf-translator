"use client";

import { useState, type FormEvent } from "react";
import { TARGET_LANGUAGES } from "@/lib/languages";
import styles from "./page.module.css";

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [targetLang, setTargetLang] = useState("DE");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [downloadName, setDownloadName] = useState("translated.pdf");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError("Please choose a PDF file first.");
      return;
    }

    setIsLoading(true);
    setError(null);
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);
    }

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("targetLang", targetLang);

      const response = await fetch("/api/translate", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error ?? `Request failed with status ${response.status}`);
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      setDownloadUrl(url);
      setDownloadName(`${file.name.replace(/\.pdf$/i, "")}.${targetLang.toLowerCase()}.pdf`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className={styles.page}>
      <main className={styles.main}>
        <h1>PDF Translator</h1>
        <p>Upload a PDF, choose a target language, and download the translated version.</p>

        <form onSubmit={handleSubmit} className={styles.form}>
          <label className={styles.field}>
            <span>PDF file</span>
            <input
              type="file"
              accept="application/pdf"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </label>

          <label className={styles.field}>
            <span>Target language</span>
            <select value={targetLang} onChange={(event) => setTargetLang(event.target.value)}>
              {TARGET_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          </label>

          <button type="submit" className={styles.submit} disabled={isLoading || !file}>
            {isLoading ? "Translating…" : "Translate PDF"}
          </button>
        </form>

        {error && <p className={styles.error}>{error}</p>}

        {downloadUrl && (
          <a className={styles.download} href={downloadUrl} download={downloadName}>
            Download translated PDF
          </a>
        )}
      </main>
    </div>
  );
}
