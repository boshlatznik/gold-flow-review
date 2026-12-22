import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crossDayAssignmentConflicts } from './logix-cross-day-assignments.mjs';

const row = (deliveryId, day, deviceId) => ({ deliveryId, day, deviceId });

test('flags the same delivery assigned on two days even to the same truck', () => {
  assert.deepEqual(crossDayAssignmentConflicts([
    row('d1', '2026-11-20', 'truck-a'), row('d1', '2026-11-19', 'truck-a'),
  ]), [{ deliveryId: 'd1', assignments: [
    { day: '2026-11-19', deviceId: 'truck-a' }, { day: '2026-11-20', deviceId: 'truck-a' },
  ] }]);
});

test('same-day duplicate input is not a cross-day conflict', () => {
  assert.deepEqual(crossDayAssignmentConflicts([
    row('d1', '2026-11-19', 'truck-a'), row('d1', '2026-11-19', 'truck-a'),
    row('d2', '2026-11-19', 'truck-b'),
  ]), []);
});

test('reports every conflict deterministically without picking a winner', () => {
  const input = [
    row('z', '2026-11-22', 'b'), row('a', '2026-11-21', 'c'),
    row('z', '2026-11-20', 'a'), row('a', '2026-11-19', 'b'),
    row('z', '2026-11-20', 'a'),
  ];
  const result = crossDayAssignmentConflicts(input);
  assert.deepEqual(result.map((x) => x.deliveryId), ['a', 'z']);
  assert.deepEqual(result[1].assignments, [
    { day: '2026-11-20', deviceId: 'a' }, { day: '2026-11-22', deviceId: 'b' },
  ]);
  assert.deepEqual(crossDayAssignmentConflicts([...input].reverse()), result);
});

test('rejects incomplete rows rather than silently hiding a conflict', () => {
  assert.throws(() => crossDayAssignmentConflicts([row('', '2026-11-19', 'truck')]), TypeError);
  assert.throws(() => crossDayAssignmentConflicts([row('d1', '19/11/2026', 'truck')]), TypeError);
  assert.throws(() => crossDayAssignmentConflicts([row('d1', '2026-11-19', '')]), TypeError);
});

test('different trucks on the same day are not reported as cross-day conflicts', () => {
  assert.deepEqual(crossDayAssignmentConflicts([
    row('d1', '2026-11-19', 'truck-a'), row('d1', '2026-11-19', 'truck-b'),
  ]), []);
});

test('cross-day report preserves every distinct truck on each affected day', () => {
  assert.deepEqual(crossDayAssignmentConflicts([
    row('d1', '2026-11-20', 'truck-c'), row('d1', '2026-11-19', 'truck-b'),
    row('d1', '2026-11-19', 'truck-a'), row('d1', '2026-11-20', 'truck-c'),
  ]), [{ deliveryId: 'd1', assignments: [
    { day: '2026-11-19', deviceId: 'truck-a' },
    { day: '2026-11-19', deviceId: 'truck-b' },
    { day: '2026-11-20', deviceId: 'truck-c' },
  ] }]);
});

test('rejects impossible calendar dates and whitespace-padded identifiers', () => {
  for (const day of ['2026-02-29', '2026-13-01', '2026-04-31', '2026-00-01', '0000-01-01']) {
    assert.throws(() => crossDayAssignmentConflicts([row('d1', day, 'truck')]), TypeError);
  }
  for (const id of [' d1', 'd1 ']) {
    assert.throws(() => crossDayAssignmentConflicts([row(id, '2026-11-19', 'truck')]), TypeError);
  }
  assert.throws(() => crossDayAssignmentConflicts([row('d1', '2026-11-19', ' truck')]), TypeError);
  assert.equal(crossDayAssignmentConflicts([
    row('d1', '2024-02-29', 'truck'), row('d1', '2024-03-01', 'truck'),
  ]).length, 1);
});

test('CLI reports clean, conflicting and invalid snapshots with distinct exit codes', () => {
  const script = fileURLToPath(new URL('./logix-cross-day-assignments.mjs', import.meta.url));
  const run = (input) => spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
  const clean = run('[]');
  assert.equal(clean.status, 0);
  assert.deepEqual(JSON.parse(clean.stdout), { conflicts: [] });
  const rows = [row('d', '2026-11-19', 'a'), row('d', '2026-11-20', 'b')];
  const conflict = run(JSON.stringify(rows));
  assert.equal(conflict.status, 1);
  assert.deepEqual(JSON.parse(conflict.stdout), { conflicts: crossDayAssignmentConflicts(rows) });
  for (const invalid of ['[', 'null', '""', '[{}]']) {
    const result = run(invalid);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
  }
});
