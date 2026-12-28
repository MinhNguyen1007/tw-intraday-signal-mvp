import type { ReactNode } from 'react'

interface Props {
  label: ReactNode
  value: string | null // null: there is no such number, or not yet
  sign?: number | null // of a return, which shows a gain and a loss in their colors
  children?: ReactNode // in small letters
}

/** One figure with its name, for the summary and for the report. */
export function Tile({ label, value, sign, children }: Props) {
  return (
    <div>
      <dt>{label}</dt>
      <dd data-sign={sign == null ? undefined : Math.sign(sign)}>
        <strong>{value ?? '–'}</strong> {children && <span>{children}</span>}
      </dd>
    </div>
  )
}
