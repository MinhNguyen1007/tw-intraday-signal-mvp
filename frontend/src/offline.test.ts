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

test('logo1: the logo of the tab also stands in front of the name of the page', () => {
  expect(FILES['../index.html']).toContain('<link rel="icon" type="image/svg+xml" href="/src/favicon.svg" />')
  expect(FILES['./style.css']).toMatch(/\.title::before \{[^}]*url\('\.\/favicon\.svg'\)/)
})

test('logo2: the page and the README have the same logo', () => {
  const logo = import.meta.glob('../../assets/logo.svg', { query: '?raw', import: 'default', eager: true })
  expect(Object.values(logo)).toEqual([FILES['./favicon.svg']])
})

test('safe1: nothing on the page is ever inserted as HTML', () => {
  // React turns every text into plain text. These are the ways around it.
  for (const [name, text] of Object.entries(FILES)) {
    expect(text, name).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/)
  }
})
