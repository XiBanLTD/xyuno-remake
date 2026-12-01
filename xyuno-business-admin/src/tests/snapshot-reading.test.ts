import { expect, test } from 'vitest'
import { snapshotReadingPoints } from '../live/domains/analytics/snapshot-reading'

const hour = 3600000
const start = Date.parse('2026-11-11T00:00:00+08:00')
const sample = (offset: number, value: number) => ({captured_at: new Date(start + offset * hour).toISOString(), logged_in_count: value})

test('reading mini trends retain the last real snapshot per bucket, gaps, zero and actual timestamps', () => {
  const points = snapshotReadingPoints([sample(3.5, 0), sample(.1, 12), sample(.8, 3), sample(2.5, 9)], 'logged_in_count', start, start + 4 * hour, hour)
  expect(points.map(point => point.value)).toEqual([3, undefined, 9, 0, undefined])
  expect(points[0].time).toBe(start + .8 * hour)
  expect(points[3]).toEqual({time: start + 3.5 * hour, value: 0})
})

test('long ranges use Shanghai daily buckets without replacing missing samples with zero', () => {
  const points = snapshotReadingPoints([sample(1, 7), sample(23, 2), sample(49, 0)], 'logged_in_count', start, start + 3 * 24 * hour - 1, 24 * hour)
  expect(points.map(point => point.value)).toEqual([2, undefined, 0])
  expect(snapshotReadingPoints([], 'logged_in_count', start, start + hour, hour).every(point => point.value == null)).toBe(true)
})
