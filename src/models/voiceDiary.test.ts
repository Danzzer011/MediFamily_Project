import { expect, test } from '@jest/globals';
import { MAX_VOICE_BYTES, validateVoice } from './voiceDiary';

test('accepts a nonempty recording up to the duration and size limits', () => {
  expect(validateVoice(120, MAX_VOICE_BYTES)).toBeNull();
  expect(validateVoice(1, 100)).toBeNull();
});
test.each([0, -1, 121, NaN, Infinity])('rejects invalid duration %s', (seconds) => {
  expect(validateVoice(seconds, 100)).not.toBeNull();
});
test.each([0, -1, MAX_VOICE_BYTES + 1, NaN, Infinity])('rejects invalid size %s', (bytes) => {
  expect(validateVoice(10, bytes)).not.toBeNull();
});
