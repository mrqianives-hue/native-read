import { LIMITS } from '../shared/protocol.js';

/**
 * Group adjacent units so each request stays small enough to be fast and
 * reliable, while still giving the model surrounding context.
 */
export function makeBatches(
  units,
  { maxChars = LIMITS.MAX_BATCH_CHARS, maxSegments = LIMITS.MAX_BATCH_SEGMENTS } = {},
) {
  const batches = [];
  let current = [];
  let currentChars = 0;

  for (const unit of units) {
    const length = unit.source.length;
    const wouldOverflow = current.length > 0 && (currentChars + length > maxChars || current.length >= maxSegments);
    if (wouldOverflow) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(unit);
    currentChars += length;
  }

  if (current.length > 0) batches.push(current);
  return batches;
}
