import { apiMessagesUrlToWebSocketUrl } from './helpers/api-messages-url-to-ws'
import {
  AUTH_TOKEN_TIMEOUT_MS,
  LIVENESS_BUSY_TIMEOUT_MS,
  LIVENESS_TIMEOUT_MS,
  MAX_CONSECUTIVE_FAILURES,
  PING_INTERVAL_MS,
  reconnectDelayMs,
  rotationDue,
  STABLE_CONNECTION_MS,
} from './helpers/connection-policy'
import {
  supportsChatConnectors,
  supportsChatContext,
  supportsFrontierFeatures,
  supportsSkillFiles,
  supportsSkills,
  supportsThreadSearch,
} from './helpers/server-version'
import type { ServerToClient } from './protocol/frames'
import type { WireC2S_ContentPart, WireSettingsItem } from './protocol/models'
import type { AgentActions } from './store'
import type {
  ChatConnectors,
  ChatContext,
  DisplayContentPart,
  MemoryKind,
  MemoryScope,
  SendContentPart,
  SettingsItem,
  SkillFile,
  SkillRecord,
  SkillScope,
  SkillVersionInfo,
  ThreadArtifact,
  ThreadEvent,
} from './types'
import {
  publicSchemaFromResultPayload,
  toAnalyticsEvent,
  toMemoryPreferences,
  toMemoryRecord,
  toRun,
  toSettingsItem,
  toSkillRecord,
  toThread,
  toThreadArtifact,
  toThreadEvent,
  toWireContentPart,
} from './types'
import { PACKAGE_VERSION } from './version'

const SEND_MESSAGE_TIMEOUT = 30_000
/** A presence token older than this is fetched again before the next send. */
const PRESENCE_MAX_AGE_MS = 60_000
/** After a failed or timed-out token fetch, queued sends skip a new fetch for this long. */
const PRESENCE_FAILURE_WINDOW_MS = 15_000
const ARTIFACTS_LIST_TIMEOUT = 5_000

/** Multipart filename for ``Blob`` uploads so server blob keys match WebSocket ``filename``. */
function blobPartFilename(blob: Blob, override?: string): string {
  const o = (override ?? '').trim()
  if (o) return o
  const t = (blob.type || '').toLowerCase()
  if (t.includes('webm')) return 'recording.webm'
  if (t.includes('ogg')) return 'recording.ogg'
  if (t.includes('mpeg') || t.includes('mp3')) return 'recording.mp3'
  if (t.includes('mp4') || t.includes('m4a') || t.includes('aac')) return 'recording.m4a'
  if (t.startsWith('audio/')) return `recording.${t.split('/')[1]?.split('+')[0] || 'bin'}`
  return 'recording.bin'
}

/** Silence a socket's handlers, then close it, so its late events never reach the client. */
function detachAndClose(ws: WebSocket, code?: number) {
  ws.onopen = null
  ws.onmessage = null
  ws.onclose = null
  ws.onerror = null
  ws.close(code)
}

async function readHttpErrorMessage(response: Response): Promise<string> {
  const raw = (await response.text().catch(() => '')) || ''
  const trimmed = raw.trim()
  if (!trimmed) {
    return `Upload failed: ${response.status} ${response.statusText}`.trim()
  }
  try {
    const j = JSON.parse(trimmed) as { detail?: unknown }
    const d = j.detail
    if (typeof d === 'string') return d
    if (Array.isArray(d) && d.length > 0) {
      const first = d[0] as { msg?: string }
      if (first && typeof first.msg === 'string') return first.msg
    }
  } catch {
    /* use body */
  }
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed
}

export interface AgentConnectionConfig {
  organizationId?: string
  workspaceId?: string
  userId?: string
  userName?: string
  userEmail?: string
  userMobileNumber?: string
  userWhatsappNumber?: string
  identityIds?: string[]
  systemRole?: string
  organizationRole?: string
  workspaceRole?: string
  authToken?: string
  /** Called before every socket (and upload) so a reconnect never reuses a stale handshake token. */
  getAuthToken?: () => string | undefined | Promise<string | undefined>
  channel?: string
  channelMeta?: Record<string, unknown>
}

export type OnErrorCallback = (error: { code: string; message: string; frameType: string }) => void

export interface UploadResult {
  refId: string
  mimeType: string
  filename: string
  sizeBytes: number
  /** Present when the template persisted the file (HTTP(S) or null if not applicable). */
  publicUrl?: string | null
}

export interface PublicSettingsSchemaResult {
  version: string
  fields: SettingsItem[]
}

/**
 * Talks to the agent messages server without an agent session (no `connect` frame).
 * Use for public/bootstrap operations allowed before an {@link AgentClient} is connected.
 */
export class AgentServerClient {
  private readonly wsUrl: string

  constructor(apiMessagesUrl: string) {
    this.wsUrl = apiMessagesUrlToWebSocketUrl(apiMessagesUrl)
  }

  /**
   * Opens a short-lived WebSocket, requests `settings.public_schema`, and returns the public field
   * list. Closes the socket when done.
   */
  fetchPublicSettingsSchema(options?: { timeoutMs?: number }): Promise<PublicSettingsSchemaResult> {
    const timeoutMs = options?.timeoutMs ?? 15_000

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl)
      const frameId = crypto.randomUUID()
      let settled = false

      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try {
          ws.close()
        } catch {
          /* ignore */
        }
        fn()
      }

      const timer = setTimeout(() => {
        finish(() => reject(new Error('AgentServerClient.fetchPublicSettingsSchema: timeout')))
      }, timeoutMs)

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            id: frameId,
            type: 'settings.public_schema',
            payload: {},
          })
        )
      }

      ws.onmessage = (ev: MessageEvent) => {
        let msg: {
          id?: string
          type?: string
          payload?: {
            ack_id?: string
            ok?: boolean
            error?: { code?: string; message?: string }
            schema?: { version?: string; fields?: WireSettingsItem[] }
            schema_?: { version?: string; fields?: WireSettingsItem[] }
          }
        }
        try {
          msg = JSON.parse(ev.data as string)
        } catch {
          return
        }

        if (msg.type === 'ack' && msg.payload?.ack_id === frameId) {
          if (msg.payload?.ok === false) {
            finish(() =>
              reject(
                new Error(
                  msg.payload?.error?.message ??
                    'AgentServerClient.fetchPublicSettingsSchema: request rejected'
                )
              )
            )
          }
          return
        }

        if (msg.type === 'settings.public_schema.result' && msg.id === frameId) {
          const parsed = publicSchemaFromResultPayload(msg.payload ?? {})
          const fields = parsed.fields.map((w) => toSettingsItem(w))
          finish(() =>
            resolve({
              version: parsed.version,
              fields,
            })
          )
        }
      }

      ws.onerror = () => {
        finish(() =>
          reject(new Error('AgentServerClient.fetchPublicSettingsSchema: WebSocket error'))
        )
      }

      ws.onclose = (ev) => {
        if (settled) return
        finish(() =>
          reject(
            new Error(
              `AgentServerClient.fetchPublicSettingsSchema: connection closed (${ev.code})${ev.reason ? ` ${ev.reason}` : ''}`
            )
          )
        )
      }
    })
  }
}

export class AgentClient {
  private ws: WebSocket | null = null
  private callbacks: AgentActions
  private onError: OnErrorCallback | null = null

  private url = ''
  private httpBaseUrl = ''
  /**
   * Explicit HTTP base for resolving relative content URLs (e.g. `/audio/<id>`).
   * When set (from the agent's canonical `hostUrl`), it takes precedence over
   * deriving the base from the WS URL — which cannot know the Load Balancer
   * path prefix (`/<agent-seg>`) and would otherwise drop it.
   */
  private httpBaseUrlOverride: string | undefined
  private agentId = ''
  /** Mirrors ``AgentProvider`` ``agentId`` so HTTP uploads work before WS ``connect`` completes. */
  private uploadAgentId = ''
  /** Current chat thread id for ``POST /uploads`` (aligns GCS path with ``hydrate_thread_events``). */
  private uploadThreadId = ''
  /** Optional run id for ``POST /uploads`` (metadata only). */
  private uploadRunId = ''
  private uploadUrl: string | undefined
  private config: AgentConnectionConfig = {
    organizationId: '',
    workspaceId: '',
    userId: '',
    channel: 'dooers-platform',
  }

  private connectFrameId = ''
  private isIntentionallyClosed = false
  private lastFrameAt = 0
  private resumeListenersAttached = false
  private consecutiveFailures = 0
  private connected = false
  private attemptInFlight = false
  private attemptGeneration = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  /** When the current primary socket was acked (or promoted). Drives the planned renewal. */
  private connectedAt = 0
  /** Runs reported as `running`; renewal waits for them until the hard deadline. */
  private activeRuns = new Set<string>()
  /** Renewal socket waiting for its connect ack. Never carries traffic before promotion. */
  private candidate: { ws: WebSocket; frameId: string } | null = null
  /** Restored on a renewed socket, where the status never changes for the app to resubscribe. */
  private analyticsSubscribed = false

  // Refcounted subscriptions
  private subscriptionRefs = new Map<string, number>()
  /** Elevated view reasons retained for reconnect re-subscribe (same process day). */
  private subscriptionAccessReasons = new Map<string, string>()

  // Track optimistic events for reconciliation
  private pendingOptimistic = new Map<string, { threadId: string; clientEventId: string }>()

