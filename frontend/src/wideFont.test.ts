import { expect, test } from 'vitest'
import { COLUMN_WIDTHS } from './AlertTable.tsx'
import css from './style.css?raw'

// A Mac and Linux have no Segoe UI, and their fonts are wider. No number and no state may be broken
// over two lines there. A test has no fonts, so these tests only hold the rules that see to it.

const rules = [...css.replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selector: selector!.trim().replace(/\s+/g, ' '),
  body: body!.trim().replace(/\s+/g, ' '),
}))
const bodyOf = (selector: string) => {
  const found = rules.filter((rule) => rule.selector === selector)
  expect(found, selector).not.toEqual([])
  return found.map((rule) => rule.body).join(' ') // a phone may add to a rule
}

test('wide1: the column of the net returns is as wide as the longest of them', () => {
  const [, columns] = /grid-template-columns: ([^;]+);/.exec(bodyOf('.bars'))!
  expect(columns).toMatch(/ max-content$/)
  expect(columns).not.toMatch(/\dem$/) // 5em were too few for -1.5081% in another font
  expect(bodyOf('.bars button')).toContain('white-space: nowrap')
})

test('wide2: all rows share these columns, so numbers and the line of zero stand below each other', () => {
  expect(bodyOf('.bars li, .bars button')).toBe('display: grid; grid-column: 1 / -1; grid-template-columns: subgrid;')
})

test('wide3: the figures below the bars are not broken either', () => {
  for (const selector of ['.sums dd', '.tiles dd']) expect(bodyOf(selector)).toContain('white-space: nowrap')
})

test('wide4: a font with higher letters is drawn smaller, and the build cannot undo it', () => {
  expect(bodyOf('body')).toContain('font-size-adjust: 0.5')
  // The build moves it in front of `font`, which takes it away again.
  for (const { selector, body } of rules) {
    if (/(^| )font: (?!inherit)/.test(body)) expect(body, selector).not.toContain('font-size-adjust')
  }
})

test('wide5: in the table only the name of the signal and the position may take two lines', () => {
  expect(bodyOf('.alerts td:not(.signal, .position)')).toBe('white-space: nowrap;')
})

test('wide6: the columns of the table add up to all of it', () => {
  expect(COLUMN_WIDTHS).toHaveLength(12)
  expect(COLUMN_WIDTHS.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 5)
})
