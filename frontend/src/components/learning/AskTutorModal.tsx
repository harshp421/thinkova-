"use client";

import React, { useState } from "react";
import { Loader2, Send, X } from "lucide-react";
import { TutorQuestion } from "@shared/lib/doubts";

export interface AskTutorModalProps {
  isOpen: boolean;
  onClose: () => void;
  studentId: string;
  courseId?: string;
  onQuestionSubmitted: (item: TutorQuestion) => void;
  lessonTitle?: string;
}

export function AskTutorModal({
  isOpen,
  onClose,
  studentId,
  courseId,
  onQuestionSubmitted,
  lessonTitle,
}: AskTutorModalProps) {
  const [subject,setSubject]=useState("");
  const [askQuestionText, setAskQuestionText] = useState("");
  const [isSubmittingQuestion, setIsSubmittingQuestion] = useState(false);

  const [error, setError] = useState("");
  if (!isOpen) return null;

  const handleSendQuestionToTutor = async () => {
    if (!askQuestionText.trim()) return;
    setError("");
    setIsSubmittingQuestion(true);
    try {
      const res = await fetch("/api/learning/tutor-question", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId,
          courseId,
          lessonTitle,
          subject:subject.trim()||undefined,
          questionText: askQuestionText,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.question) throw new Error(data.error || "Could not save your question.");
      onQuestionSubmitted(data.question);
      setSubject("");
      setAskQuestionText("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Please retry.");
    } finally {
      setIsSubmittingQuestion(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-[540px] max-h-[90dvh] overflow-y-auto rounded-[28px] bg-white p-6 sm:p-7 shadow-2xl border border-[#E3E0D9] space-y-5 animate-scale-in">
        {/* Header with Tutor Avatar */}
        <div className="flex items-start justify-between border-b border-[#E3E0D9] pb-4">
          <div className="flex items-center gap-3.5">
            <div className="size-12 rounded-full bg-[#FFEDE4] border border-[#FF6B2C]/30 text-[#FF6B2C] flex items-center justify-center font-bold text-base shadow-sm">
              ?
            </div>
            <div>
              <h3 className="text-base font-bold text-[#0B0C0F]">
                Ask your tutor
              </h3>
              <p className="text-xs text-[#5A5F6B]">
                Replies appear with your question.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full flex items-center justify-center hover:bg-[#FAF9F5] text-[#5A5F6B] hover:text-[#0B0C0F] transition cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {lessonTitle && <div className="rounded-xl bg-[#FAF9F5] border border-[#E3E0D9] px-3.5 py-2 flex items-center justify-between text-xs">
          <span className="font-semibold text-[#0B0C0F]">Active Lesson:</span>
          <span className="text-[#FF6B2C] font-medium">{lessonTitle}</span>
        </div>}

        <input aria-label="Question title" className="w-full rounded-xl border border-stone-300 px-4 py-3 text-sm" placeholder="Question title (optional)" maxLength={128} value={subject} onChange={e=>setSubject(e.target.value)}/>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#0B0C0F]">
            Your question for your tutor
          </label>
          <textarea
            rows={4}
            maxLength={2000} value={askQuestionText}
            onChange={(e) => setAskQuestionText(e.target.value)}
            placeholder="e.g. In step 2, how do I pass the user's question into the safety check so it doesn't give a generic fallback?"
            className="w-full rounded-2xl border border-[#E3E0D9] bg-white p-4 text-xs sm:text-sm text-[#0B0C0F] placeholder-[#A7ACB8] outline-none focus:border-[#FF6026] transition resize-none leading-relaxed"
          />
        </div>

        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-[#E3E0D9] bg-white px-5 py-2.5 text-xs font-semibold text-[#5A5F6B] hover:text-[#0B0C0F] transition cursor-pointer"
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={isSubmittingQuestion || !askQuestionText.trim()}
            onClick={handleSendQuestionToTutor}
            className="rounded-full bg-[#FF6026] hover:bg-[#E8531C] px-6 py-2.5 text-xs font-semibold text-white shadow-xs transition active:scale-95 cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
          >
            {isSubmittingQuestion ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                <span>Sending...</span>
              </>
            ) : (
              <>
                <span>Submit question</span>
                <Send className="size-3.5" />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

