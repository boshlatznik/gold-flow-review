/** @param {unknown} day */
function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [year, month, date] = day.split('-').map(Number);
  if (year === 0) return false;
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, date);
  parsed.setUTCHours(0, 0, 0, 0);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === date;
}

/**
 * Read-only LOGIX diagnostic. This function never changes a plan or chooses a
 * winning assignment. Feed it a snapshot of truck_assignments for ONE plant.
 * Do not use its output as proof that a delivery was loaded or dispatched.
 *
 * @param {Iterable<{deliveryId: string, day: string, deviceId: string}>} assignments
 * @returns {Array<{deliveryId: string, assignments: Array<{day: string, deviceId: string}>}>}
 */
export function crossDayAssignmentConflicts(assignments) {
  /** @type {Map<string, Map<string, {day: string, deviceId: string}>>} */
  const byDelivery = new Map();
  for (const item of assignments) {
    if (!item || typeof item.deliveryId !== 'string' || !item.deliveryId.trim() || item.deliveryId !== item.deliveryId.trim() ||
        !validDay(item.day) ||
        typeof item.deviceId !== 'string' || !item.deviceId.trim() || item.deviceId !== item.deviceId.trim()) {
      throw new TypeError('Expected a nonempty deliveryId, valid ISO day and deviceId for each row');
    }
    const id = item.deliveryId;
    let rows = byDelivery.get(id);
    if (!rows) {
      rows = new Map();
      byDelivery.set(id, rows);
    }
    const key = JSON.stringify([item.day, item.deviceId]);
    rows.set(key, { day: item.day, deviceId: item.deviceId });
  }
  return [...byDelivery.entries()]
    .map(([deliveryId, rows]) => ({
      deliveryId,
      assignments: [...rows.values()].sort((a, b) => a.day.localeCompare(b.day) || a.deviceId.localeCompare(b.deviceId)),
    }))
    .filter(({ assignments }) => new Set(assignments.map((r) => r.day)).size > 1)
    .sort((a, b) => a.deliveryId.localeCompare(b.deliveryId));
}

