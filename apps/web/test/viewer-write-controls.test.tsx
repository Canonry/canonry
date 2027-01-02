/**
 * P2.5 / P2.7 — the dashboard must not offer a view-only account controls that
 * are going to be refused, and it must not carry one account's data into the
 * next account's session.
 *
 * Hiding a control is never the boundary — the server refuses either way. But a
 * dashboard that lets somebody fill in a form, press the button, and only then
 * says no is lying to them about what their account is.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'

import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { AccountProvider, VIEW_ONLY_LABEL } from '../src/contexts/account-context.js'
import { WriteButton } from '../src/components/shared/AccessControls.js'
import { assertCanWrite } from '../src/lib/write-guard.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderAs(role: 'admin' | 'viewer' | null, ui: React.ReactNode) {
  return render(
    <AccountProvider account={role ? { name: 'someone', role } : null}>{ui}</AccountProvider>,
  )
}

test('a write control activates after a viewer becomes an administrator', () => {
  const onClick = vi.fn()
  const action = <WriteButton onClick={onClick}>Add competitor</WriteButton>
  const { rerender } = renderAs('viewer', action)
  const button = screen.getByRole('button', { name: 'Add competitor' })
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(button.getAttribute('title')).toBe(VIEW_ONLY_LABEL)
  fireEvent.click(button)
  expect(onClick).not.toHaveBeenCalled()

  rerender(<AccountProvider account={{ name: 'someone', role: 'admin' }}>{action}</AccountProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Add competitor' }))
  expect(onClick).toHaveBeenCalledOnce()
})

test('the mutation guard refuses viewers and permits both kinds of writer', () => {
  expect(() => assertCanWrite({ account: { name: 'a', role: 'viewer' }, canWrite: false, isAdmin: false }))
    .toThrow(expect.objectContaining({ name: 'ViewOnlyError', message: VIEW_ONLY_LABEL }))
  assertCanWrite({ account: { name: 'a', role: 'admin' }, canWrite: true, isAdmin: true })
  assertCanWrite({ account: null, canWrite: true, isAdmin: true })
})

describe('every mutation hook carries the guard', () => {
  test('each one refuses before it builds a request', async () => {
    // Enumerated from the module rather than listed by hand, so a hook added
    // later without the guard fails here instead of shipping.
    const mutations = await import('../src/queries/mutations.js')
    const fs = await import('node:fs')
    const path = await import('node:path')
    const url = await import('node:url')
    // Resolve from this file, not from the working directory. A cwd-relative
    // path only holds when vitest is started at the workspace root, so the
    // per-package run (`pnpm --filter … test`) reported this guard as broken
    // when it was fine.
    const here = path.dirname(url.fileURLToPath(import.meta.url))
    const source = fs.readFileSync(path.join(here, '../src/queries/mutations.ts'), 'utf8')

    const hookNames = Object.keys(mutations).filter(name => /^use[A-Z]/.test(name))
    expect(hookNames.length).toBeGreaterThan(5)

    const guarded = source.match(/onMutate: guardWrite,/g) ?? []
    expect(guarded).toHaveLength(hookNames.length)
  })
})
