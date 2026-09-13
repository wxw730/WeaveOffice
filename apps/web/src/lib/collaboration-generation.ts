export interface WaitForCollaborationGenerationChangeOptions {
  attempts?: number
  intervalMs?: number
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, milliseconds))
}

export async function waitForCollaborationGenerationChange(
  readGeneration: () => Promise<number>,
  expectedGeneration: number,
  options: WaitForCollaborationGenerationChangeOptions = {},
): Promise<boolean> {
  const attempts = options.attempts ?? 50
  const intervalMs = options.intervalMs ?? 100

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      if ((await readGeneration()) !== expectedGeneration) return true
    } catch {
      // The API and collaboration service may be restarting independently.
      // Retry for a short window before allowing the client to reconnect.
    }

    if (attempt + 1 < attempts) await wait(intervalMs)
  }

  return false
}
