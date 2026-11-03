export type RegisterVerificationFixture = (path: string) => void;

interface Scope {
  work: Promise<void>;
  fixtures: Set<string>;
  errors: unknown[];
  released: boolean;
  finishing?: Promise<void>;
}

/** A timed-out Vitest callback keeps running. Own its complete Promise, including
 * late fixture registration, until cleanup and environment restoration finish. */
export class VerificationFixtures {
  private readonly scopes = new Map<string, Scope>();

  constructor(
    private readonly remove: (path: string) => Promise<void>,
    private readonly restoreEnvironment: () => void,
  ) {}

  run(id: string, body: (register: RegisterVerificationFixture) => Promise<void>): Promise<void> {
    // afterEach can itself time out. Do not start another body while the old
    // scope still owns work, temporary directories or the shared environment.
    if (this.scopes.has(id) || [...this.scopes.values()].some(scope => !scope.released)) {
      throw new Error('Previous verification fixture has not finished cleanup; no new test work was started.');
    }
    const scope: Scope = { work: Promise.resolve(), fixtures: new Set(), errors: [], released: false };
    this.scopes.set(id, scope);
    const work = Promise.resolve().then(() => body(path => { scope.fixtures.add(path); }));
    // Keep the original rejection for Vitest and also retain it for teardown if
    // the runner has already stopped awaiting this body after its timeout.
    scope.work = work.then(() => undefined, error => { scope.errors.push(error); });
    return work;
  }

  finish(id: string): Promise<void> {
    const scope = this.scopes.get(id);
    // A body blocked by the entry guard does not own the previous body's env.
    if (!scope) return Promise.resolve();
    return scope.finishing ??= this.finishScope(scope);
  }

  private async finishScope(scope: Scope): Promise<void> {
    await scope.work;
    let restored = false;
    try {
      for (const fixture of scope.fixtures) {
        try { await this.remove(fixture); scope.fixtures.delete(fixture); }
        catch (error) { scope.errors.push(error); }
      }
    } finally {
      try { this.restoreEnvironment(); restored = true; }
      catch (error) { scope.errors.push(error); }
      scope.released = restored && scope.fixtures.size === 0;
    }
    if (scope.errors.length) throw new AggregateError([...scope.errors], 'Verification test work or fixture cleanup failed.');
  }

  async finishAll(): Promise<void> {
    await Promise.allSettled([...this.scopes.keys()].map(id => this.finish(id)));
    // Keep the entire history even when an earlier afterEach already consumed
    // its rejection, or completed only after that hook's own timeout.
    const errors = [...this.scopes.values()].flatMap(scope => scope.errors);
    if (errors.length) throw new AggregateError(errors, 'Verification fixtures retained work or cleanup failures.');
  }
}
