import type { Store } from "./control.js";
import { models } from "./server.js";

// Project only counters from the authenticated send boundary. A release may
// never reach a provider. Only a correlated usage row establishes a response.
export function usage(db: Store, task: string) {
  const bound =
    !!db.one(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_approval'",
    ) && !!db.one("SELECT 1 FROM provider_approval WHERE task=?", task);
  const subscription = bound
    ? db
        .all(
          `SELECT json_extract(w.model,'$.providerID') || '/' || json_extract(w.model,'$.id') AS selected,
      count(*) releases, count(u.message) observed,
      sum(json_extract(u.tokens,'$.input')) input,
      sum(json_extract(u.tokens,'$.output')) output,
      sum(json_extract(u.tokens,'$.reasoning')) reasoning,
      sum(json_extract(u.tokens,'$.cache.read')) cacheRead,
      sum(json_extract(u.tokens,'$.cache.write')) cacheWrite
     FROM native_sends n JOIN turns t ON t.message=n.message AND t.task=n.task
     JOIN workers w ON w.id=t.worker AND w.task=n.task
     LEFT JOIN native_usage u ON u.message=n.message
     WHERE n.task=? AND w.role IN ('astra','sol') GROUP BY w.role, w.model ORDER BY w.role`,
          task,
        )
        .map(({ selected, ...counters }) => ({
          model: String(selected),
          ...counters,
        }))
    : [];
  const flash = db.one(
    `SELECT max(json_extract(route,'$.model')) selected,count(*) releases,count(usage) observed,
       sum(json_extract(usage,'$.input')) input,
       sum(json_extract(usage,'$.output')) output
     FROM liability WHERE run=?`,
    task,
  )!;
  // Each inspection is bound to a single Flash route for its entire lifetime.
  const { selected, ...counters } = flash;
  return {
    bound,
    subscription,
    flash: { model: selected ?? models.flash, ...counters },
  };
}

// Half-open intervals count reservations, including pods still starting or
// ending. Group equal timestamps so a handover isn't counted twice.
export function resources(db: Store, task: string) {
  return db.one(
    `WITH events AS (
    SELECT admitted at,gb delta FROM leases WHERE task=? AND admitted IS NOT NULL
    UNION ALL
    SELECT released,-gb FROM leases WHERE task=? AND admitted IS NOT NULL AND released IS NOT NULL
  ), levels AS (SELECT sum(sum(delta)) OVER (ORDER BY at) used FROM events GROUP BY at)
  SELECT coalesce(max(used),0) peakGB FROM levels`,
    task,
    task,
  )!.peakGB;
}
