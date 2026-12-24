/** Minimum agents-server semver for ``thread.artifacts.list`` (includes connect ``server.version``). */
export const THREAD_ARTIFACTS_MIN_SERVER_VERSION = '0.17.1'

/** Minimum agents-server semver for ``event.create`` ``chat_context``. */
export const CHAT_CONTEXT_MIN_SERVER_VERSION = '0.19.0'

/** Minimum agents-server semver that applies ``chat_context.connectors`` (off / use). */
export const CHAT_CONNECTORS_MIN_SERVER_VERSION = '0.35.0'

/** Minimum agents-server semver for thread access / participants / elevated view. */
export const THREAD_ACCESS_MIN_SERVER_VERSION = '0.22.0'

/** Minimum agents-server semver for thread queues. */
export const THREAD_QUEUES_MIN_SERVER_VERSION = '0.24.0'

/**
 * Minimum agents-server semver for ``thread.search``. Older servers close the socket on an
 * unknown frame type, so the client never sends it to them.
 */
export const THREAD_SEARCH_MIN_SERVER_VERSION = '0.25.0'

/**
 * Minimum agents-server semver for token streaming (``event.delta``), ``run.cancel``, long-term
 * memory (``memory.*``). Older servers close the socket on these
 * frame types, so the client never sends them there.
 */
export const FRONTIER_MIN_SERVER_VERSION = '0.31.0'

/** Minimum agents-server semver for skills added to the agent (``skill.*`` frames). */
export const SKILLS_MIN_SERVER_VERSION = '0.43.0'
/** Agent-wide skills (``scope: 'agent'``), set in the agent's advanced settings. */
export const AGENT_SKILLS_MIN_SERVER_VERSION = '0.44.0'
/** Skills as Agent Skills folders: files, versions, zip upload/download, trash, secret grants. */
export const SKILL_FILES_MIN_SERVER_VERSION = '0.45.0'

/** Parse ``major.minor.patch`` prefix; non-numeric parts become 0. */
function parseSemverParts(version: string): [number, number, number] {
  const core = version.trim().split('-')[0]?.split('+')[0] ?? ''
  const [maj, min, pat] = core.split('.')
  return [Number(maj) || 0, Number(min) || 0, Number(pat) || 0]
}

/** Compare semver strings. Returns -1, 0, or 1. */
export function compareSemver(a: string, b: string): number {
  const [aMaj, aMin, aPat] = parseSemverParts(a)
  const [bMaj, bMin, bPat] = parseSemverParts(b)
  if (aMaj !== bMaj) return aMaj < bMaj ? -1 : 1
  if (aMin !== bMin) return aMin < bMin ? -1 : 1
  if (aPat !== bPat) return aPat < bPat ? -1 : 1
  return 0
}

export function isServerAtLeast(version: string | null | undefined, minimum: string): boolean {
  if (!version?.trim()) return false
  return compareSemver(version, minimum) >= 0
}

export function supportsThreadArtifactsList(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, THREAD_ARTIFACTS_MIN_SERVER_VERSION)
}

export function supportsChatContext(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, CHAT_CONTEXT_MIN_SERVER_VERSION)
}

/** The server applies the person's connector switches (``chat_context.connectors``). */
export function supportsChatConnectors(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, CHAT_CONNECTORS_MIN_SERVER_VERSION)
}

export function supportsThreadAccess(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, THREAD_ACCESS_MIN_SERVER_VERSION)
}

export function supportsThreadQueues(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, THREAD_QUEUES_MIN_SERVER_VERSION)
}

export function supportsThreadSearch(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, THREAD_SEARCH_MIN_SERVER_VERSION)
}

/** ``run.cancel`` (Stop) and ``memory.*`` frames. */
export function supportsFrontierFeatures(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, FRONTIER_MIN_SERVER_VERSION)
}

/** ``skill.*`` frames (skills people add to the agent). */
export function supportsSkills(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, SKILLS_MIN_SERVER_VERSION)
}

export function supportsAgentSkills(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, AGENT_SKILLS_MIN_SERVER_VERSION)
}

export function supportsSkillFiles(serverVersion: string | null | undefined): boolean {
  return isServerAtLeast(serverVersion, SKILL_FILES_MIN_SERVER_VERSION)
}
