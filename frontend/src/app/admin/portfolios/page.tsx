import { Portfolios } from "@/components/tutor/Portfolios";
export default function Page() {
  return (
    <main className="min-h-screen bg-[#f4f3ee] p-5 md:p-10">
      <div className="mx-auto max-w-6xl space-y-6">
        <a className="underline" href="/admin/schools">
          Back to schools
        </a>
        <Portfolios admin />
      </div>
    </main>
  );
}
