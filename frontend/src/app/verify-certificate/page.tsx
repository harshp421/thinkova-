"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

function Verification() {
  const id = useSearchParams().get("id");
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    fetch("/api/certification/verify?" + new URLSearchParams({ id }), { signal: controller.signal, cache: "no-store" })
      .then(response => {
        setResult(response.ok ? "This certificate was issued by Thinkova and is valid." :
          response.status === 404 ? "This certificate could not be verified." : "Verification temporarily unavailable.");
      })
      .catch(() => { if (!controller.signal.aborted) setResult("Verification temporarily unavailable."); });
    return () => controller.abort();
  }, [id]);
  return <main className="mx-auto max-w-xl px-6 py-20"><h1 className="text-3xl font-semibold">Verify a Thinkova certificate</h1>
    {id && <p className="mt-4 break-all">{id}</p>}<p role="status" className="mt-2">{id ? result || "Checking certificate…" : "Open the verification link for the certificate you want to check."}</p>
  </main>;
}
export default function Page() {
  return <Suspense><Verification /></Suspense>;
}
