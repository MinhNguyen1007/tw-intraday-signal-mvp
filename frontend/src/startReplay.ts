export const INVALID_SPEED = 'Enter a speed above 0, for example 120.'

/** Start a new replay. Returns null, or a sentence for the user if it did not work. */
export async function startReplay(speed: number): Promise<string | null> {
  let response: Response
  try {
    response = await fetch('/replay/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speed }),
    })
  } catch {
    return 'The server cannot be reached. Check that it is running, then try again.'
  }
  if (response.ok) return null
  switch (response.status) {
    case 409:
      return 'A replay is already running. Wait until it has finished, then start a new one.'
    case 422:
      return INVALID_SPEED
    default:
      return 'The server could not start the replay. Its log says why.'
  }
}
