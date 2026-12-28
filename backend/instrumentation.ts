/**
 * Next.js Server Lifecycle Instrumentation Hook
 * Executes once when the Node.js server starts up.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NODE_ENV === "development") {
      const { provisionDevAccounts } = await import("./lib/provision-dev-accounts.mjs");
      try {
        const accounts = await provisionDevAccounts();
        if (accounts.length) console.info("[Development accounts] Ready:", accounts.join(", "));
      } catch (error) {
        // Do not prevent unrelated local development when MongoDB has not been configured yet.
        console.warn("[Development accounts] Provisioning unavailable. Check the development database configuration and restart.",
          error instanceof Error ? error.name : "UnknownError");
      }
    }
    const multiReplica = process.env.THINKOVA_MULTI_REPLICA === "true";
    const inlineRecording = process.env.ENABLE_RECORDING_WORKER === "true" ||
      (process.env.NODE_ENV === "development" && process.env.ENABLE_RECORDING_WORKER !== "false");
    if (!multiReplica && inlineRecording) {
      const { startRecordingWorker } = await import("./recordings/source-worker");
      startRecordingWorker();
    }
    if (process.env.LEARNING_DATABASE_URL && process.env.LEARNING_PROJECTION_ENABLED === "true") {
      const { startLearningProjectionWorker } = await import("./learning/projection");
      startLearningProjectionWorker();
    }
    if (process.env.ENABLE_SIGNUP_EMAIL_RETRIES === "true") {
      const { startSignupRetries } = await import("./notifications/signup-retry");
      await startSignupRetries();
    }
    const shouldAutoStart = !multiReplica && (
      process.env.ENABLE_INTERNAL_CRON === "true" ||
      (process.env.NODE_ENV === "development" && process.env.ENABLE_INTERNAL_CRON !== "false")
    );

    if (shouldAutoStart) {
      const { initScheduler } = await import("./cron/scheduler");
      initScheduler(true);
    }
  }
}

