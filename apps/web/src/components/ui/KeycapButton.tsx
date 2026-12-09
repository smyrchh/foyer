import type { ComponentProps } from 'react'

export function KeycapButton({
  className = '',
  type = 'button',
  ...props
}: ComponentProps<'button'>) {
  return <button type={type} className={`keycap ${className}`} {...props} />
}
