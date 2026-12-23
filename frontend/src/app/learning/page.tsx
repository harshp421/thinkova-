"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";

export default function LearningRedirectPage() {
  const router = useRouter();
  const { user, activeStudent, isLoading: authLoading, sessionError, retrySession } = useAuth();

  useEffect(() => {
    if (!authLoading && !sessionError) {
      if (!user) {
        router.replace("/login?redirectTo=/learning");
      } else if (activeStudent?.id) {
        router.replace(`/learning/${activeStudent.id}`);
      } else {
        router.replace("/who-is-learning");
      }
    }
  }, [authLoading, user, activeStudent, router, sessionError]);

  return (
    <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F4F3EE]">
      {sessionError ? <div className="space-y-4 text-center" role="alert">
        <p>Your learning session could not be checked.</p>
        <button type="button" className="underline" onClick={() => void retrySession()}>Try again</button>
      </div> : <LoadingSessionOverlay isOpen={true} />}
    </div>
  );
}

