import { setTimeout as delay } from "node:timers/promises";

/** Waits for scans, lookups and imports to finish. */
export async function settled(one: (sql: string) => unknown) {
  while (
    one(
      "SELECT id FROM jobs WHERE status IN ('queued','running') UNION ALL SELECT id FROM files WHERE status IN ('queued','importing')",
    )
  )
    await delay(20);
}
