"use client";
import { useEffect, useState } from "react";
import type { Content } from "@shared/lib/course-builder";
export function CourseRelease({ course, student }: { course: string; student: string }) {
  const [data, set] = useState<Content>();
  const url = "/api/learning/builder?" + new URLSearchParams({ course, student });
  useEffect(() => {
    const c = new AbortController();
    fetch(url, { signal: c.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => {
        if (!c.signal.aborted) set(v);
      })
      .catch(() => {});
    return () => c.abort();
  }, [url]);
  if (!data) return null;
  async function submit(body: object) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const a = await r.json();
    if (!r.ok) throw Error(a.error || "Unable to save progress.");
    return a;
  }
  return (
    <section className="mb-6 rounded-3xl bg-white p-6">
      <h2 className="text-2xl">{data.title}</h2>
      {data.levels.map((l, i) => (
        <details className="mt-3 rounded-xl border p-4" key={i}>
          <summary className="cursor-pointer font-semibold">
            Level {i + 1} · {l.title}
          </summary>
          {l.lessons.map((x, j) => (
            <article key={j} className="my-4">
              <b>
                {x.title} · {x.minutes} min
              </b>
              <p>{x.description}</p>
              {x.video && (
                <video controls preload="none" aria-label={x.recording} src={url + "&asset=" + x.video.id} />
              )}
              {x.materials.map((a) => (
                <a className="block underline" key={a.id} href={url + "&asset=" + a.id} download={a.name}>
                  {a.name}
                </a>
              ))}
              <button
                className="my-2 underline"
                onClick={async (e) => {
                  const b = e.currentTarget;
                  try {
                    await submit({ index: i, lesson: j });
                    b.textContent = "Completed";
                  } catch {
                    b.textContent = "Retry completion";
                  }
                }}
              >
                Mark lesson complete
              </button>
            </article>
          ))}
          {l.tasks.map((t, n) => (
            <div className="my-3 bg-orange-50 p-4" key={n}>
              <b>
                {t.title} · {t.format}
              </b>
              <p>{t.instructions}</p>
            </div>
          ))}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget,
                f = new FormData(form),
                out = form.querySelector("output")!;
              try {
                const a = await submit({
                  index: i,
                  answers: l.questions.map((_, j) => Number(f.get(String(j)))),
                });
                out.textContent = a.results
                  .map(
                    (v: { right: boolean; explanation: string }, n: number) =>
                      n + 1 + ". " + (v.right ? "Correct" : "Incorrect") + " - " + v.explanation,
                  )
                  .join("\n");
              } catch (e) {
                out.textContent = (e as Error).message;
              }
            }}
          >
            <h3>
              Level test · After {l.opens} lessons · {l.retries || "Unlimited"} retries
            </h3>
            {l.questions.map((q, j) => (
              <fieldset className="my-3" key={j}>
                <legend>
                  {q.prompt} {q.pattern.join(", ")}
                </legend>
                {q.options.map((o, n) => (
                  <label className="mr-4" key={n}>
                    <input type="radio" required name={String(j)} value={n} /> {o}
                  </label>
                ))}
              </fieldset>
            ))}
            <button className="rounded-full bg-orange-600 px-4 py-2 text-white">Submit test</button>
            <output className="block whitespace-pre-line" />
          </form>
        </details>
      ))}
    </section>
  );
}
