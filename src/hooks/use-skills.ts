import { useCallback, useEffect } from 'react'
import { useAgentContext, useStore } from '../provider'
import type { SkillRecord, SkillScope } from '../types'
import { canEditSkill, skillFileName, skillToMarkdown } from '../types'

export type UseSkillsOptions = {
  /** Load the list when the connection is ready (default true). */
  autoLoad?: boolean
}

/**
 * Skills people added to this agent (the user's own + the workspace's): list, write, upload a
 * ``.md``, edit, turn on/off, share with the workspace, download, delete. Skills built into the
 * agent are never listed. Requires agents-server ≥ 0.43.0.
 */
export function useSkills(options?: UseSkillsOptions) {
  const { client } = useAgentContext()
  const autoLoad = options?.autoLoad !== false
  const skills = useStore((s) => s.skills)
  const status = useStore((s) => s.connection.status)
  const serverVersion = useStore((s) => s.connection.serverVersion)
  const supported = status === 'connected' && !!serverVersion && client.supportsSkills()

  useEffect(() => {
    if (!autoLoad || !supported) return
    client.requestSkills()
  }, [autoLoad, supported, client])

  const reload = useCallback(() => client.requestSkills(), [client])
  const create = useCallback(
    (skill: { name: string; description: string; body: string; scope?: SkillScope }) =>
      client.createSkill(skill),
    [client]
  )
  const upload = useCallback(
    (markdown: string, opts?: { filename?: string; scope?: SkillScope }) =>
      client.uploadSkill(markdown, opts),
    [client]
  )
  const update = useCallback(
    (
      skillId: string,
      patch: { name?: string; description?: string; body?: string; enabled?: boolean }
    ) => client.updateSkill(skillId, patch),
    [client]
  )
  const remove = useCallback((skillId: string) => client.deleteSkill(skillId), [client])
  const share = useCallback(
    (skillId: string, scope: 'workspace' | 'agent' = 'workspace') =>
      client.shareSkill(skillId, scope),
    [client]
  )
  const canEdit = useCallback(
    (record: SkillRecord) =>
      canEditSkill(record, {
        userId: client.currentUserId(),
        canManageWorkspace: skills.canManageWorkspace,
        canManageAgent: skills.canManageAgent,
      }),
    [client, skills.canManageWorkspace, skills.canManageAgent]
  )
  const toFile = useCallback(
    (record: SkillRecord) => ({
      filename: skillFileName(record),
      markdown: skillToMarkdown(record),
    }),
    []
  )

  return {
    supported,
    skills: skills.items,
    available: skills.available,
    canManageWorkspace: skills.canManageWorkspace,
    /** The user configures the agent: agent-wide skills are listed and editable. */
    canManageAgent: skills.canManageAgent,
    inWorkspace: skills.inWorkspace,
    isLoading: skills.isLoading,
    loaded: skills.loaded,
    reload,
    create,
    /** Add a skill from a ``.md`` file's text. */
    upload,
    update,
    remove,
    /** Share a personal skill with the workspace members, or (configurators) with everyone via the agent. */
    share,
    /** Whether the signed-in user may edit/delete this skill. */
    canEdit,
    /** ``{filename, markdown}`` to download the skill and upload it in another agent. */
    toFile,
  }
}
