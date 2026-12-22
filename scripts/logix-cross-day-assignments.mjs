import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { crossDayAssignmentConflicts } from '../src/lib/mes/rules/cross-day-assignments.mjs';
export { crossDayAssignmentConflicts };

/** Usage: node scripts/logix-cross-day-assignments.mjs < single-plant-snapshot.json */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const snapshot = JSON.parse(readFileSync(0, 'utf8'));
    if (!Array.isArray(snapshot)) throw new TypeError('Expected an array of assignments');
    const conflicts = crossDayAssignmentConflicts(snapshot);
    console.log(JSON.stringify({ conflicts }, null, 2));
    if (conflicts.length) process.exitCode = 1;
  } catch {
    console.error('Expected a single-plant JSON array of assignments with deliveryId, day and deviceId.');
    process.exitCode = 2;
  }
}
