'use strict';

/**
 * Runs one task at a time. A newer request with the same key replaces an older one that is still waiting, so
 * typing never piles up checker runs: whatever is waiting when the running one finishes is the latest text.
 * A running task is never interrupted (killing a checker client mid-run would also stop its warm server).
 */
const SUPERSEDED = Symbol('superseded');

class SerialScheduler {
  constructor() {
    this.running = null;
    this.waiting = new Map();
  }

  /**
   * @param {string} key  same key = same document: only the newest waiting request survives
   * @param {() => Promise<any>} task
   * @param {{priority?: number}} options  higher runs first (user-asked work jumps ahead of typing)
   * @returns {Promise<any|typeof SUPERSEDED>}
   */
  request(key, task, { priority = 0 } = {}) {
    return new Promise((resolve, reject) => {
      const older = this.waiting.get(key);
      if (older) older.resolve(SUPERSEDED);
      this.waiting.set(key, { key, task, priority, resolve, reject });
      this.pump();
    });
  }

  pump() {
    if (this.running || this.waiting.size === 0) return;
    let best = null;
    for (const entry of this.waiting.values()) if (!best || entry.priority > best.priority) best = entry;
    this.waiting.delete(best.key);
    this.running = best;
    Promise.resolve()
      .then(best.task)
      .then(best.resolve, best.reject)
      .finally(() => {
        this.running = null;
        this.pump();
      });
  }

  get busy() {
    return this.running !== null;
  }

  get runningKey() {
    return this.running ? this.running.key : null;
  }

  get waitingKeys() {
    return [...this.waiting.keys()];
  }
}

module.exports = { SerialScheduler, SUPERSEDED };
