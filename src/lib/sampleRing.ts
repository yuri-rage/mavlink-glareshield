// The ring buffer behind time-series charts (valueSampler.ts) and PID tuning captures (pidTuningRecorder.ts). On its
// own, with no imports, so the message cache can reach the PID recorder without importing the sampler (a cycle).

export const SAMPLE_INTERVAL_MS = 100;
export const RETENTION_MS = 10 * 60 * 1000;
const CAPACITY = Math.ceil(RETENTION_MS / SAMPLE_INTERVAL_MS) + 1;

/** Gaps (no value, unused input, stale message) are stored as NaN so the chart breaks the line there. */
export class SampleRing {
  readonly times: Float64Array;
  readonly values: Float64Array;
  private head = 0; // next write index
  private count = 0;

  constructor(readonly capacity = CAPACITY) {
    this.times = new Float64Array(capacity);
    this.values = new Float64Array(capacity);
  }

  push(time: number, value: number) {
    this.times[this.head] = time;
    this.values[this.head] = value;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  get length() {
    return this.count;
  }

  /** Storage index of logical sample i (i = 0 is the oldest retained sample); read times[]/values[] with it. */
  index(i: number): number {
    return (this.head - this.count + i + this.capacity) % this.capacity;
  }

  at(i: number): { t: number; v: number } {
    const idx = this.index(i);
    return { t: this.times[idx], v: this.values[idx] };
  }

  /** Index of the first sample with time >= t (binary search over the time-ordered ring). */
  lowerBound(t: number): number {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.times[this.index(mid)] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  clear() {
    this.head = 0;
    this.count = 0;
  }
}
