import { expect, it, vi } from "vitest";
import { announceClassCompletion, onClassCompletion } from "../frontend/src/lib/class-completion-events";

it("asks both dashboard listeners to refresh after completion", async () => {
  const tutorRefresh = vi.fn();
  const learnerRefresh = vi.fn();
  const stopTutor = onClassCompletion(tutorRefresh);
  const stopLearner = onClassCompletion(learnerRefresh);

  try {
    expect(tutorRefresh).not.toHaveBeenCalled();
    expect(learnerRefresh).not.toHaveBeenCalled();

    announceClassCompletion();

    await vi.waitFor(() => {
      expect(tutorRefresh).toHaveBeenCalledTimes(1);
      expect(learnerRefresh).toHaveBeenCalledTimes(1);
    });

    stopTutor();
    announceClassCompletion();

    await vi.waitFor(() => expect(learnerRefresh).toHaveBeenCalledTimes(2));
    expect(tutorRefresh).toHaveBeenCalledTimes(1);
  } finally {
    stopTutor();
    stopLearner();
  }
});
