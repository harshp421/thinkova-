/**
 * Next.js Server Lifecycle Instrumentation Hook
 * Executes once when the Node.js server starts up.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.ENABLE_RECORDING_WORKER !== "false") {
      const { startRecordingWorker } = await import("./recordings/source-worker");
      startRecordingWorker();
    }
    if (process.env.ENABLE_SIGNUP_EMAIL_RETRIES === "true") {
      const { startSignupRetries } = await import("./notifications/signup-retry");
      await startSignupRetries();
    }
    const shouldAutoStart =
      process.env.ENABLE_INTERNAL_CRON === "true" ||
      (process.env.NODE_ENV === "development" && process.env.ENABLE_INTERNAL_CRON !== "false");

    if (shouldAutoStart) {
      const { initScheduler } = await import("./cron/scheduler");
      initScheduler(true);
    }
  }
}

