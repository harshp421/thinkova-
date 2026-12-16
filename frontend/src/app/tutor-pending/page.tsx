import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { Logo } from "@/components/ui/Logo";

export default function TutorPendingPage() {
  return <main id="main" className="grid min-h-screen place-items-center bg-[#111217] p-6">
    <div className="w-full max-w-md space-y-8">
      <Logo />
      <section className="space-y-5 rounded-3xl bg-[#f5f4ef] p-8 text-stone-900">
        <ShieldCheck className="text-orange-600" size={36} />
        <h1 className="text-3xl font-semibold tracking-tight">Tutor application received</h1>
        <p className="text-stone-600">A ThinkOva administrator will verify your profile. Once approved, you can sign in to see your assigned classes and recordings.</p>
        <Link className="inline-block font-semibold underline" href="/login-tutor">Tutor sign-in</Link>
      </section>
    </div>
  </main>;
}
