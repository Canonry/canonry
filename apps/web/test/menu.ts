import { fireEvent, screen, within } from '@testing-library/react'

/** A choice as it reads: its label, then the line under it. */
function readChoice(item: HTMLElement): string {
  return [...item.querySelectorAll('span')].filter(part => !part.querySelector('span')).map(part => part.textContent).join(', ')
}

/** Opens the menu whose button now reads `current`, picks `choice`, and returns the choices it offered. */
export function choose(current: string | RegExp, choice: string | RegExp): string[] {
  fireEvent.click(screen.getByRole('button', { name: current }))
  const menu = within(screen.getByRole('menu'))
  const choices = menu.getAllByRole('menuitemradio').map(readChoice)
  fireEvent.click(menu.getByRole('menuitemradio', { name: choice }))
  return choices
}

/** Sets a report's dates under "Other dates". A date left out stays as it is. */
export function chooseDates(current: string | RegExp, { from, to }: { from?: string; to?: string }): void {
  choose(current, 'Other dates')
  if (from !== undefined) fireEvent.change(screen.getByLabelText('From'), { target: { value: from } })
  if (to !== undefined) fireEvent.change(screen.getByLabelText('To'), { target: { value: to } })
  fireEvent.keyDown(document, { key: 'Escape' })
}
