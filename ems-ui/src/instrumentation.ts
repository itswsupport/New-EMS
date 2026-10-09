/** Runs once when the Next.js server boots: start the daily e-mail scheduler.
    The import must sit inside the NEXT_RUNTIME check — Next compiles this file
    for the edge runtime as well, and the scheduler pulls in `pg`, which has no
    edge build; the check lets the bundler leave it out there. The scheduler
    itself stays idle unless mail is configured. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startDigestScheduler } = await import("@/lib/digest-scheduler");
    startDigestScheduler();
  }
}
