import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Plus } from 'lucide-react'
import {
  getApiV1HistoryOptions,
  getApiV1KeysOptions,
  getApiV1KeysQueryKey,
  getApiV1KeysSelfOptions,
  postApiV1KeysByIdRevokeMutation,
  postApiV1KeysMutation,
} from '@canonry/canonry-api-client/react-query'
import { WILDCARD_SCOPE, type ApiKeyDto, type ProjectDto } from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../../lib/extract-error-message.js'

import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { addToast } from '../../lib/toast-store.js'
import { CopyBox, Field, Fields, Saves, SettingRow, SettingSection } from '../shared/SettingRows.js'

type KeyAccessLevel = 'read' | 'write'

function keyCapabilityText(key: ApiKeyDto): string {
  const target = key.projectId ? (key.projectName ?? key.projectId) : 'every project'
  if (key.readOnly) return `Reads ${target}`
  if (key.scopes.includes(WILDCARD_SCOPE)) return `Reads and changes ${target}`
  return `${key.scopes.join(', ')}${key.projectId ? ` (${key.projectName ?? key.projectId})` : ''}`
}

function keyOriginText(userAgent: string | null | undefined): string | null {
  const ua = userAgent?.toLowerCase() ?? ''
  if (ua.includes('mozilla')) return 'Made in the dashboard'
  if (ua.includes('canonry-cli')) return 'Made with the command line'
  if (ua.includes('canonry-mcp')) return 'Made by an AI agent'
  return null
}

/**
 * Settings > Agents > API keys (SET-5): active key list, inline revoke with
 * self-key protection, and create form with one-time plaintext reveal.
 */
