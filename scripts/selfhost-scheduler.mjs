// The scheduled jobs of a self-hosted install, which Vercel's cron runs on
// Vercel (vercel.json): email retries every five minutes; retention,
// webhook retries and the backup check once a day. Run by the "scheduler"
// service in docker-compose.selfhost.yml. Uses CRON_SECRET when it is set;
// without it the jobs still run, rate limited, as an anonymous caller.
const base = process.env.SCHEDULER_TARGET ?? "http://app:3000";
const secret = process.env.CRON_SECRET;
const MINUTE = 60_000;
const jobs = [
  { everyMs: 5 * MINUTE, path: "/api/internal/email" },
  { everyMs: 24 * 60 * MINUTE, path: "/api/internal/retention" },
  { everyMs: 24 * 60 * MINUTE, path: "/api/internal/webhooks" },
  { everyMs: 24 * 60 * MINUTE, path: "/api/internal/backup" },
];

async function run(job) {
  try {
    const response = await fetch(`${base}${job.path}`, {
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
      signal: AbortSignal.timeout(5 * MINUTE),
    });

    console.log(`${new Date().toISOString()} ${job.path} ${response.status}`);
  } catch (error) {
    console.error(`${new Date().toISOString()} ${job.path} failed:`, error);
  }
}

for (const job of jobs) {
  // The first run waits a minute, so the app has started.
  setTimeout(() => {
    void run(job);
    setInterval(() => void run(job), job.everyMs);
  }, MINUTE);
}

console.log(`PACTORA scheduler started for ${base}`);