  // Pending message promises — keyed by outbound frame id (same as client_event_id for sends).
  /** Last token from `getAuthToken`, attached to `event.create` as `presence_token`. */
  private presence?: { token: string; at: number }
  private presenceFetch?: Promise<string | undefined>
  private presenceChain: Promise<void> = Promise.resolve()
  private presenceQueue = 0
  private presenceFailedAt?: number
  /** Bumped by connect()/disconnect(): work started for an older connection never touches presence. */
  private presenceEpoch = 0
  private pendingMessages = new Map<
    string,
    {
      resolve: (value: { threadId: string }) => void
      reject: (reason: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  /** Mutations acknowledged by a plain ``ack`` (run.cancel, memory.*). */
  private pendingAcks = new Map<
    string,
    { resolve: () => void; reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  /** ``skill.result`` frames collected per request until its ``ack`` (agents-server ≥ 0.45.0). */
  private skillResults = new Map<string, Record<string, unknown>[]>()
  /** Last ``event.delta`` sequence applied per event (drops replays after a reconnect). */
  private deltaSeq = new Map<string, number>()
  private memoryListAppend = false

  private pendingArtifactsRequests = new Map<
    string,
    {
      threadId: string
      resolve: (value: {
        artifacts: ThreadArtifact[]
        cursor: string | null
        hasMore: boolean
      }) => void
      reject: (reason: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  private pendingPublicSchema = new Map<
    string,
    {
      resolve: (value: PublicSettingsSchemaResult) => void
      reject: (reason: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  // Track last event ID per thread for gap recovery on reconnect
  private lastEventIds = new Map<string, string>()

  // Pagination
  private lastThreadListCursor: string | null = null
  private threadListQueue: string | null = null
  private isLoadingMore = false
  /** One full ``thread.list`` at a time. A second call waits and replaces it. */
  private fullListInFlight = false
  private fullListSentAt = 0
  private fullListSentQueue: string | null = null
  private fullListPending: { queue: string | null; limit?: number } | null = null

  // Title search (``thread.search``): one request at a time; a newer search waits and replaces.
  private serverVersion: string | null = null
  private threadSearch: { query: string; queue: string | null; limit?: number } | null = null
  private searchCursor: string | null = null
  private searchInFlight: {
    frameId: string
    query: string
    queue: string | null
    append: boolean
  } | null = null
  private searchPending: { append: boolean } | null = null

  // Event pagination cursors per thread
  private eventPaginationCursors = new Map<string, string | null>()

  /** Active settings subscription — restored after reconnect. */
  private settingsSubscription: {
    audience: 'creator' | 'user'
    agentOwnerUserId: string | null
  } | null = null

  private pingTimer: ReturnType<typeof setInterval> | null = null
  /**
   * The connect ack carried a server version (agents-server 0.17.1+), so the server answers
   * `ping`. Servers before 0.10.3 close the socket on that unknown frame: they get no pings and
   * no liveness check.
   */
  private serverAnswersPing = false

  constructor(callbacks: AgentActions) {
    this.callbacks = callbacks
  }

  setOnError(cb: OnErrorCallback | null) {
    this.onError = cb
  }

  setUploadUrl(url: string | undefined) {
    this.uploadUrl = url
  }

  /**
   * Set (or clear) the explicit HTTP base used to resolve relative content URLs.
   * Pass the agent's canonical `hostUrl` (base incl. LB seg, no message path).
   * Takes effect immediately and persists across reconnects.
   */
  setHttpBaseUrl(url: string | undefined) {
    const normalized = url?.trim().replace(/\/+$/, '')
    this.httpBaseUrlOverride = normalized || undefined
    if (this.httpBaseUrlOverride) {
      this.httpBaseUrl = this.httpBaseUrlOverride
    }
  }

  /** Sync from ``AgentProvider`` ``agentId``; used for ``POST /uploads`` ``agent_id`` (non-WS). */
  setUploadAgentId(agentId: string | undefined) {
    this.uploadAgentId = (agentId ?? '').trim()
  }

  /** Sync active thread id for chat uploads (must match persisted thread for signed URL keys). */
  setUploadThreadId(threadId: string | undefined) {
    this.uploadThreadId = (threadId ?? '').trim()
  }

  setUploadRunId(runId: string | undefined) {
    this.uploadRunId = (runId ?? '').trim()
  }

  /**
   * Merge connection metadata without tearing down the WebSocket.
   * Use for handshake token refresh and identity/role updates on an open session.
   */
  updateConnectionConfig(config: Partial<AgentConnectionConfig>) {
    this.config = { ...this.config, ...config }
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  async upload(file: File | Blob, options?: { filename?: string }): Promise<UploadResult> {
    if (!this.uploadUrl) {
      throw new Error('uploadUrl not configured')
    }

    const aid = (this.uploadAgentId || this.agentId || '').trim()
    if (!aid) {
      throw new Error('agentId is required for upload (set AgentProvider agentId)')
    }

    const formData = new FormData()
    if (file instanceof File) {
      const partName = options?.filename?.trim() || file.name.trim() || 'upload'
      formData.append('file', file, partName)
    } else {
      formData.append('file', file, blobPartFilename(file, options?.filename))
    }
    formData.append('agent_id', aid)
    const tid = this.uploadThreadId.trim()
    if (tid) {
      formData.append('thread_id', tid)
    }
    const rid = this.uploadRunId.trim()
    if (rid) {
      formData.append('run_id', rid)
    }

    const headers: Record<string, string> = {}
    const token = await this.resolveAuthToken()
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    const response = await fetch(this.uploadUrl, {
      method: 'POST',
      body: formData,
      headers,
    })

    if (!response.ok) {
      const detail = await readHttpErrorMessage(response)
      throw new Error(detail)
    }

    const result = await response.json()
    return {
      refId: result.ref_id,
      mimeType: result.mime_type,
      filename: result.filename,
      sizeBytes: result.size_bytes ?? result.size ?? 0,
      publicUrl: result.public_url ?? undefined,
    }
  }

  connect(url: string, agentId: string, config?: AgentConnectionConfig) {
    this.url = apiMessagesUrlToWebSocketUrl(url)
    this.agentId = agentId
    this.uploadAgentId = agentId.trim()
    this.config = config ?? { organizationId: '', workspaceId: '', userId: '' }
    this.isIntentionallyClosed = false
    // A new target (e.g. another runtime after a give-up) starts with a full retry budget.
    this.consecutiveFailures = 0
    this.fullListInFlight = false
    this.fullListPending = null
    this.resetPresence()

    // Derive HTTP base URL from WebSocket URL for resolving relative content URLs
    if (this.httpBaseUrlOverride) {
      // Caller provided the canonical base (hostUrl); trust it verbatim so the
      // LB path prefix is preserved when resolving relative content URLs.
      this.httpBaseUrl = this.httpBaseUrlOverride
    } else {
      try {
        const parsed = new URL(this.url)
        parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:'
        parsed.pathname = ''
        parsed.search = ''
        parsed.hash = ''
        this.httpBaseUrl = parsed.toString().replace(/\/$/, '')
      } catch {
        this.httpBaseUrl = ''
      }
    }

    this.callbacks.resetReconnect()
    this.callbacks.setConnectionStatus('connecting')
    this.addResumeListeners()
    void this.openConnection()
  }

  /** Clear the last in-chat send error banner (see ``connection.sendError``). */
  clearSendError() {
    this.callbacks.setSendError(null)
  }

  private abortPendingMessages(reason: string) {
    for (const [clientEventId, pending] of this.pendingMessages) {
      clearTimeout(pending.timer)
      const opt = this.pendingOptimistic.get(clientEventId)
      if (opt?.threadId) {
        this.callbacks.removeOptimistic(opt.threadId, clientEventId)
      }
      this.pendingOptimistic.delete(clientEventId)
      pending.reject(new Error(reason))
    }
    this.pendingMessages.clear()
  }

  private abortPendingAcks(reason: string) {
    for (const [frameId, pending] of this.pendingAcks) {
      clearTimeout(pending.timer)
      this.pendingAcks.delete(frameId)
      pending.reject(new Error(reason))
    }
  }

  private abortPendingArtifacts(reason: string) {
    this.abortPendingAcks(reason)
    for (const [frameId, pending] of this.pendingArtifactsRequests) {
      clearTimeout(pending.timer)
      this.pendingArtifactsRequests.delete(frameId)
      pending.reject(new Error(reason))
    }
  }

  private abortPendingPublicSchema(reason: string) {
    for (const [frameId, pending] of this.pendingPublicSchema) {
      clearTimeout(pending.timer)
      this.pendingPublicSchema.delete(frameId)
      pending.reject(new Error(reason))
    }
  }

  disconnect() {
    this.isIntentionallyClosed = true
    this.attemptGeneration++
    this.attemptInFlight = false
    this.discardCandidate()
    this.connected = false
    this.stopHeartbeat()
    this.removeResumeListeners()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.abortPendingMessages('Disconnected')
    this.abortPendingArtifacts('Disconnected')
    this.abortPendingPublicSchema('Disconnected')
    this.fullListInFlight = false
    this.fullListPending = null
    this.resetPresence()
    if (this.ws) {
      detachAndClose(this.ws)
      this.ws = null
    }
    this.callbacks.setConnectionStatus('disconnected')
  }

  /** A presence token proves presence to one agent: never carry it (or its failures) across connections. */
  private resetPresence() {
    this.presenceEpoch++
    this.presence = undefined
    this.presenceFailedAt = undefined
    this.presenceFetch = undefined
    this.presenceChain = Promise.resolve()
    this.presenceQueue = 0
  }

  retry() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.consecutiveFailures = 0
    this.isIntentionallyClosed = false
    this.callbacks.resetReconnect()
    this.callbacks.setConnectionStatus('connecting')
    // An attempt already in flight is the retry; opening another would race it.
    if (this.attemptInFlight) return
    void this.openConnection()
  }

  // --- Thread operations ---

  requestThreadList(cursor?: string | null, limit?: number, queue?: string | null) {
    if (cursor) {
      this.send('thread.list', {
        cursor,
        limit,
        ...(this.threadListQueue ? { queue: this.threadListQueue } : {}),
      })
      return
    }
    const nextQueue = queue ?? null
    this.threadListQueue = nextQueue
    if (this.fullListInFlight) {
      if (nextQueue !== this.fullListSentQueue) {
        this.fullListPending = { queue: nextQueue, limit }
      }
      return
    }
    this.dispatchFullList(nextQueue, limit)
  }

  /** Full list (no cursor). The result applies this queue, not a later one. */
  private dispatchFullList(queue: string | null, limit?: number) {
    this.fullListInFlight = true
    this.fullListPending = null
    this.fullListSentQueue = queue
    this.threadListQueue = queue
    this.fullListSentAt = Date.now()
    this.send('thread.list', {
      limit,
      ...(queue ? { queue } : {}),
    })
  }

  updateThread(threadId: string, patch: { queue?: string | null }) {
    this.send('thread.update', { thread_id: threadId, queue: patch.queue ?? null })
  }

  subscribe(threadId: string, options?: { accessReason?: string }) {
    const refs = this.subscriptionRefs.get(threadId) ?? 0
    this.subscriptionRefs.set(threadId, refs + 1)
    if (options?.accessReason?.trim()) {
      this.subscriptionAccessReasons.set(threadId, options.accessReason.trim())
    }
    if (refs === 0) {
      const afterEventId = this.lastEventIds.get(threadId) ?? null
      const accessReason = this.subscriptionAccessReasons.get(threadId)
      this.send('thread.subscribe', {
        thread_id: threadId,
        after_event_id: afterEventId,
        ...(accessReason ? { access_reason: accessReason } : {}),
      })
      this.callbacks.addSubscription(threadId)
    }
  }

  unsubscribe(threadId: string) {
    const refs = this.subscriptionRefs.get(threadId) ?? 0
    if (refs <= 1) {
      this.subscriptionRefs.delete(threadId)
      this.subscriptionAccessReasons.delete(threadId)
      // Keep the cursor. A queue move can drop and resubscribe the open thread;
      // wiping it makes the next subscribe pull a full snapshot and race the tail.
      this.eventPaginationCursors.delete(threadId)
      this.send('thread.unsubscribe', { thread_id: threadId })
      this.callbacks.removeSubscription(threadId)
    } else {
      this.subscriptionRefs.set(threadId, refs - 1)
    }
  }

  deleteThread(threadId: string) {
    this.send('thread.delete', { thread_id: threadId })
  }

  addParticipant(
    threadId: string,
    user: {
      userId: string
      userName?: string | null
      userEmail?: string | null
      identityIds?: string[]
    }
  ) {
    this.send('thread.participants.add', {
      thread_id: threadId,
      user: {
        user_id: user.userId,
        user_name: user.userName ?? null,
        user_email: user.userEmail ?? null,
        identity_ids: user.identityIds ?? [],
        system_role: 'user',
        organization_role: 'member',
        workspace_role: 'member',
      },
    })
  }

  /**
   * Search every thread this connection may see by title. Returns false (and sends nothing)
   * when the query is empty or the server predates ``thread.search``: older servers close the
   * socket on an unknown frame type, so callers fall back to filtering the loaded list.
   */
  searchThreads(query: string, opts?: { queue?: string | null; limit?: number }): boolean {
    const trimmed = query.trim().slice(0, 200)
    if (!trimmed) {
      this.clearThreadSearch()
      return false
    }
    if (!supportsThreadSearch(this.serverVersion)) return false
    this.threadSearch = { query: trimmed, queue: opts?.queue ?? null, limit: opts?.limit }
    this.searchCursor = null
    this.callbacks.onThreadSearchStart(trimmed, this.threadSearch.queue, false)
    if (this.searchInFlight) {
      this.searchPending = { append: false }
      return true
    }
    this.dispatchSearch(false)
    return true
  }

  loadMoreThreadSearch() {
    const search = this.threadSearch
    if (!search || !this.searchCursor || this.searchInFlight) return
    this.callbacks.onThreadSearchStart(search.query, search.queue, true)
    this.dispatchSearch(true)
  }

  clearThreadSearch() {
    this.threadSearch = null
    this.searchCursor = null
    this.searchPending = null
    this.callbacks.clearThreadSearch()
  }

  private dispatchSearch(append: boolean) {
    const search = this.threadSearch
    if (!search) return
    const frameId = crypto.randomUUID()
    this.searchInFlight = { frameId, query: search.query, queue: search.queue, append }
    this.searchPending = null
    this.sendRaw({
      id: frameId,
      type: 'thread.search',
      payload: {
        query: search.query,
        ...(append && this.searchCursor ? { cursor: this.searchCursor } : {}),
        ...(search.limit ? { limit: search.limit } : {}),
        ...(search.queue ? { queue: search.queue } : {}),
      },
    })
  }

  loadMoreThreads(limit?: number) {
    const cursor = this.lastThreadListCursor
    if (!cursor || this.isLoadingMore) return
    this.isLoadingMore = true
    this.send('thread.list', {
      cursor,
      limit,
      ...(this.threadListQueue ? { queue: this.threadListQueue } : {}),
    })
  }

  loadOlderEvents(threadId: string, limit?: number) {
    const cursor = this.eventPaginationCursors.get(threadId)
    this.send('event.list', {
      thread_id: threadId,
      before_event_id: cursor ?? null,
      limit,
    })
  }

  requestThreadArtifactsList(
    threadId: string,
    options?: {
      cursor?: string | null
      limit?: number
      direction?: 'in' | 'out' | 'all'
    }
  ): Promise<{ artifacts: ThreadArtifact[]; cursor: string | null; hasMore: boolean }> {
    if (!this.isConnected()) {
      return Promise.reject(new Error('Not connected'))
    }

    const frameId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingArtifactsRequests.delete(frameId)
        reject(new Error('thread.artifacts.list timed out'))
      }, ARTIFACTS_LIST_TIMEOUT)

      this.pendingArtifactsRequests.set(frameId, {
        threadId,
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
        timer,
      })

      this.sendRaw({
        id: frameId,
        type: 'thread.artifacts.list',
        payload: {
          thread_id: threadId,
          cursor: options?.cursor ?? null,
          limit: options?.limit,
          direction: options?.direction ?? 'all',
        },
      })
    })
  }

  // --- Settings ---

  subscribeSettings(options?: { audience?: 'creator' | 'user'; agentOwnerUserId?: string | null }) {
    const audience = options?.audience ?? 'user'
    const agentOwnerUserId = options?.agentOwnerUserId ?? null
    this.settingsSubscription = { audience, agentOwnerUserId }
    this.send('settings.subscribe', {
      agent_id: this.agentId,
      audience,
      agent_owner_user_id: agentOwnerUserId,
    })
  }

  unsubscribeSettings() {
    this.settingsSubscription = null
    this.send('settings.unsubscribe', { agent_id: this.agentId })
  }

  patchSetting(fieldId: string, value: unknown) {
    this.send('settings.patch', { field_id: fieldId, value })
  }

  /**
   * Request ``settings.public_schema`` on the open session (schema + defaults, no stored values).
   */
  fetchPublicSettingsSchema(options?: { timeoutMs?: number }): Promise<PublicSettingsSchemaResult> {
    if (!this.isConnected()) {
      return Promise.reject(new Error('Not connected'))
    }
    const timeoutMs = options?.timeoutMs ?? 15_000
    const frameId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPublicSchema.delete(frameId)
        reject(new Error('settings.public_schema timed out'))
      }, timeoutMs)

      this.pendingPublicSchema.set(frameId, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
        timer,
      })

      this.sendRaw({
        id: frameId,
        type: 'settings.public_schema',
        payload: {},
      })
    })
  }

  // --- Feedback ---

  sendFeedback(
    targetType: string,
    targetId: string,
    feedback: 'like' | 'dislike' | 'clear',
    reason?: string,
    classification?: string
  ) {
    this.send('feedback', {
      target_type: targetType,
      target_id: targetId,
      feedback,
      reason,
      classification,
    })
  }

  // --- Analytics ---

  subscribeAnalytics() {
    this.analyticsSubscribed = true
    this.send('analytics.subscribe', { agent_id: this.agentId })
  }

  unsubscribeAnalytics() {
    this.analyticsSubscribed = false
    this.send('analytics.unsubscribe', { agent_id: this.agentId })
  }

  // --- Messaging ---

  // --- Run control / memory (agents-server ≥ 0.31.0) ---------------------------

  /** True when the connected server supports Stop and memory frames. */
  supportsFrontierFeatures(): boolean {
    return supportsFrontierFeatures(this.serverVersion)
  }

  private requestWithAck(type: string, payload: unknown, timeoutMs = 15_000): Promise<void> {
    if (!this.supportsFrontierFeatures()) {
      return Promise.reject(
        new Error('This agent does not support this feature yet (agents-server < 0.31.0)')
      )
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected'))
    }
    const id = crypto.randomUUID()
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(id)
        reject(new Error('Request timed out'))
      }, timeoutMs)
      this.pendingAcks.set(id, { resolve, reject, timer })
      this.sendRaw({ id, type, payload })
    })
  }

  /** Stop the run in progress on ``threadId`` (the partial answer is kept). */
  cancelRun(threadId: string, runId?: string | null): Promise<void> {
    return this.requestWithAck('run.cancel', {
      thread_id: threadId,
      ...(runId ? { run_id: runId } : {}),
    })
  }

  /** Load (or search) the user's long-term memories. ``append`` continues from the last cursor. */
  requestMemories(options?: {
    query?: string
    scope?: MemoryScope | null
    append?: boolean
    limit?: number
  }): boolean {
    if (!this.supportsFrontierFeatures()) return false
    const append = !!options?.append
    const query = options?.query?.trim() ?? ''
    this.memoryListAppend = append
    this.callbacks.onMemoryListStart(query, append)
    this.send('memory.list', {
      query: query || null,
      scope: options?.scope ?? null,
      cursor: append ? this.memoryCursor() : null,
      limit: options?.limit ?? 50,
    })
    return true
  }

  private memoryCursor: () => string | null = () => null

  /** Wire the store reader used for memory pagination (set by the provider). */
  setMemoryCursorReader(reader: () => string | null) {
    this.memoryCursor = reader
  }

  createMemory(
    content: string,
    options?: { scope?: MemoryScope; kind?: MemoryKind; tags?: string[]; pinned?: boolean }
  ) {
    return this.requestWithAck('memory.create', {
      content,
      scope: options?.scope ?? 'user',
      ...(options?.kind ? { kind: options.kind } : {}),
      ...(options?.tags ? { tags: options.tags } : {}),
      ...(options?.pinned !== undefined ? { pinned: options.pinned } : {}),
    })
  }

  updateMemory(
    memoryId: string,
    patch: { content?: string; tags?: string[]; pinned?: boolean; kind?: MemoryKind }
  ) {
    return this.requestWithAck('memory.update', { memory_id: memoryId, ...patch })
  }

  deleteMemory(memoryId: string) {
    return this.requestWithAck('memory.delete', { memory_id: memoryId })
  }

  /**
   * Move one of the user's personal memories to the workspace (shared with its members). Always
   * an explicit action of the person — the agent itself only ever saves personal memory.
   */
  shareMemory(memoryId: string) {
    return this.requestWithAck('memory.update', { memory_id: memoryId, scope: 'workspace' })
  }

  // --- Skills added to the agent (agents-server ≥ 0.43.0) ---------------------------

  /** True when the connected server lists and edits skills added to the agent. */
  supportsSkills(): boolean {
    return supportsSkills(this.serverVersion)
  }

  private skillRequest(type: string, payload: unknown): Promise<void> {
    if (!this.supportsSkills()) {
      return Promise.reject(
        new Error('This agent does not support skills yet (agents-server < 0.43.0)')
      )
    }
    return this.requestWithAck(type, payload)
  }

  /** Load the skills added to this agent (the user's own + the workspace's). */
  requestSkills(): boolean {
    if (!this.supportsSkills()) return false
    this.callbacks.onSkillListStart()
    this.send('skill.list', {})
    return true
  }

  /** Write a skill (same name in that scope replaces it). */
  createSkill(skill: { name: string; description: string; body: string; scope?: SkillScope }) {
    return this.skillRequest('skill.create', {
      name: skill.name,
      description: skill.description,
      body: skill.body,
      scope: skill.scope ?? 'user',
    })
  }

  /** Add a skill from an uploaded ``.md`` file (front matter ``name`` + ``description``). */
  uploadSkill(markdown: string, options?: { filename?: string; scope?: SkillScope }) {
    return this.skillRequest('skill.create', {
      markdown,
      ...(options?.filename ? { filename: options.filename } : {}),
      scope: options?.scope ?? 'user',
    })
  }

  updateSkill(
    skillId: string,
    patch: {
      name?: string
      description?: string
      body?: string
      enabled?: boolean
      /** Secret names the skill's scripts use (agents-server ≥ 0.45.0). */
      secrets?: string[]
    }
  ) {
    return this.skillRequest('skill.update', { skill_id: skillId, ...patch })
  }

  // --- Skill folders: files, versions, zip, trash, secret grants (agents-server ≥ 0.45.0) ---

  /** True when skills can hold files, keep versions, and be uploaded/downloaded as ``.zip``. */
  supportsSkillFiles(): boolean {
    return supportsSkillFiles(this.serverVersion)
  }

  /** Send a skill request and collect its ``skill.result`` answers until the ``ack``. */
  private skillQuery(
    type: string,
    payload: unknown,
    timeoutMs = 30_000
  ): Promise<Record<string, unknown>[]> {
    if (!this.supportsSkillFiles()) {
      return Promise.reject(
        new Error('This agent does not support skill files yet (agents-server < 0.45.0)')
      )
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected'))
    }
    const id = crypto.randomUUID()
    this.skillResults.set(id, [])
    return new Promise<Record<string, unknown>[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(id)
        this.skillResults.delete(id)
        reject(new Error('Request timed out'))
      }, timeoutMs)
      this.pendingAcks.set(id, {
        resolve: () => {
          const results = this.skillResults.get(id) ?? []
          this.skillResults.delete(id)
          resolve(results)
        },
        reject: (reason) => {
          this.skillResults.delete(id)
          reject(reason)
        },
        timer,
      })
      this.sendRaw({ id, type, payload })
    })
  }

  /**
   * Add a skill from a file: a ``.zip`` of the skill folder (``SKILL.md`` + files, up to 30 MB)
   * or a ``SKILL.md``/``.md``. A skill with the same name in that scope gets a new version.
   */
  async uploadSkillFile(
    file: Blob | ArrayBuffer | Uint8Array,
    options?: { filename?: string; scope?: SkillScope; onProgress?: (fraction: number) => void }
  ): Promise<{ skill: SkillRecord; created: boolean }> {
    const bytes =
      file instanceof Uint8Array
        ? file
        : new Uint8Array(file instanceof ArrayBuffer ? file : await (file as Blob).arrayBuffer())
    const uploadId = crypto.randomUUID()
    const piece = 512 * 1024
    const total = Math.max(1, Math.ceil(bytes.length / piece))
    for (let index = 0; index < total; index++) {
      const chunk = bytes.subarray(index * piece, (index + 1) * piece)
      await this.skillQuery('skill.upload.chunk', {
        upload_id: uploadId,
        index,
        data: bytesToBase64(chunk),
      })
      options?.onProgress?.((index + 1) / total)
    }
    const [result] = await this.skillQuery(
      'skill.import',
      {
        upload_id: uploadId,
        filename:
          options?.filename ?? (file instanceof Blob && 'name' in file ? String(file.name) : ''),
        scope: options?.scope ?? 'user',
      },
      120_000
    )
    return {
      skill: toSkillRecord(result?.skill as never),
      created: !!result?.created,
    }
  }

  /** Files of a skill version besides ``SKILL.md`` (default: the active version). */
  async listSkillFiles(skillId: string, version?: number): Promise<SkillFile[]> {
    const [result] = await this.skillQuery('skill.files', { skill_id: skillId, version })
    return ((result?.files as SkillFile[]) ?? []).map((f) => ({ ...f }))
  }

  /** One file of a skill (``SKILL.md`` included), up to 5 MB, to preview. */
  async readSkillFile(
    skillId: string,
    path: string,
    version?: number
  ): Promise<{ path: string; mime: string; size: number; data: Uint8Array }> {
    const [result] = await this.skillQuery('skill.file', { skill_id: skillId, path, version })
    return {
      path: String(result?.path ?? path),
      mime: String(result?.mime ?? 'application/octet-stream'),
      size: Number(result?.size ?? 0),
      data: base64ToBytes(String(result?.data ?? '')),
    }
  }

  /** The skill as a file: ``<slug>.zip`` (the Agent Skills folder) or ``<slug>.md`` without files. */
  async exportSkill(
    skillId: string,
    version?: number
  ): Promise<{ filename: string; mime: string; data: Uint8Array }> {
    const pieces = await this.skillQuery('skill.export', { skill_id: skillId, version }, 120_000)
    const ordered = [...pieces].sort((a, b) => Number(a.index) - Number(b.index))
    const parts = ordered.map((p) => base64ToBytes(String(p.data ?? '')))
    const size = parts.reduce((n, p) => n + p.length, 0)
    const data = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      data.set(part, offset)
      offset += part.length
    }
    return {
      filename: String(ordered[0]?.filename ?? 'skill.zip'),
      mime: String(ordered[0]?.mime ?? 'application/zip'),
      data,
    }
  }

  /** Versions of a skill, newest first, and the active one. */
  async listSkillVersions(
    skillId: string
  ): Promise<{ active: number; versions: SkillVersionInfo[] }> {
    const [result] = await this.skillQuery('skill.versions', { skill_id: skillId })
    const rows = (result?.versions as Record<string, unknown>[]) ?? []
    return {
      active: Number(result?.active ?? 0),
      versions: rows.map((v) => ({
        number: Number(v.number),
        createdAt: String(v.created_at ?? ''),
        createdBy: (v.created_by as string | null) ?? null,
        authorName: String(v.author_name ?? ''),
        note: String(v.note ?? ''),
        fileCount: Number(v.file_count ?? 0),
        totalBytes: Number(v.total_bytes ?? 0),
      })),
    }
  }

  /** Make an old version current again (as a new version: history is kept). */
  async restoreSkillVersion(skillId: string, number: number): Promise<void> {
    await this.skillQuery('skill.restore', { skill_id: skillId, number })
  }

  /** Skills in the trash (deleted in the last 30 days). */
  async listSkillTrash(): Promise<SkillRecord[]> {
    const [result] = await this.skillQuery('skill.trash', {})
    return ((result?.skills as never[]) ?? []).map(toSkillRecord)
  }

  async untrashSkill(skillId: string): Promise<void> {
    await this.skillQuery('skill.untrash', { skill_id: skillId })
  }

  /** Delete a skill in the trash for good. */
  async purgeSkill(skillId: string): Promise<void> {
    await this.skillQuery('skill.purge', { skill_id: skillId })
  }

  /** Secrets the skill's scripts use and which of them this user allowed. */
  async skillSecrets(skillId: string): Promise<{ declared: string[]; granted: string[] }> {
    const [result] = await this.skillQuery('skill.secrets', { skill_id: skillId })
    return {
      declared: (result?.declared as string[]) ?? [],
      granted: (result?.granted as string[]) ?? [],
    }
  }

  async grantSkillSecret(
    skillId: string,
    secret: string
  ): Promise<{ declared: string[]; granted: string[] }> {
    const [result] = await this.skillQuery('skill.secret.grant', { skill_id: skillId, secret })
    return {
      declared: (result?.declared as string[]) ?? [],
      granted: (result?.granted as string[]) ?? [],
    }
  }

  async revokeSkillSecret(
    skillId: string,
    secret: string
  ): Promise<{ declared: string[]; granted: string[] }> {
    const [result] = await this.skillQuery('skill.secret.revoke', { skill_id: skillId, secret })
    return {
      declared: (result?.declared as string[]) ?? [],
      granted: (result?.granted as string[]) ?? [],
    }
  }

  /**
   * Move one of the user's personal skills to the workspace (every member's agent uses it) or,
   * for who configures the agent, to the agent (everyone, any channel; agents-server ≥ 0.44.0).
   */
  shareSkill(skillId: string, scope: 'workspace' | 'agent' = 'workspace') {
    return this.skillRequest('skill.update', { skill_id: skillId, scope })
  }

  deleteSkill(skillId: string) {
    return this.skillRequest('skill.delete', { skill_id: skillId })
  }

  /** The connected user's id, as sent in the connect frame. */
  currentUserId(): string {
    return this.config.userId ?? ''
  }

  requestMemoryPrefs(): boolean {
    if (!this.supportsFrontierFeatures()) return false
    this.send('memory.prefs.get', {})
    return true
  }

  updateMemoryPrefs(patch: { enabled?: boolean; customInstructions?: string; aboutMe?: string }) {
    return this.requestWithAck('memory.prefs.update', {
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.customInstructions !== undefined
        ? { custom_instructions: patch.customInstructions }
        : {}),
      ...(patch.aboutMe !== undefined ? { about_me: patch.aboutMe } : {}),
    })
  }

  sendMessage(params: {
    text?: string
    threadId?: string
    content?: SendContentPart[]
    metadata?: Record<string, unknown>
    chatContext?: ChatContext
    /** New-thread queue slug. Ignored when ``threadId`` is set. */
    queue?: string | null
  }): Promise<{ threadId: string }> {
    this.callbacks.setSendError(null)
    const clientEventId = crypto.randomUUID()
    const content: WireC2S_ContentPart[] = params.content
      ? params.content.map(toWireContentPart)
      : [{ type: 'text', text: params.text ?? '' }]

    // Build optimistic display content from send parts
    const displayContent: DisplayContentPart[] = params.content
      ? params.content.map((p): DisplayContentPart => {
          switch (p.type) {
            case 'text':
              return { type: 'text', text: p.text }
            case 'audio':
              return {
                type: 'audio',
                duration: p.duration,
                ...(p.url ? { url: p.url } : {}),
                ...(p.mimeType ? { mimeType: p.mimeType } : {}),
                ...(p.filename ? { filename: p.filename } : {}),
              }
            case 'image':
              return {
                type: 'image',
                ...(p.url ? { url: p.url } : {}),
                ...(p.mimeType ? { mimeType: p.mimeType } : {}),
                ...(p.filename ? { filename: p.filename } : {}),
              }
            case 'document':
              return {
                type: 'document',
                ...(p.url ? { url: p.url } : {}),
                ...(p.mimeType ? { mimeType: p.mimeType } : {}),
                ...(p.filename ? { filename: p.filename } : {}),
              }
            case 'video':
              return {
                type: 'video',
                ...(p.url ? { url: p.url } : {}),
                ...(p.mimeType ? { mimeType: p.mimeType } : {}),
                ...(p.filename ? { filename: p.filename } : {}),
                ...(p.sizeBytes != null ? { sizeBytes: p.sizeBytes } : {}),
              }
            default:
              return { type: 'text', text: '' }
          }
        })
      : [{ type: 'text', text: params.text ?? '' }]

    // Build optimistic event
    const optimisticEvent: ThreadEvent = {
      id: `optimistic-${clientEventId}`,
      threadId: params.threadId ?? '',
      runId: null,
      type: 'message',
      actor: 'user',
      author: null,
      user: {
        userId: this.config.userId ?? '',
        userName: this.config.userName,
        userEmail: this.config.userEmail,
        identityIds: this.config.identityIds,
        systemRole: this.config.systemRole ?? 'user',
        organizationRole: this.config.organizationRole ?? 'member',
        workspaceRole: this.config.workspaceRole ?? 'member',
      },
      content: displayContent,
      createdAt: new Date().toISOString(),
    }

    if (params.threadId) {
      this.callbacks.addOptimistic(params.threadId, optimisticEvent, clientEventId)
    }

    this.pendingOptimistic.set(clientEventId, {
      threadId: params.threadId ?? '',
      clientEventId,
    })

    const promise = this.createPendingPromise(clientEventId)

    const payload: Record<string, unknown> = {
      thread_id: params.threadId,
      client_event_id: clientEventId,
      event: {
        type: 'message' as const,
        actor: 'user' as const,
        content,
      },
    }
    payload.metadata = this.withChannelMetadata(params.metadata)
    const chatContext = this.toWireChatContext(this.withLocaleDefaults(params.chatContext))
    if (chatContext) {
      payload.chat_context = chatContext
    }
    if (!params.threadId && params.queue) {
      payload.queue = params.queue
    }

    this.sendEventCreate({
      id: clientEventId,
      type: 'event.create',
      payload,
    })

    return promise
  }

  sendFormResponse(params: {
    threadId: string
    formEventId: string
    cancelled: boolean
    values: Record<string, unknown>
    metadata?: Record<string, unknown>
  }): Promise<{ threadId: string }> {
    this.callbacks.setSendError(null)
    const clientEventId = crypto.randomUUID()
    const promise = this.createPendingPromise(clientEventId)

    this.sendEventCreate({
      id: clientEventId,
      type: 'event.create',
      payload: {
        thread_id: params.threadId,
        client_event_id: clientEventId,
        event: {
          type: 'form.response' as const,
          actor: 'user' as const,
          content: [],
          data: {
            form_event_id: params.formEventId,
            cancelled: params.cancelled,
            values: params.values,
          },
        },
      },
      metadata: this.withChannelMetadata(params.metadata),
    })

    return promise
  }

  // --- Private ---

  private createPendingPromise(clientEventId: string): Promise<{ threadId: string }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const opt = this.pendingOptimistic.get(clientEventId)
        if (opt?.threadId) {
          this.callbacks.removeOptimistic(opt.threadId, clientEventId)
        }
        this.pendingOptimistic.delete(clientEventId)
        this.pendingMessages.delete(clientEventId)
        reject(new Error('Request timed out waiting for server response'))
      }, SEND_MESSAGE_TIMEOUT)

      this.pendingMessages.set(clientEventId, { resolve, reject, timer })
    })
  }

  /** Rejects when `getAuthToken` throws or has not settled within AUTH_TOKEN_TIMEOUT_MS. */
  private async resolveAuthToken(): Promise<string | undefined> {
    if (!this.config.getAuthToken) return this.config.authToken
    const epoch = this.presenceEpoch
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('auth token timeout')), AUTH_TOKEN_TIMEOUT_MS)
    })
    try {
      const token = await Promise.race([this.config.getAuthToken(), timeout])
      // Every token fetched this way is also fresh proof of presence for the next sends.
      if (token && epoch === this.presenceEpoch) this.presence = { token, at: Date.now() }
      return token
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Sends an `event.create` carrying a fresh `presence_token` (top level of the payload) when the
   * client has `getAuthToken`. With a fresh cached token the frame goes out synchronously; otherwise
   * sends queue behind one shared token fetch, in order. A failed or slow fetch never blocks a
   * message: it goes out without the token.
   */
  private sendEventCreate(frame: { payload: Record<string, unknown> } & Record<string, unknown>) {
    if (!this.config.getAuthToken) {
      this.sendRaw(frame)
      return
    }
    if (
      this.presenceQueue === 0 &&
      this.presence &&
      Date.now() - this.presence.at <= PRESENCE_MAX_AGE_MS
    ) {
      frame.payload.presence_token = this.presence.token
      this.sendRaw(frame)
      return
    }
    const epoch = this.presenceEpoch
    this.presenceQueue++
    this.presenceChain = this.presenceChain
      .then(async () => {
        try {
          // connect()/disconnect() came first: this send belongs to the old connection, and the
          // provider now configured is the new one's
          if (epoch !== this.presenceEpoch) {
            this.failPendingSend(frame.id as string)
            return
          }
          const stale = !this.presence || Date.now() - this.presence.at > PRESENCE_MAX_AGE_MS
          const recentlyFailed =
            this.presenceFailedAt !== undefined &&
            Date.now() - this.presenceFailedAt < PRESENCE_FAILURE_WINDOW_MS
          if (stale && !recentlyFailed) {
            try {
              await this.fetchPresence()
              if (epoch === this.presenceEpoch) this.presenceFailedAt = undefined
            } catch {
              // send without the token; sends queued behind this one skip a new fetch for a while
              if (epoch === this.presenceEpoch) this.presenceFailedAt = Date.now()
            }
          }
          if (epoch !== this.presenceEpoch) {
            // ...or it came while this send waited for its token
            this.failPendingSend(frame.id as string)
            return
          }
          if (this.presence && Date.now() - this.presence.at <= PRESENCE_MAX_AGE_MS) {
            frame.payload.presence_token = this.presence.token
          }
          if (!this.pendingMessages.has(frame.id as string)) {
            // already rejected (e.g. the connection dropped while waiting): never send it late
          } else if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            this.failPendingSend(frame.id as string)
          } else {
            this.sendRaw(frame)
          }
        } finally {
          if (epoch === this.presenceEpoch) this.presenceQueue--
        }
      })
      .catch(() => {})
  }

  /** The socket went away while a send waited for its token: reject now instead of timing out. */
  private failPendingSend(clientEventId: string) {
    const pending = this.pendingMessages.get(clientEventId)
    if (!pending) return
    clearTimeout(pending.timer)
    const opt = this.pendingOptimistic.get(clientEventId)
    if (opt?.threadId) this.callbacks.removeOptimistic(opt.threadId, clientEventId)
    this.pendingOptimistic.delete(clientEventId)
    this.pendingMessages.delete(clientEventId)
    pending.reject(new Error('Not connected'))
  }

  /** One in-flight token fetch shared by every queued send. */
  private fetchPresence(): Promise<string | undefined> {
    if (!this.presenceFetch) {
      const inFlight: Promise<string | undefined> = this.resolveAuthToken().finally(() => {
        if (this.presenceFetch === inFlight) this.presenceFetch = undefined
      })
      this.presenceFetch = inFlight
    }
    return this.presenceFetch
  }

  private async openConnection(): Promise<void> {
    const gen = ++this.attemptGeneration
    this.stopHeartbeat()
    this.discardCandidate()
    this.connected = false
    this.attemptInFlight = true

    let token: string | undefined
    try {
      token = await this.resolveAuthToken()
    } catch {
      if (gen !== this.attemptGeneration || this.isIntentionallyClosed) {
        if (gen === this.attemptGeneration) this.attemptInFlight = false
        return
      }
      this.attemptInFlight = false
      this.onAttemptFailed('auth token unavailable')
      return
    }
    if (gen !== this.attemptGeneration || this.isIntentionallyClosed) {
      // A newer attempt (or disconnect) owns attemptInFlight now.
      return
    }

    if (this.ws) {
      this.abortPendingMessages('Connection lost; reconnecting')
      this.abortPendingArtifacts('Connection lost; reconnecting')
      this.abortPendingPublicSchema('Connection lost; reconnecting')
      detachAndClose(this.ws)
    }

    const ws = new WebSocket(this.url)
    this.ws = ws
    this.activeRuns.clear()

    ws.onopen = () => {
      if (this.ws !== ws) return
      this.connectFrameId = crypto.randomUUID()
      this.authenticate(ws, token, this.connectFrameId)
    }
    this.bindPrimary(ws)
  }

  /** Route frames from the primary socket and react when it closes. */
  private bindPrimary(ws: WebSocket) {
    ws.onmessage = (e: MessageEvent) => {
      if (this.ws !== ws) return
      this.lastFrameAt = Date.now()
      try {
        const frame = JSON.parse(e.data as string) as ServerToClient
        this.route(frame)
      } catch {
        // Ignore malformed frames
      }
    }

    ws.onclose = () => {
      if (this.ws !== ws || this.isIntentionallyClosed) return
      this.stopHeartbeat()
      this.attemptInFlight = false
      if (this.connected) {
        this.handleConnectedDrop()
      } else {
        this.onAttemptFailed('connection closed')
      }
    }

    ws.onerror = () => {
      // onclose will fire after onerror
    }
  }

  /** Send the `connect` frame on this socket (the primary or a renewal candidate). */
  private authenticate(ws: WebSocket, token: string | undefined, frameId: string) {
    if (ws.readyState !== WebSocket.OPEN) return
    const frame = {
      id: frameId,
      type: 'connect',
      payload: {
        agent_id: this.agentId,
        organization_id: this.config.organizationId ?? '',
        workspace_id: this.config.workspaceId ?? '',
        user: {
          user_id: this.config.userId ?? '',
          user_name: this.config.userName ?? null,
          user_email: this.config.userEmail ?? null,
          user_mobile_number: this.config.userMobileNumber ?? null,
          user_whatsapp_number: this.config.userWhatsappNumber ?? null,
          identity_ids: this.config.identityIds ?? [],
          system_role: this.config.systemRole ?? 'user',
          organization_role: this.config.organizationRole ?? 'member',
          workspace_role: this.config.workspaceRole ?? 'member',
        },
        auth_token: token,
        client: { name: 'dooers-agents-client', version: PACKAGE_VERSION },
      },
    }
    ws.send(JSON.stringify(frame))
  }

  private route(frame: ServerToClient) {
    switch (frame.type) {
      case 'ack': {
        const waiting = this.pendingAcks.get(frame.payload.ack_id)
        if (waiting) {
          clearTimeout(waiting.timer)
          this.pendingAcks.delete(frame.payload.ack_id)
          if (frame.payload.ok) waiting.resolve()
          else
            waiting.reject(
              new Error(
                frame.payload.error?.message || frame.payload.error?.code || 'Request rejected'
              )
            )
          break
        }
        if (frame.payload.ack_id === this.connectFrameId) {
          if (frame.payload.ok) {
            this.handleConnected(frame.payload.server?.version ?? null)
          } else {
            const err = frame.payload.error
            const message = err?.message ?? 'connection rejected'
            try {
              this.onError?.({
                code: err?.code ?? 'CONNECTION_REJECTED',
                message,
                frameType: 'connect',
              })
            } catch {
              // A throwing app callback must not keep this attempt open and uncounted.
            }
            // Detach first: older servers keep the socket open, newer ones close it (1008).
            // Either way this attempt counts once.
            if (this.ws) detachAndClose(this.ws)
            this.attemptInFlight = false
            this.onAttemptFailed(message)
          }
        } else if (!frame.payload.ok && frame.payload.error) {
          const ackId = frame.payload.ack_id
          const err = frame.payload.error
          const refusedSearch = ackId ? this.searchInFlight : null
          if (refusedSearch && refusedSearch.frameId === ackId) {
            // Settle the search as empty: clearing it would leave the page waiting forever.
            this.searchInFlight = null
            this.searchCursor = null
            this.callbacks.onThreadSearchResult(
              refusedSearch.query,
              [],
              null,
              0,
              refusedSearch.append
            )
            if (this.searchPending && this.threadSearch) {
              this.dispatchSearch(this.searchPending.append)
            }
          }
          if (ackId) {
            const pending = this.pendingMessages.get(ackId)
            if (pending) {
              clearTimeout(pending.timer)
              this.pendingMessages.delete(ackId)
              const msg = err.message || 'Request rejected'
              const opt = this.pendingOptimistic.get(ackId)
              if (opt?.threadId) {
                this.callbacks.removeOptimistic(opt.threadId, ackId)
              }
              this.pendingOptimistic.delete(ackId)
              pending.reject(new Error(msg))
              this.callbacks.setSendError(msg)
            }
            const artifactsPending = this.pendingArtifactsRequests.get(ackId)
            if (artifactsPending) {
              clearTimeout(artifactsPending.timer)
              this.pendingArtifactsRequests.delete(ackId)
              const msg = err.message || 'Request rejected'
              artifactsPending.reject(new Error(msg))
            }
            const schemaPending = this.pendingPublicSchema.get(ackId)
            if (schemaPending) {
              clearTimeout(schemaPending.timer)
              this.pendingPublicSchema.delete(ackId)
              schemaPending.reject(new Error(err.message || 'Request rejected'))
            }
          }
          this.onError?.({
            code: err.code,
            message: err.message,
            frameType: 'ack',
          })
        }
        break
      }

      case 'thread.search.result': {
        const sent = this.searchInFlight
        this.searchInFlight = null
        const current = this.threadSearch
        const fresh =
          sent !== null &&
          current !== null &&
          sent.query === current.query &&
          sent.queue === current.queue &&
          frame.payload.query === sent.query
        if (sent && fresh) {
          const cursor = frame.payload.cursor ?? null
          this.searchCursor = cursor
          this.callbacks.onThreadSearchResult(
            sent.query,
            frame.payload.threads.map(toThread),
            cursor,
            frame.payload.total_count,
            sent.append
          )
        }
        if (this.searchPending && this.threadSearch) this.dispatchSearch(this.searchPending.append)
        break
      }

      case 'thread.list.result': {
        const threads = frame.payload.threads.map(toThread)
        const cursor = frame.payload.cursor ?? null
        const totalCount = frame.payload.total_count
        this.lastThreadListCursor = cursor
        if (this.isLoadingMore) {
          this.callbacks.onThreadListAppend(threads, cursor, totalCount)
          this.isLoadingMore = false
          break
        }
        const sentAt = this.fullListSentAt
        const sentQueue = this.fullListSentQueue
        const pending = this.fullListPending
        this.fullListInFlight = false
        this.fullListPending = null
        if (pending && pending.queue !== sentQueue) {
          this.dispatchFullList(pending.queue, pending.limit)
          break
        }
        this.callbacks.onThreadList(
          threads,
          cursor,
          totalCount,
          sentQueue,
          sentAt > 0 ? sentAt : null
        )
        break
      }

      case 'thread.snapshot': {
        const thread = toThread(frame.payload.thread)
        const events = this.resolveEventUrls(frame.payload.events.map(toThreadEvent))
        const runs = (frame.payload.runs ?? []).map(toRun)
        // Track last event for gap recovery
        const lastEvent = events[events.length - 1]
        if (lastEvent) {
          this.lastEventIds.set(thread.id, lastEvent.id)
        }
        // Set initial event pagination cursor to oldest event
        const oldestEvent = events[0]
        if (oldestEvent) {
          this.eventPaginationCursors.set(thread.id, oldestEvent.id)
        }
        this.callbacks.onThreadSnapshot(thread, events, runs, frame.payload.has_more === true)
        break
      }

      case 'event.append': {
        const events = this.resolveEventUrls(frame.payload.events.map(toThreadEvent))
        // Collect reconciled client event IDs; resolve sends only after store update
        const resolvedClientEventIds: string[] = []
        const pendingIdsToResolve: string[] = []
        for (const event of events) {
          if (event.clientEventId && this.pendingOptimistic.has(event.clientEventId)) {
            resolvedClientEventIds.push(event.clientEventId)
            this.pendingOptimistic.delete(event.clientEventId)
          }
          if (event.clientEventId && this.pendingMessages.has(event.clientEventId)) {
            const pendingMessage = this.pendingMessages.get(event.clientEventId)
            if (pendingMessage) {
              clearTimeout(pendingMessage.timer)
              pendingIdsToResolve.push(event.clientEventId)
            }
          }
        }
        // Track last event for gap recovery on reconnect.
        // Only for subscribed threads — new threads receive event.append
        // before subscription exists, and lastEventIds feeds after_event_id
        // in subscribe(), which controls what the server includes in snapshots.
        const lastEvent = events[events.length - 1]
        if (lastEvent && this.subscriptionRefs.has(frame.payload.thread_id)) {
          this.lastEventIds.set(frame.payload.thread_id, lastEvent.id)
        }
        // Atomically append confirmed events and remove reconciled optimistic events
        if (resolvedClientEventIds.length > 0) {
          this.callbacks.reconcileEvents(frame.payload.thread_id, events, resolvedClientEventIds)
        } else {
          this.callbacks.onEventAppend(frame.payload.thread_id, events)
        }
        const tid = frame.payload.thread_id
        for (const id of pendingIdsToResolve) {
          const pending = this.pendingMessages.get(id)
          if (pending) {
            pending.resolve({ threadId: tid })
            this.pendingMessages.delete(id)
          }
        }
        break
      }

      case 'event.list.result': {
        const events = this.resolveEventUrls(frame.payload.events.map(toThreadEvent))
        this.eventPaginationCursors.set(frame.payload.thread_id, frame.payload.cursor)
        this.callbacks.onEventListResult(
          frame.payload.thread_id,
          events,
          frame.payload.cursor,
          frame.payload.has_more
        )
        break
      }

      case 'thread.artifacts.list.result': {
        const threadId = frame.payload.thread_id
        for (const [frameId, pending] of this.pendingArtifactsRequests) {
          if (pending.threadId !== threadId) continue
          clearTimeout(pending.timer)
          this.pendingArtifactsRequests.delete(frameId)
          pending.resolve({
            artifacts: this.resolveArtifactUrls(frame.payload.artifacts.map(toThreadArtifact)),
            cursor: frame.payload.cursor,
            hasMore: frame.payload.has_more,
          })
          break
        }
        break
      }

      case 'thread.upsert':
        this.callbacks.onThreadUpsert(toThread(frame.payload.thread))
        break

      case 'thread.deleted':
        this.callbacks.onThreadDeleted(frame.payload.thread_id)
        this.lastEventIds.delete(frame.payload.thread_id)
        break

      case 'run.upsert': {
        const run = toRun(frame.payload.run)
        if (run.status === 'running') this.activeRuns.add(run.id)
        else this.activeRuns.delete(run.id)
        this.callbacks.onRunUpsert(run)
        break
      }

      case 'settings.snapshot': {
        const fields = frame.payload.fields.map(toSettingsItem)
        this.callbacks.onSettingsSnapshot(fields, frame.payload.updated_at)
        break
      }

      case 'settings.patch':
        this.callbacks.onSettingsPatch(
          frame.payload.field_id,
          frame.payload.value,
          frame.payload.updated_at
        )
        break

      case 'settings.public_schema.result': {
        const pending = this.pendingPublicSchema.get(frame.id)
        if (pending) {
          this.pendingPublicSchema.delete(frame.id)
          clearTimeout(pending.timer)
          const parsed = publicSchemaFromResultPayload(
            frame.payload as {
              schema?: { version?: string; fields?: WireSettingsItem[] }
              schema_?: { version?: string; fields?: WireSettingsItem[] }
            }
          )
          pending.resolve({
            version: parsed.version,
            fields: parsed.fields.map(toSettingsItem),
          })
        }
        break
      }

      case 'feedback.ack':
        if (frame.payload.ok) {
          this.callbacks.onFeedbackAck(
            frame.payload.target_id,
            frame.payload.feedback as 'like' | 'dislike' | 'clear'
          )
        }
        break

      case 'analytics.event':
        this.callbacks.onAnalyticsEvent(toAnalyticsEvent(frame.payload))
        break

      case 'event.delta': {
        const { thread_id: threadId, event_id: eventId, seq, kind, delta } = frame.payload
        const last = this.deltaSeq.get(eventId) ?? 0
        if (seq && seq <= last) break
        this.deltaSeq.set(eventId, seq || last + 1)
        if (this.deltaSeq.size > 500) {
          const oldest = this.deltaSeq.keys().next().value
          if (oldest) this.deltaSeq.delete(oldest)
        }
        this.callbacks.onEventDelta(
          threadId,
          eventId,
          kind === 'reasoning' ? 'reasoning' : 'text',
          delta
        )
        break
      }

      case 'memory.list.result': {
        const p = frame.payload
        this.callbacks.onMemoryList(
          p.memories.map(toMemoryRecord),
          {
            cursor: p.cursor ?? null,
            hasMore: !!p.has_more,
            available: p.available !== false,
            canManageWorkspace: !!p.can_manage_workspace,
          },
          this.memoryListAppend
        )
        break
      }

      case 'memory.upsert':
        this.callbacks.onMemoryUpsert(toMemoryRecord(frame.payload.memory))
        break

      case 'memory.deleted':
        this.callbacks.onMemoryDeleted(frame.payload.memory_id)
        break

      case 'memory.prefs':
        this.callbacks.onMemoryPrefs(
          toMemoryPreferences(frame.payload.prefs),
          frame.payload.available !== false
        )
        break

      case 'skill.list.result': {
        const p = frame.payload
        this.callbacks.onSkillList(p.skills.map(toSkillRecord), {
          available: p.available !== false,
          canManageWorkspace: !!p.can_manage_workspace,
          canManageAgent: !!p.can_manage_agent,
          inWorkspace: !!p.in_workspace,
          filesEnabled: !!p.files_enabled,
          storageUsedBytes: p.storage_used_bytes ?? 0,
          storageLimitBytes: p.storage_limit_bytes ?? 0,
        })
        break
      }

      case 'skill.result': {
        const bucket = this.skillResults.get(frame.payload.ack_id)
        if (bucket) bucket.push(frame.payload.data ?? {})
        break
      }

      case 'skill.upsert':
        this.callbacks.onSkillUpsert(toSkillRecord(frame.payload.skill))
        break

      case 'skill.deleted':
        this.callbacks.onSkillDeleted(frame.payload.skill_id)
        break

      case 'pong':
        break
    }
  }

  private resubscribeSettings() {
    if (!this.settingsSubscription) return
    this.send('settings.subscribe', {
      agent_id: this.agentId,
      audience: this.settingsSubscription.audience,
      agent_owner_user_id: this.settingsSubscription.agentOwnerUserId,
    })
  }

  /**
   * A connected socket was lost. One that stayed up is not a failed attempt: reset the count and
   * retry soon. One lost right after its ack counts, so accept-then-drop ends in a give-up.
   */
  private handleConnectedDrop() {
    const stable = Date.now() - this.connectedAt >= STABLE_CONNECTION_MS
    this.discardCandidate()
    this.connected = false
    this.abortPendingMessages('Connection lost; reconnecting')
    this.abortPendingArtifacts('Connection lost; reconnecting')
    this.abortPendingPublicSchema('Connection lost; reconnecting')
    if (!stable) {
      this.onAttemptFailed('connection dropped')
      return
    }
    this.consecutiveFailures = 0
    this.callbacks.setConnectionStatus('disconnected')
    this.scheduleReconnect(reconnectDelayMs(0))
  }

  /** Treat a connected socket that went silent as dropped. Returns true when it was dead. */
  private dropIfDead(): boolean {
    if (!this.connected) return false
    // The server runs a turn inline and does not answer pings meanwhile; allow a long silence then.
    const timeout = this.isIdle() ? LIVENESS_TIMEOUT_MS : LIVENESS_BUSY_TIMEOUT_MS
    if (Date.now() - this.lastFrameAt <= timeout) return false
    if (this.ws) detachAndClose(this.ws)
    this.attemptInFlight = false
    this.handleConnectedDrop()
    return true
  }

  private heartbeatTick() {
    if (this.serverAnswersPing) {
      if (this.dropIfDead()) return
      this.send('ping', {})
    }
    if (
      this.connected &&
      !this.candidate &&
      rotationDue(Date.now() - this.connectedAt, this.isIdle())
    ) {
      void this.rotate()
    }
  }

  /** Nothing waits on the server and no run is in progress. */
  private isIdle(): boolean {
    return (
      this.pendingMessages.size === 0 &&
      this.pendingArtifactsRequests.size === 0 &&
      this.pendingPublicSchema.size === 0 &&
      this.activeRuns.size === 0
    )
  }

  /**
   * Make-before-break renewal ahead of the hosting cut (and onto a new revision after a
   * redeploy): open a second socket and swap only once its connect is acked.
   */
  private async rotate(): Promise<void> {
    const primary = this.ws
    let token: string | undefined
    try {
      token = await this.resolveAuthToken()
    } catch {
      return // failed or timed out: the next heartbeat tries again
    }
    // The primary dropped, was replaced or renewed, or another rotation won while the token loaded.
    if (this.ws !== primary || !this.connected || this.candidate) return

    const ws = new WebSocket(this.url)
    const candidate = { ws, frameId: crypto.randomUUID() }
    this.candidate = candidate

    ws.onopen = () => {
      if (this.candidate !== candidate) return
      this.authenticate(ws, token, candidate.frameId)
    }
    ws.onmessage = (e: MessageEvent) => {
      if (this.candidate !== candidate) return
      let frame: ServerToClient
      try {
        frame = JSON.parse(e.data as string) as ServerToClient
      } catch {
        return
      }
      if (frame.type !== 'ack' || frame.payload.ack_id !== candidate.frameId) return
      if (frame.payload.ok) {
        this.promoteCandidate(candidate, frame.payload.server?.version ?? null)
      } else {
        this.discardCandidate()
      }
    }
    ws.onclose = () => {
      if (this.candidate === candidate) this.discardCandidate()
    }
    ws.onerror = () => {
      if (this.candidate === candidate) this.discardCandidate()
    }
  }

  /** The renewal socket becomes the primary. The app never sees a status change. */
  private promoteCandidate(
    candidate: { ws: WebSocket; frameId: string },
    serverVersion: string | null
  ) {
    this.candidate = null
    // The replaced socket was up for ROTATE_AFTER_MS, well past STABLE_CONNECTION_MS.
    this.consecutiveFailures = 0
    // Pending requests keep their own timeouts: aborting them would report a drop that never was.
    if (this.ws) detachAndClose(this.ws, 1000)
    this.ws = candidate.ws
    this.connectFrameId = candidate.frameId
    candidate.ws.onopen = null
    this.bindPrimary(candidate.ws)
    this.connectedAt = this.lastFrameAt = Date.now()
    this.serverAnswersPing = !!serverVersion?.trim()
    this.serverVersion = serverVersion?.trim() || null
    this.callbacks.setServerVersion(this.serverVersion)
    this.restoreSession(this.threadListQueue)
  }

  /** Drop a renewal socket that was not promoted; the primary is untouched. */
  private discardCandidate() {
    const candidate = this.candidate
    if (!candidate) return
    this.candidate = null
    detachAndClose(candidate.ws)
  }

  private handleResume() {
    if (this.isIntentionallyClosed) return
    if (this.connected) {
      if (!this.serverAnswersPing) return
      if (this.dropIfDead()) return
      this.send('ping', {})
      return
    }
    // An attempt is already opening a socket: let it finish.
    if (this.attemptInFlight) return
    this.attemptNow()
  }

  /**
   * Try once right away without restarting the cycle: while waiting, the failure count is kept;
   * after giving up, a single failure gives up again. Only `retry()` grants a fresh budget.
   */
  private attemptNow() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.consecutiveFailures = MAX_CONSECUTIVE_FAILURES - 1
      this.callbacks.resetReconnect()
    }
    this.callbacks.setConnectionStatus('connecting')
    void this.openConnection()
  }

  private readonly onOnline = () => this.handleResume()
  private readonly onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    this.handleResume()
  }

  private addResumeListeners() {
    if (this.resumeListenersAttached || typeof window === 'undefined') return
    this.resumeListenersAttached = true
    window.addEventListener('online', this.onOnline)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange)
    }
  }

  private removeResumeListeners() {
    if (!this.resumeListenersAttached) return
    this.resumeListenersAttached = false
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
  }

  private startHeartbeat() {
    this.stopHeartbeat()
    this.pingTimer = setInterval(() => this.heartbeatTick(), PING_INTERVAL_MS)
  }

  private stopHeartbeat() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private handleConnected(serverVersion: string | null) {
    this.connected = true
    this.connectedAt = this.lastFrameAt = Date.now()
    this.attemptInFlight = false
    // consecutiveFailures is reset only once this socket proves stable (handleConnectedDrop).
    const sv = serverVersion?.trim()
    this.serverAnswersPing = !!sv
    this.serverVersion = sv || null
    this.callbacks.setServerVersion(this.serverVersion)
    this.callbacks.setConnectionStatus('connected')
    this.callbacks.resetReconnect()
    // The app re-requests its own queue filter when the status turns `connected`.
    this.restoreSession(null)
  }

  /**
   * Ask a fresh socket for everything the previous one carried: thread list, thread and
   * settings subscriptions, analytics, heartbeat.
   */
  private restoreSession(listQueue: string | null) {
    // Lists sent on the previous socket are never answered; do not wait for them.
    this.isLoadingMore = false
    this.dispatchFullList(listQueue)
    this.restoreThreadSearch()
    // Re-subscribe to previously tracked threads
    for (const threadId of this.subscriptionRefs.keys()) {
      const afterEventId = this.lastEventIds.get(threadId) ?? null
      const accessReason = this.subscriptionAccessReasons.get(threadId)
      this.send('thread.subscribe', {
        thread_id: threadId,
        after_event_id: afterEventId,
        ...(accessReason ? { access_reason: accessReason } : {}),
      })
    }
    this.resubscribeSettings()
    if (this.analyticsSubscribed) this.send('analytics.subscribe', { agent_id: this.agentId })
    this.startHeartbeat()
  }

  /** Re-run an active search on a fresh socket, unless the agent went back to an older SDK. */
  private restoreThreadSearch() {
    this.searchInFlight = null
    this.searchPending = null
    const search = this.threadSearch
    if (!search) return
    if (!supportsThreadSearch(this.serverVersion)) {
      this.clearThreadSearch()
      return
    }
    this.searchCursor = null
    this.callbacks.onThreadSearchStart(search.query, search.queue, false)
    this.dispatchSearch(false)
  }

  private onAttemptFailed(reason: string) {
    this.consecutiveFailures++
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      this.giveUp(reason)
      return
    }
    this.callbacks.setConnectionStatus('disconnected')
    this.scheduleReconnect(reconnectDelayMs(this.consecutiveFailures))
  }

  private giveUp(reason: string) {
    this.stopHeartbeat()
    this.abortPendingMessages(reason)
    this.abortPendingArtifacts(reason)
    this.abortPendingPublicSchema(reason)
    this.callbacks.setReconnectFailed()
    this.callbacks.setConnectionStatus('error', reason)
  }

  private scheduleReconnect(delayMs: number) {
    this.stopHeartbeat()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.callbacks.setConnectionStatus('connecting')
      void this.openConnection()
    }, delayMs)
  }

  private send(type: string, payload: unknown) {
    this.sendRaw({ id: crypto.randomUUID(), type, payload })
  }

  private withChannelMetadata(
    metadata: Record<string, unknown> | undefined
  ): Record<string, unknown> | undefined {
    const channel = (this.config.channel || 'dooers-platform').trim() || 'dooers-platform'
    const base = metadata ? { ...metadata } : {}
    if (!('channel' in base)) {
      base.channel = channel
    }
    if (this.config.channelMeta && !('channel_meta' in base)) {
      base.channel_meta = this.config.channelMeta
    }
    return Object.keys(base).length > 0 ? base : undefined
  }

  /** Browser time zone and locale for servers that read them (agents-server ≥ 0.31.0). */
  private withLocaleDefaults(chatContext: ChatContext | undefined): ChatContext | undefined {
    if (!supportsChatContext(this.serverVersion) || !supportsFrontierFeatures(this.serverVersion)) {
      return chatContext
    }
    let timezone = chatContext?.timezone
    let locale = chatContext?.locale
    try {
      timezone ||= Intl.DateTimeFormat().resolvedOptions().timeZone
    } catch {
      // Intl unavailable: leave it unset
    }
    if (!locale && typeof navigator !== 'undefined') locale = navigator.language
    return {
      ...(chatContext ?? {}),
      ...(timezone ? { timezone } : {}),
      ...(locale ? { locale } : {}),
    }
  }

  private toWireChatContext(chatContext: ChatContext | undefined): WireChatContext | undefined {
    const llmModel = chatContext?.llmModel?.trim()
    const reasoningEffort = chatContext?.reasoningEffort?.trim().toLowerCase()
    const timezone = chatContext?.timezone?.trim()
    const locale = chatContext?.locale?.trim()
    const out: WireChatContext = {}
    if (llmModel) out.llm_model = llmModel
    if (reasoningEffort) out.reasoning_effort = reasoningEffort
    if (timezone) out.timezone = timezone
    if (locale) out.locale = locale
    const connectors = wireConnectors(chatContext?.connectors)
    if (connectors && supportsChatConnectors(this.serverVersion)) out.connectors = connectors
    return Object.keys(out).length > 0 ? out : undefined
  }

  private sendRaw(frame: unknown) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify(frame))
  }

  /** Resolve relative URLs in event content parts against the agent's HTTP base. */
  private resolveEventUrls(events: ThreadEvent[]): ThreadEvent[] {
    if (!this.httpBaseUrl) return events
    const base = this.httpBaseUrl
    return events.map((event) => {
      if (!event.content?.some((p) => 'url' in p && p.url?.startsWith('/'))) return event
      return {
        ...event,
        content: event.content.map((part) =>
          'url' in part && part.url?.startsWith('/') ? { ...part, url: `${base}${part.url}` } : part
        ),
      }
    })
  }

  private resolveArtifactUrls(artifacts: ThreadArtifact[]): ThreadArtifact[] {
    if (!this.httpBaseUrl) return artifacts
    const base = this.httpBaseUrl
    return artifacts.map((artifact) => {
      if (!artifact.url?.startsWith('/')) return artifact
      return { ...artifact, url: `${base}${artifact.url}` }
    })
  }
}

interface WireChatContext {
  llm_model?: string
  reasoning_effort?: string
  timezone?: string
  locale?: string
  connectors?: { off: string[]; use: string[] }
}

/** Clean, unique slugs; ``undefined`` when there is nothing to send. */
function wireConnectors(
  connectors: ChatConnectors | undefined
): { off: string[]; use: string[] } | undefined {
  const clean = (slugs: string[] | undefined) => [
    ...new Set((slugs ?? []).map((slug) => slug?.trim()).filter((slug): slug is string => !!slug)),
  ]
  const off = clean(connectors?.off)
  const use = clean(connectors?.use)
  return off.length || use.length ? { off, use } : undefined
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