export function ApiKeysSection({
  projects,
  openRow,
  onToggleRow,
  registerButtonRef,
}: {
  projects?: readonly Pick<ProjectDto, 'id' | 'name' | 'displayName'>[]
  openRow?: string | null
  onToggleRow?: (id: string, nextOpen: boolean) => void
  registerButtonRef?: (id: string, el: HTMLButtonElement | null) => void
}) {
  const { isAdmin, canWrite } = useAccount()
  const allowed = isAdmin && canWrite && !isPublicDemo() && !isEmbed()
  const queryClient = useQueryClient()

  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const activeRow = openRow !== undefined ? openRow : localOpen

  const [confirmingRevokeId, setConfirmingRevokeId] = useState<string | null>(null)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [access, setAccess] = useState<KeyAccessLevel>('read')
  const [projectId, setProjectId] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)
  // Held strictly in component state; cleared on Done, row close, and unmount.
  const [createdSecret, setCreatedSecret] = useState<string | null>(null)

  const keysQuery = useQuery({
    ...getApiV1KeysOptions({ client: heyClient }),
    enabled: allowed,
  })
  const selfKeyQuery = useQuery({
    ...getApiV1KeysSelfOptions({ client: heyClient }),
    enabled: allowed,
    retry: false,
  })
  const historyQuery = useQuery({
    ...getApiV1HistoryOptions({ client: heyClient, query: { action: 'api-key.created', limit: 100 } }),
    enabled: allowed,
    retry: false,
  })

  const createMutation = useMutation(postApiV1KeysMutation())
  const revokeMutation = useMutation(postApiV1KeysByIdRevokeMutation())

  const clearSecretState = () => {
    setCreatedSecret(null)
    setName('')
    setAccess('read')
    setProjectId('')
    setCreateError(null)
    createMutation.reset()
  }

  useEffect(() => () => {
    setCreatedSecret(null)
    createMutation.reset()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional unmount cleanup for one-time secret
  }, [])

  useEffect(() => {
    if (activeRow !== 'k-new' && createdSecret !== null) {
      clearSecretState()
    }
    setConfirmingRevokeId(null)
    setRevokeError(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reset confirmation/secret when switching rows
  }, [activeRow])

  const createdOriginById = useMemo(() => {
    const map = new Map<string, string>()
    for (const entry of historyQuery.data ?? []) {
      if (!entry.entityId || map.has(entry.entityId)) continue
      const origin = keyOriginText(entry.userAgent)
      if (origin) map.set(entry.entityId, origin)
    }
    return map
  }, [historyQuery.data])

  const activeKeys = useMemo(() => {
    const items = (keysQuery.data?.keys ?? []).filter(key => key.revokedAt === null)
    return [...items].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  }, [keysQuery.data])

  if (!allowed) return null

  const selfKeyId = selfKeyQuery.isSuccess ? selfKeyQuery.data.id : null

  const handleToggle = (id: string, nextOpen: boolean) => {
    if (!nextOpen && id === 'k-new' && createdSecret !== null) {
      clearSecretState()
    }
    if (openRow === undefined) setLocalOpen(nextOpen ? id : null)
    onToggleRow?.(id, nextOpen)
  }

  async function handleRevoke(key: ApiKeyDto) {
    setRevokeError(null)
    try {
      await revokeMutation.mutateAsync({ client: heyClient, path: { id: key.id } })
      setConfirmingRevokeId(null)
      handleToggle(`k-${key.id}`, false)
      await queryClient.invalidateQueries({ queryKey: getApiV1KeysQueryKey({ client: heyClient }) })
      addToast({ title: `Revoked ${key.name}`, tone: 'positive' })
    } catch (cause) {
      setRevokeError(extractErrorMessage(cause))
    }
  }

  async function handleCreate() {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 100 || createMutation.isPending) return
    setCreateError(null)
    try {
      const result = await createMutation.mutateAsync({
        client: heyClient,
        body: {
          name: trimmed,
          ...(access === 'read' ? { scopes: ['read'] } : {}),
          ...(projectId ? { projectId } : {}),
        },
      })
      setCreatedSecret(result.key)
      await queryClient.invalidateQueries({ queryKey: getApiV1KeysQueryKey({ client: heyClient }) })
    } catch (cause) {
      setCreateError(extractErrorMessage(cause))
    }
  }

  async function handleDone() {
    clearSecretState()
    await queryClient.invalidateQueries({ queryKey: getApiV1KeysQueryKey({ client: heyClient }) })
    handleToggle('k-new', false)
  }

  const trimmedName = name.trim()
  const nameTooLong = trimmedName.length > 100

  return (
    <SettingSection title="API keys">
      {keysQuery.isError ? (
        <div className="border-b border-(--line-row) py-4">
          <p role="alert" className="text-copy-14 text-negative">{extractErrorMessage(keysQuery.error)}</p>
        </div>
      ) : null}

      {activeKeys.map(key => {
        const rowId = `k-${key.id}`
        const isSelf = selfKeyId === key.id
        const confirming = confirmingRevokeId === key.id
        const capability = keyCapabilityText(key)
        const origin = createdOriginById.get(key.id)

        return (
          <SettingRow
            key={key.id}
            id={rowId}
            name={key.name}
            mark={<KeyRound className="size-5" aria-hidden="true" />}
            value={
              <span className="inline-flex min-w-0 items-center gap-3 tabular-nums">
                <code className="font-mono text-copy-13 text-secondary">{key.keyPrefix}…</code>
                <span>Made {formatSweepDay(key.createdAt)}</span>
              </span>
            }
            quiet={
              <span className="tabular-nums">
                {key.lastUsedAt ? `Used ${formatSweepDay(key.lastUsedAt)}` : 'Never used'}
              </span>
            }
            open={activeRow === rowId}
            onToggle={next => handleToggle(rowId, next)}
            buttonRef={el => registerButtonRef?.(rowId, el)}
          >
            <p>{origin ? `${capability}. ${origin}` : capability}</p>
            {isSelf ? (
              <p className="text-copy-14 text-secondary">This dashboard signs in with this key</p>
            ) : confirming ? (
              <div className="grid gap-4">
                <p className="max-w-[640px] text-copy-15 text-primary">
                  Revokes {key.name}. Whatever uses it stops working. This can’t be undone.
                </p>
                {revokeError ? <p role="alert" className="text-copy-14 text-negative">{revokeError}</p> : null}
                <Saves
                  primary={
                    <button
                      type="button"
                      disabled={revokeMutation.isPending}
                      onClick={() => {
                        setConfirmingRevokeId(null)
                        setRevokeError(null)
                      }}
                      className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
                    >
                      Keep it
                    </button>
                  }
                  cancel={
                    <button
                      type="button"
                      disabled={revokeMutation.isPending}
                      onClick={asyncHandler(() => handleRevoke(key))}
                      className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
                    >
                      {revokeMutation.isPending ? 'Revoking…' : 'Revoke'}
                    </button>
                  }
                />
              </div>
            ) : (
              <Saves
                primary={
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingRevokeId(key.id)
                      setRevokeError(null)
                    }}
                    className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                  >
                    Revoke
                  </button>
                }
                cancel={false}
              />
            )}
          </SettingRow>
        )
      })}

      <SettingRow
        id="k-new"
        name="Create a key"
        quiet="For a script or an agent"
        mark={<Plus className="size-5" aria-hidden="true" />}
        open={activeRow === 'k-new'}
        onToggle={next => handleToggle('k-new', next)}
        buttonRef={el => registerButtonRef?.('k-new', el)}
      >
        {createdSecret !== null ? (
          <div className="grid gap-4">
            <p className="max-w-[640px] text-copy-15 text-primary">This is the only time it is shown</p>
            <CopyBox value={createdSecret} />
            <Saves
              primaryLabel="Done"
              onSave={asyncHandler(handleDone)}
              cancel={false}
            />
          </div>
        ) : (
          <form
            className="grid gap-6"
            onSubmit={asyncHandler(async event => {
              event.preventDefault()
              await handleCreate()
            })}
          >
            <Fields>
              <Field
                label="Name"
                help="Says what uses it, so you know what stops working if you revoke it"
                error={nameTooLong ? 'Keep the name to 100 characters or fewer.' : undefined}
              >
                <input
                  type="text"
                  maxLength={100}
                  placeholder="Weekly report script"
                  value={name}
                  disabled={createMutation.isPending}
                  onChange={event => setName(event.target.value)}
                />
              </Field>
              <Field label="Can">
                <select
                  value={access}
                  disabled={createMutation.isPending}
                  onChange={event => setAccess(event.target.value as KeyAccessLevel)}
                >
                  <option value="read">Read only</option>
                  <option value="write">Read and change</option>
                </select>
              </Field>
              {projects && projects.length > 0 ? (
                <Field label="Projects">
                  <select
                    value={projectId}
                    disabled={createMutation.isPending}
                    onChange={event => setProjectId(event.target.value)}
                  >
                    <option value="">Every project</option>
                    {projects.map(project => (
                      <option key={project.id} value={project.id}>
                        {project.displayName || project.name}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
            </Fields>
            <p className="text-copy-14 text-secondary">The key shows once, when it is made</p>
            {createError ? <p role="alert" className="text-copy-14 text-negative">{createError}</p> : null}
            <Saves
              primaryLabel={createMutation.isPending ? 'Creating…' : 'Create key'}
              primaryType="submit"
              saving={createMutation.isPending}
              disabled={!trimmedName || nameTooLong}
              onCancel={() => {
                clearSecretState()
                handleToggle('k-new', false)
              }}
            />
          </form>
        )}
      </SettingRow>
    </SettingSection>
  )
}
