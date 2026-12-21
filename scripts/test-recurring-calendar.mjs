import assert from 'node:assert/strict';
import { occurrenceDate, nextOccurrenceAfter } from '../lib/recurring-calendar.mjs';

assert.equal(occurrenceDate('2027-01-31', 'monthly', 1), '2027-02-28');
assert.equal(occurrenceDate('2027-01-31', 'monthly', 2), '2027-03-31');
assert.equal(occurrenceDate('2028-02-29', 'annually', 1), '2029-02-28');
assert.equal(occurrenceDate('2028-02-29', 'annually', 4), '2032-02-29');
assert.equal(occurrenceDate('2027-11-30', 'quarterly', 1), '2028-02-29');
assert.equal(occurrenceDate('2027-12-27', 'weekly', 1), '2028-01-03');
assert.equal(nextOccurrenceAfter('2027-01-31', 'monthly', '2027-02-28'), '2027-03-31');
assert.equal(nextOccurrenceAfter('2027-01-31', 'monthly', '2027-01-01'), '2027-01-31');
assert.throws(() => occurrenceDate('2027-02-30', 'monthly', 0));
assert.throws(() => occurrenceDate('2027-01-01', 'daily', 1));
console.log('Recurring invoice calendar tests passed');
