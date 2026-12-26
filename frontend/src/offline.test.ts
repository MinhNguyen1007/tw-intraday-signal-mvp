import { expect, test } from 'vitest'

// Everything the page is made of, as text.
const FILES: Record<string, string> = import.meta.glob(
  ['../index.html', './**/*.{ts,tsx,css,svg}', '!./**/*.test.*'],
  { query: '?raw', import: 'default', eager: true },
)

test('offline1: no font, script or picture comes from the internet', () => {
  expect(Object.keys(FILES)).toEqual(
    expect.arrayContaining(['../index.html', './main.tsx', './style.css', './favicon.svg']),
  )
  for (const [name, text] of Object.entries(FILES)) {
    expect(text, `${name} was not read`).not.toBe('')
    // The name of the SVG format looks like an address, but nothing is loaded from it.
    const rest = text.replaceAll('xmlns="http://www.w3.org/2000/svg"', '')
    expect(rest, name).not.toMatch(/https?:\/\/|(src|href)="\/\/|url\(['"]?\/\/|@import/)
  }
})

test('safe1: nothing on the page is ever inserted as HTML', () => {
  // React turns every text into plain text. These are the ways around it.
  for (const [name, text] of Object.entries(FILES)) {
    expect(text, name).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/)
  }
})
