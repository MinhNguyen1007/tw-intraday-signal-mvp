import type { ReactNode } from 'react'

interface Props {
  label: ReactNode
  value: string | null // null: there is no such number, or not yet
  isReturn?: boolean // a gain or a loss in percent
  children?: ReactNode // in small letters
}

/** One figure with its name, for the summary and for the report. */
export function Tile({ label, value, isReturn, children }: Props) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={isReturn ? 'return' : undefined}>
        <strong>{value ?? '–'}</strong> {children && <span>{children}</span>}
      </dd>
    </div>
  )
}
