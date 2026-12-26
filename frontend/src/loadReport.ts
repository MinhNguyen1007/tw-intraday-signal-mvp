import { type Report, readReport } from './messages.ts'

/** The finished report of an alert, or null if it could not be loaded. */
export async function loadReport(alertId: string, signal: AbortSignal): Promise<Report | null> {
  try {
    const url = `/alerts/${encodeURIComponent(alertId)}/report`
    const response = await fetch(url, { signal, cache: 'no-store' })
    return response.ok ? readReport(await response.json(), alertId) : null
  } catch {
    return null // no connection, or an answer that is no JSON
  }
}
