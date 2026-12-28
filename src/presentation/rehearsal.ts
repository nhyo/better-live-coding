/** Measures how long each step takes, explanations included, so that the next run can be compared with the last one. */

/** Milliseconds from the start of each step to the start of the next one, by step id. */
export type StepTimes = Record<string, number>;

export interface RunTiming {
  /** Since the first step began; missing outside a run from the beginning. */
  elapsed?: number;
  /** Compared with the last complete run; negative when faster. */
  behind?: number;
  /** Length of the last complete run. */
  total?: number;
  /** What the coming step took in the last complete run. */
  step?: number;
}

export class RehearsalClock {
  /** When each step of this run began. */
  private begun: number[] = [];

  get running(): boolean {
    return this.begun.length > 0;
  }

  /** The presenter starts a step. Only runs that begin with the first step and leave out none are measured. */
  begin(step: number, now: number): void {
    if (step === 0) this.begun = [now];
    else if (step === this.begun.length) this.begun.push(now);
    // Playing the latest step again belongs to it.
    else if (step !== this.begun.length - 1) this.stop();
  }

  stop(): void {
    this.begun = [];
  }

  /** The last step was typed: ends the run and returns its times. */
  finish(ids: string[], now: number): StepTimes | undefined {
    const { begun } = this;
    this.stop();
    if (ids.length === 0 || begun.length !== ids.length) return undefined;
    return Object.fromEntries(ids.map((id, index) => [id, (begun[index + 1] ?? now) - begun[index]]));
  }

  /** `next` is the step that comes next, or the one being typed. */
  compare(ids: string[], next: number, last: StepTimes | undefined, now: number): RunTiming {
    const elapsed = this.running ? now - this.begun[0] : undefined;
    // Steps added since then were never measured.
    if (!last || ids.length === 0 || ids.some((id) => typeof last[id] !== 'number')) return { elapsed };
    const until = (step: number) => ids.slice(0, step).reduce((sum, id) => sum + last[id], 0);
    const timing: RunTiming = { elapsed, total: until(ids.length), step: ids[next] === undefined ? undefined : last[ids[next]] };
    if (elapsed === undefined) return timing;
    const latest = this.begun.length - 1;
    const atStart = this.begun[latest] - this.begun[0] - until(latest);
    // Staying at a step longer than last time shows right away, being faster only with the next step.
    timing.behind = Math.max(atStart, elapsed - until(latest + 1));
    return timing;
  }
}
