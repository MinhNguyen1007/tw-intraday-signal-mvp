import { afterEach, expect, test, vi } from 'vitest'
import { startReplay } from './startReplay.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

function serverAnswers(status: number, body: unknown = {}) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

test('start1: the speed is sent as a number', async () => {
  const fetch = serverAnswers(202, { replay: {} })

  expect(await startReplay(600)).toBeNull() // no problem to report

  expect(fetch).toHaveBeenCalledExactlyOnceWith('/replay/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"speed":600}', // the server refuses "600" in quotes
  })
})

test('start2: a replay is already running (409)', async () => {
  serverAnswers(409, { detail: 'A replay is already running.' })
  expect(await startReplay(60)).toBe(
    'A replay is already running. Wait until it has finished, then start a new one.',
  )
})

test('start3: the server does not accept the speed (422)', async () => {
  serverAnswers(422, { detail: [{ loc: ['body', 'speed'], msg: '...', type: 'greater_than' }] })
  expect(await startReplay(60)).toBe('Enter a speed above 0, for example 120.')
})

test('start4: the server cannot be reached', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  expect(await startReplay(60)).toBe(
    'The server cannot be reached. Check that it is running, then try again.',
  )
})

// 500: the disk is full, for example. 502: a proxy whose server is gone.
test.each([500, 502, 404])('start5: any other answer (%i)', async (status) => {
  serverAnswers(status)
  expect(await startReplay(60)).toBe(
    'The server could not start the replay. Its log says why.',
  )
})

test('start6: no message shows a code or the words of a program', async () => {
  for (const status of [404, 409, 422, 500, 502, 503]) {
    serverAnswers(status, { detail: 'Internal Server Error' })
    expect(await startReplay(60)).not.toMatch(/\d{3}(?!\.)|error|detail|fetch|[{}[\]]/i)
  }
})
