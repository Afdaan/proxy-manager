import { createContext, useContext } from 'react'
import type { Application, User } from '../api/client'

export const WorkspaceContext = createContext<{
  user: User
  applications: Application[]
  workspaceId: string
  scopeKey: string
  showGateway: boolean
} | null>(null)

export function useWorkspace() {
  const scope = useContext(WorkspaceContext)
  if (!scope) throw new Error('Workspace unavailable')
  return scope
}
