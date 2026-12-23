"use client";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ClipboardList, Download } from "lucide-react";
import type { SubmittedFile } from "@shared/data/learning-tasks";
import s from "./Portfolios.module.css";

async function loadPdf(url: string) {
  // Load the shipped ESM build directly so webpack does not rewrite PDF.js module initialization.
  const moduleUrl = new URL("pdfjs-dist/build/pdf.min.mjs", import.meta.url);
  const pdf: typeof import("pdfjs-dist") = await import(/* webpackIgnore: true */ moduleUrl.href);
  pdf.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  return pdf.getDocument({ url, isEvalSupported: false });
}
const counts = new Map<string, Promise<number>>();
function count(url: string) {
  let result = counts.get(url);
  if (!result) {
    result = loadPdf(url)
      .then(async (task) => {
        try {
          return (await task.promise).numPages;
        } finally {
          await task.destroy();
        }
      })
      .catch((e) => {
        counts.delete(url);
        throw e;
      });
    if (counts.size >= 100) counts.clear();
    counts.set(url, result);
  }
  return result;
}
function pages(n: number) {
  return n + (n === 1 ? " page" : " pages");
}
export function PageCount({ url, fallback }: { url: string; fallback: string }) {
  const [value, set] = useState("");
  useEffect(() => {
    let active = true;
    set("");
    count(url)
      .then((n) => {
        if (active) set(pages(n));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [url]);
  return value || fallback;
}
function Sheet({ doc, num, thumb = false }: { doc: PDFDocumentProxy; num: number; thumb?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true,
      cancel: () => void;
    setError(false);
    const canvas = ref.current!;
    doc
      .getPage(num)
      .then((page) => {
        if (!active) return;
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: Math.min((thumb ? 160 : 1800) / size.width, (thumb ? 210 : 2600) / size.height),
        });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const render = page.render({ canvas, viewport });
        cancel = () => render.cancel();
        return render.promise;
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
      cancel?.();
    };
  }, [doc, num, thumb]);
  return error ? <span>Page unavailable</span> : <canvas ref={ref} aria-label={"Page " + num} />;
}
export function AttachmentViewer({ file, url }: { file: SubmittedFile; url: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [error, fail] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  async function download() {
    setDownloading(true);
    setDownloadError(false);
    try {
      const result = await fetch(url + "&download=1", { cache: "no-store" });
      if (!result.ok || result.headers.get("content-type")?.split(";")[0] !== file.type)
        throw Error("File unavailable");
      const href = URL.createObjectURL(await result.blob());
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = file.name;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(href), 60000);
    } catch {
      setDownloadError(true);
    } finally {
      setDownloading(false);
    }
  }
  const pdf = file.type === "application/pdf";
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    const task = loadPdf(url);
    task
      .then((t) => t.promise)
      .then((d) => {
        if (active) {
          counts.set(url, Promise.resolve(d.numPages));
          setDoc(d);
        }
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
      void task.then((t) => t.destroy()).catch(() => {});
    };
  }, [pdf, url]);
  const total = doc?.numPages || 1;
  return (
    <section className={s.viewer}>
      <div className={s.toolbar}>
        <div className={s.info}>
          <ClipboardList size={20} />
          <div>
            <strong>{file.name}</strong>
            <p>
              Student attachment · {doc && pages(total) + " · "}
              {file.size}
            </p>
          </div>
        </div>
        <div className={s.controls}>
          <select aria-label="Page" value={page} onChange={(e) => setPage(Number(e.target.value))}>
            {Array.from({ length: total }, (_, i) => (
              <option key={i} value={i + 1}>
                Page {i + 1} of {total}
              </option>
            ))}
          </select>{" "}
          ·
          <select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>
            {[50, 75, 100, 125, 150, 200].map((n) => (
              <option key={n} value={n}>
                {n}%
              </option>
            ))}
          </select>
        </div>
        <button className={s.outline} disabled={downloading} onClick={download}>
          {downloading ? "Downloading..." : "Download"} <Download size={16} />
        </button>
        {downloadError && <p role="alert">Could not download this attachment. Try again.</p>}
      </div>
      <div className={s.preview}>
        {doc && (
          <div className={s.thumbs}>
            {Array.from({ length: total }, (_, i) => (
              <button
                aria-label={"Show page " + (i + 1)}
                aria-pressed={page === i + 1}
                key={i}
                onClick={() => setPage(i + 1)}
              >
                {Math.abs(page - i - 1) < 5 ? <Sheet doc={doc} num={i + 1} thumb /> : i + 1}
              </button>
            ))}
          </div>
        )}
        <div className={s.stage} key={page}>
          {error ? (
            <p role="alert">Preview unavailable. Download the attachment to open it.</p>
          ) : (
            <div style={{ width: "min(" + zoom + "%, " + 6.4 * zoom + "px)" }}>
              {doc ? (
                <Sheet doc={doc} num={page} />
              ) : pdf ? (
                "Loading PDF…"
              ) : (
                <img alt={file.name} src={url} onError={() => fail(true)} />
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
