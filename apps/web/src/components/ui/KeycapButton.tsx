import type { ComponentProps } from 'react'

export function KeycapButton({
  className = '',
  type = 'button',
  ...props
}: ComponentProps<'button'>) {
  return (
    <button
      title={props['aria-label']}
      type={type}
      className={`keycap ${className}`}
      {...props}
    />
  )
}
