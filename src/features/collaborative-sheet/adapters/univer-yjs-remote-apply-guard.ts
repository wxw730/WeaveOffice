/** Coordinates adapter reactions while a remote structure command is replayed in Univer. */
export class UniverYjsRemoteApplyGuard {
  private depth = 0

  get isApplying(): boolean {
    return this.depth > 0
  }

  run<T>(callback: () => T): T {
    this.depth += 1

    try {
      return callback()
    } finally {
      this.depth -= 1
    }
  }
}

export function createUniverYjsRemoteApplyGuard(): UniverYjsRemoteApplyGuard {
  return new UniverYjsRemoteApplyGuard()
}
