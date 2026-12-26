import type { Texts } from './texts.ts'

/** What went wrong. The page has a sentence for each, in every language. */
export type Problem = keyof Texts['problems']

/** Start a new replay. Returns null, or the problem if it did not work. */
export async function startReplay(speed: number): Promise<Problem | null> {
  let response: Response
  try {
    response = await fetch('/replay/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speed }),
    })
  } catch {
    return 'UNREACHABLE'
  }
  if (response.ok) return null
  switch (response.status) {
    case 409:
      return 'ALREADY_RUNNING'
    case 422:
      return 'INVALID_SPEED'
    default:
      return 'NOT_STARTED'
  }
}
