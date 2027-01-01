import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  deleteApiV1ProjectsByNameNotesByNoteId,
  patchApiV1ProjectsByNameNotesByNoteId,
  postApiV1ProjectsByNameNotes,
  type ProjectNoteDto,
} from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameNotesOptions } from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../api.js'
import { useAccount } from '../contexts/account-context.js'
import { assertCanWrite } from '../lib/write-guard.js'

interface NotesQueryKeyHead {
  _id?: string
  path?: { name?: string }
}

export interface UseProjectNotesOptions {
  enabled?: boolean
  from?: string
  to?: string
  since?: string
  until?: string
  clientVisible?: boolean
}

export interface CreateProjectNoteVariables {
  projectName?: string
  occurredOn: string
  body: string
  clientVisible?: boolean
}

export interface UpdateProjectNoteVariables {
  projectName?: string
  noteId: string
  occurredOn?: string
  body?: string
  clientVisible?: boolean
}

export type DeleteProjectNoteVariables =
  | string
  | {
    projectName?: string
    noteId: string
  }

export function invalidateProjectNotesQueries(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  projectName: string,
): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (query) => {
      const head = query.queryKey[0] as NotesQueryKeyHead | undefined
      if (!head || typeof head._id !== 'string') return false
      if (head.path?.name !== projectName) return false
      return (
        head._id === 'getApiV1ProjectsByNameNotes'
        || head._id === 'getApiV1ProjectsByNameHistorySummary'
        || head._id === 'getApiV1ProjectsByNameHistory'
      )
    },
  })
}

export function useProjectNotes(
  projectName: string | null | undefined,
  options: UseProjectNotesOptions = {},
) {
  const query = useMemo(() => {
    const params: {
      from?: string
      to?: string
      since?: string
      until?: string
      clientVisible?: 'true' | 'false'
    } = {}
    if (options.from !== undefined) params.from = options.from
    if (options.to !== undefined) params.to = options.to
    if (options.since !== undefined) params.since = options.since
    if (options.until !== undefined) params.until = options.until
    if (options.clientVisible !== undefined) params.clientVisible = options.clientVisible ? 'true' : 'false'
    return Object.keys(params).length > 0 ? params : undefined
  }, [options.from, options.to, options.since, options.until, options.clientVisible])

  return useQuery({
    ...getApiV1ProjectsByNameNotesOptions({
      client: heyClient,
      path: { name: projectName ?? '' },
      ...(query ? { query } : {}),
    }),
    enabled: Boolean(projectName) && options.enabled !== false,
  })
}

export function useCreateProjectNote(projectName?: string | null) {
  const queryClient = useQueryClient()
  const account = useAccount()

  return useMutation<ProjectNoteDto, Error, CreateProjectNoteVariables>({
    onMutate: () => {
      assertCanWrite(account)
    },
    mutationFn: async (variables) => {
      const targetProject = variables.projectName ?? projectName
      if (!targetProject) {
        throw new Error('Project name is required to create a note.')
      }
      const { data } = await postApiV1ProjectsByNameNotes({
        client: heyClient,
        path: { name: targetProject },
        body: {
          occurredOn: variables.occurredOn,
          body: variables.body,
          clientVisible: variables.clientVisible ?? false,
        },
        throwOnError: true,
      })
      return data
    },
    onSuccess: (_note, variables) => {
      const targetProject = variables.projectName ?? projectName
      if (!targetProject) return
      void invalidateProjectNotesQueries(queryClient, targetProject)
    },
  })
}

export function useUpdateProjectNote(projectName?: string | null) {
  const queryClient = useQueryClient()
  const account = useAccount()

  return useMutation<ProjectNoteDto, Error, UpdateProjectNoteVariables>({
    onMutate: () => {
      assertCanWrite(account)
    },
    mutationFn: async (variables) => {
      const targetProject = variables.projectName ?? projectName
      if (!targetProject) {
        throw new Error('Project name is required to update a note.')
      }
      const { data } = await patchApiV1ProjectsByNameNotesByNoteId({
        client: heyClient,
        path: { name: targetProject, noteId: variables.noteId },
        body: {
          ...(variables.occurredOn !== undefined ? { occurredOn: variables.occurredOn } : {}),
          ...(variables.body !== undefined ? { body: variables.body } : {}),
          ...(variables.clientVisible !== undefined ? { clientVisible: variables.clientVisible } : {}),
        },
        throwOnError: true,
      })
      return data
    },
    onSuccess: (_note, variables) => {
      const targetProject = variables.projectName ?? projectName
      if (!targetProject) return
      void invalidateProjectNotesQueries(queryClient, targetProject)
    },
  })
}

export function useDeleteProjectNote(projectName?: string | null) {
  const queryClient = useQueryClient()
  const account = useAccount()

  return useMutation<void, Error, DeleteProjectNoteVariables>({
    onMutate: () => {
      assertCanWrite(account)
    },
    mutationFn: async (variables) => {
      const noteId = typeof variables === 'string' ? variables : variables.noteId
      const targetProject = typeof variables === 'string' ? projectName : (variables.projectName ?? projectName)
      if (!targetProject) {
        throw new Error('Project name is required to delete a note.')
      }
      await deleteApiV1ProjectsByNameNotesByNoteId({
        client: heyClient,
        path: { name: targetProject, noteId },
        throwOnError: true,
      })
    },
    onSuccess: (_result, variables) => {
      const targetProject = typeof variables === 'string' ? projectName : (variables.projectName ?? projectName)
      if (!targetProject) return
      void invalidateProjectNotesQueries(queryClient, targetProject)
    },
  })
}
