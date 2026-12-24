import { createStore } from 'zustand/vanilla'
import { isUnqueuedQueueFilter } from './helpers/thread-queue'
import type {
  AnalyticsEvent,
  DisplayContentPart,
  MemoryPreferences,
  MemoryRecord,
  MemoryState,
  Run,
  SettingsItem,
  SkillRecord,
  SkillsState,
  Thread,
  ThreadEvent,
} from './types'
import { isSettingsFieldGroup } from './types'

type FormState = {
  values: Record<string, unknown>
  submitting: boolean
  submitted: boolean
  cancelled: boolean
}

/** Extract form states from form.response events to restore submitted/cancelled state. */
/** Merge wire content so a later frame (e.g. run_id patch) does not drop a hydrated ``url``. */
function mergeDisplayContentParts(
  prev: DisplayContentPart[] | undefined,
  next: DisplayContentPart[] | undefined
): DisplayContentPart[] | undefined {
  if (!next?.length) return prev
  if (!prev?.length) return next
  const out: DisplayContentPart[] = []
  const len = Math.max(prev.length, next.length)
  for (let i = 0; i < len; i++) {
    const p = prev[i]
    const n = next[i]
    if (!n) {
      if (p) out.push(p)
      continue
    }
    if (!p) {
      out.push(n)
      continue
    }
    if (p.type !== n.type) {
      out.push(n)
      continue
    }
    if (n.type === 'image' || n.type === 'audio' || n.type === 'document' || n.type === 'video') {
      const url = n.url ?? ('url' in p ? p.url : undefined)
      out.push({ ...p, ...n, ...(url ? { url } : {}) } as DisplayContentPart)
      continue
    }
    out.push(n)
  }
  return out
}

function mergeThreadEventById(prev: ThreadEvent, next: ThreadEvent): ThreadEvent {
  const content = mergeDisplayContentParts(prev.content, next.content)
  return {
    ...prev,
    ...next,
    // A finalized event (no ``streaming`` flag) ends the live stream of the draft it replaces.
    streaming: next.streaming,
    ...(content !== undefined ? { content } : {}),
  }
}

/** Append a streamed ``delta`` to the text (or reasoning) of ``event``. */
export function appendEventDelta(
  event: ThreadEvent,
  kind: 'text' | 'reasoning',
  delta: string
): ThreadEvent {
  if (kind === 'reasoning') {
    const current = typeof event.data?.text === 'string' ? (event.data.text as string) : ''
    return { ...event, data: { ...(event.data ?? {}), text: current + delta } }
  }
  const parts = event.content ? [...event.content] : []
  const index = parts.findIndex((part) => part.type === 'text')
  if (index >= 0) {
    const part = parts[index]
    if (part && part.type === 'text') parts[index] = { ...part, text: part.text + delta }
  } else {
    parts.push({ type: 'text', text: delta })
  }
  return { ...event, content: parts }
}

const EMPTY_MEMORY: MemoryState = {
  items: [],
  available: false,
  canManageWorkspace: false,
  loaded: false,
  isLoading: false,
  hasMore: false,
  cursor: null,
  query: '',
  prefs: null,
}

const EMPTY_SKILLS: SkillsState = {
  items: [],
  available: false,
  canManageWorkspace: false,
  canManageAgent: false,
  inWorkspace: false,
  filesEnabled: false,
  storageUsedBytes: 0,
  storageLimitBytes: 0,
  loaded: false,
  isLoading: false,
}

const SKILL_SCOPE_ORDER: Record<string, number> = { agent: 0, user: 1, workspace: 2 }

/** The agent's own first, then personal, then the workspace's; most recently changed first inside each. */
function sortSkills(items: SkillRecord[]): SkillRecord[] {
  return [...items].sort((a, b) =>
    a.scope !== b.scope
      ? (SKILL_SCOPE_ORDER[a.scope] ?? 3) - (SKILL_SCOPE_ORDER[b.scope] ?? 3)
      : b.updatedAt.localeCompare(a.updatedAt)
  )
}

function sortMemories(items: MemoryRecord[]): MemoryRecord[] {
  return [...items].sort((a, b) =>
    a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : b.updatedAt.localeCompare(a.updatedAt)
  )
}

function eventTime(event: ThreadEvent): number {
  const time = Date.parse(event.createdAt)
  return Number.isFinite(time) ? time : 0
}

/** Index where ``event`` belongs so the list stays ordered by ``createdAt``, then id. */
function insertionIndex(events: ThreadEvent[], event: ThreadEvent): number {
  const time = eventTime(event)
  for (let i = 0; i < events.length; i++) {
    const current = events[i]
    if (!current) continue
    const other = eventTime(current)
    if (other > time) return i
    if (other === time && current.id > event.id) return i
  }
  return events.length
}

/**
 * Merge by id, then place events the buffer did not have yet at their
 * timestamp. In-place updates stay put. A queue-change marker (or a snapshot
 * that arrives after live appends) must not sit after older history.
 */
function insertEventsChronologically(
  existing: ThreadEvent[],
  incoming: ThreadEvent[]
): ThreadEvent[] {
  if (incoming.length === 0) return existing
  const byId = new Map(existing.map((event) => [event.id, event]))
  let next = existing
  let mutated = false
  const fresh: ThreadEvent[] = []

  for (const event of incoming) {
    const prev = byId.get(event.id)
    if (prev) {
      const merged = mergeThreadEventById(prev, event)
      if (merged !== prev) {
        if (!mutated) {
          next = existing.slice()
          mutated = true
        }
        const index = next.findIndex((item) => item.id === event.id)
        if (index >= 0) next[index] = merged
        byId.set(event.id, merged)
      }
      continue
    }
    fresh.push(event)
    byId.set(event.id, event)
  }

  if (fresh.length === 0) return mutated ? next : existing
  const base = mutated ? next : existing.slice()
  for (const event of fresh) {
    base.splice(insertionIndex(base, event), 0, event)
  }
  return base
}

function withPreservedAccess(previous: Thread | undefined, next: Thread): Thread {
  if (next.access == null && previous?.access) {
    return { ...next, access: previous.access }
  }
  return next
}

function threadMatchesListQueue(thread: Thread, queue: string | null): boolean {
  if (!queue) return true
  if (isUnqueuedQueueFilter(queue)) return !thread.queue
  return thread.queue === queue
}

/** Keep the thread in the sidebar only when it matches the active list filter. */
function listOrderAfterUpsert(order: string[], thread: Thread, queue: string | null): string[] {
  const matches = threadMatchesListQueue(thread, queue)
  const inOrder = order.includes(thread.id)
  if (matches) return inOrder ? order : [thread.id, ...order]
  return inOrder ? order.filter((id) => id !== thread.id) : order
}

function extractFormStates(
  events: ThreadEvent[],
  existing: Record<string, FormState>
): Record<string, FormState> {
  let result = existing
  for (const e of events) {
    if (e.type === 'form.response' && e.data) {
      const formEventId = e.data.form_event_id as string
      if (formEventId && !result[formEventId]) {
        const cancelled = (e.data.cancelled as boolean) ?? false
        const values = (e.data.values as Record<string, unknown>) ?? {}
        result = {
          ...result,
          [formEventId]: { values, submitting: false, submitted: !cancelled, cancelled },
        }
      }
    }
  }
  return result
}

export interface AgentActions {
  setConnectionStatus: (status: AgentState['connection']['status'], error?: string) => void
  setServerVersion: (version: string | null) => void
  setSendError: (message: string | null) => void
  setReconnectFailed: () => void
  resetReconnect: () => void
  onThreadList: (
    threads: Thread[],
    cursor?: string | null,
    totalCount?: number,
    queue?: string | null,
    /** Keep live upserts newer than this (ms). Omit to replace the list as-is. */
    upsertedAfter?: number | null
  ) => void
  onThreadListAppend: (threads: Thread[], cursor?: string | null, totalCount?: number) => void
  onThreadUpsert: (thread: Thread) => void
  onThreadDeleted: (threadId: string) => void
  /** A title search was sent; ``append`` keeps the current results (load more). */
  onThreadSearchStart: (query: string, queue: string | null, append: boolean) => void
  onThreadSearchResult: (
    query: string,
    threads: Thread[],
    cursor: string | null,
    totalCount: number,
    append: boolean
  ) => void
  clearThreadSearch: () => void
  onThreadSnapshot: (thread: Thread, events: ThreadEvent[], runs: Run[], hasMore?: boolean) => void
  onEventAppend: (threadId: string, events: ThreadEvent[]) => void
  reconcileEvents: (
    threadId: string,
    events: ThreadEvent[],
    resolvedClientEventIds: string[]
  ) => void
  onEventListResult: (
    threadId: string,
    events: ThreadEvent[],
    cursor: string | null,
    hasMore: boolean
  ) => void
  onRunUpsert: (run: Run) => void
  /** Streaming text for an event announced with ``streaming: true`` (unknown events are ignored). */
  onEventDelta: (
    threadId: string,
    eventId: string,
    kind: 'text' | 'reasoning',
    delta: string
  ) => void
  onMemoryListStart: (query: string, append: boolean) => void
  onMemoryList: (
    items: MemoryRecord[],
    meta: {
      cursor: string | null
      hasMore: boolean
      available: boolean
      canManageWorkspace: boolean
    },
    append: boolean
  ) => void
  onMemoryUpsert: (memory: MemoryRecord) => void
  onMemoryDeleted: (memoryId: string) => void
  onMemoryPrefs: (prefs: MemoryPreferences, available: boolean) => void
  onSkillListStart: () => void
  onSkillList: (
    items: SkillRecord[],
    meta: {
      available: boolean
      canManageWorkspace: boolean
      canManageAgent: boolean
      inWorkspace: boolean
      filesEnabled?: boolean
      storageUsedBytes?: number
      storageLimitBytes?: number
    }
  ) => void
  onSkillUpsert: (skill: SkillRecord) => void
  onSkillDeleted: (skillId: string) => void
  addOptimistic: (threadId: string, event: ThreadEvent, clientEventId: string) => void
  removeOptimistic: (threadId: string, clientEventId: string) => void
  addSubscription: (threadId: string) => void
  removeSubscription: (threadId: string) => void
  onSettingsSnapshot: (fields: SettingsItem[], updatedAt: string) => void
  onSettingsPatch: (fieldId: string, value: unknown, updatedAt: string) => void
  onFeedbackAck: (targetId: string, feedback: 'like' | 'dislike' | 'clear') => void
  rememberFeedback: (entries: Array<{ targetId: string; feedback: 'like' | 'dislike' }>) => void
  onAnalyticsEvent: (event: AnalyticsEvent) => void
  resetAnalytics: () => void
  initFormState: (formEventId: string, defaults: Record<string, unknown>) => void
  setFormValue: (formEventId: string, fieldName: string, value: unknown) => void
  setFormSubmitting: (formEventId: string, submitting: boolean) => void
  setFormSubmitted: (formEventId: string) => void
  setFormCancelled: (formEventId: string) => void
}

/** Results of the active ``thread.search``, kept apart from the sidebar's ``thread.list``. */
export interface ThreadSearchState {
  query: string
  queue: string | null
  threads: Thread[]
  cursor: string | null
  hasMore: boolean
  totalCount: number
  isLoading: boolean
}

export interface AgentState {
  connection: {
    status: 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'
    error: string | null
    /** agents-server version from connect ack (null = legacy runtime without version). */
    serverVersion: string | null
    /** Last server rejection for ``event.create`` / send (e.g. upload ref not found). */
    sendError: string | null
    reconnectAttempts: number
    reconnectFailed: boolean
  }
  threads: Record<string, Thread>
  threadOrder: string[]
  threadListCursor: string | null
  threadListHasMore: boolean
  threadListTotalCount: number
  /** Active ``thread.list`` queue filter (null = all). */
  threadListQueue: string | null
  /** When each thread last arrived via ``thread.upsert`` (ms). */
  threadUpsertedAt: Record<string, number>
  threadSearch: ThreadSearchState | null
  events: Record<string, ThreadEvent[]>
  eventPagination: Record<string, { cursor: string | null; hasMore: boolean }>
  optimistic: Record<string, ThreadEvent[]>
  optimisticKeys: Record<string, string[]>
  runs: Record<string, Run[]>
  settings: {
    fields: SettingsItem[]
    updatedAt: string | null
    isLoading: boolean
  }
  feedback: Record<string, 'like' | 'dislike'>
  /** Votes cancelled in this session, so a late restore does not turn them back on. */
  clearedFeedback: Record<string, true>
  analytics: {
    events: AnalyticsEvent[]
    counters: {
      totalRequests: number
      feedbackLikes: number
      feedbackDislikes: number
    }
  }
  formStates: Record<string, FormState>
  subscriptions: Set<string>
  loadingThreads: Set<string>
  /** Long-term memory of the connected user (agents-server ≥ 0.31.0). */
  memory: MemoryState
  /** Skills people added to this agent (agents-server ≥ 0.43.0). Built-in skills are never listed. */
  skills: SkillsState
  /** Reminders / recurring tasks of the connected user (agents-server ≥ 0.31.0). */
  actions: AgentActions
}

export type AgentStore = ReturnType<typeof createAgentStore>

export function createAgentStore() {
  return createStore<AgentState>()((set) => ({
    connection: {
      status: 'idle',
      error: null,
      serverVersion: null,
      sendError: null,
      reconnectAttempts: 0,
      reconnectFailed: false,
    },
    threads: {},
    threadOrder: [],
    threadListCursor: null,
    threadListHasMore: false,
    threadListTotalCount: 0,
    threadListQueue: null,
    threadUpsertedAt: {},
    threadSearch: null,
    events: {},
    eventPagination: {},
    optimistic: {},
    optimisticKeys: {},
    runs: {},
    settings: {
      fields: [],
      updatedAt: null,
      isLoading: true,
    },
    feedback: {},
    clearedFeedback: {},
    formStates: {},
    analytics: {
      events: [],
      counters: { totalRequests: 0, feedbackLikes: 0, feedbackDislikes: 0 },
    },
    subscriptions: new Set(),
    loadingThreads: new Set(),
    memory: EMPTY_MEMORY,
    skills: EMPTY_SKILLS,

    actions: {
      setConnectionStatus: (status, error) =>
        set((s) => ({
          connection: {
            ...s.connection,
            status,
            error: error ?? null,
            ...(status === 'connected' ? { sendError: null } : {}),
            ...(status === 'connecting' ? { serverVersion: null } : {}),
          },
        })),

      setServerVersion: (version) =>
        set((s) => ({
          connection: { ...s.connection, serverVersion: version },
        })),

      setSendError: (message) =>
        set((s) => ({
          connection: { ...s.connection, sendError: message },
        })),

      setReconnectFailed: () =>
        set((s) => ({
          connection: { ...s.connection, reconnectFailed: true },
        })),

      resetReconnect: () =>
        set((s) => ({
          connection: { ...s.connection, reconnectAttempts: 0, reconnectFailed: false },
        })),

      onThreadList: (threads, cursor, totalCount, queue, upsertedAfter) =>
        set((s) => {
          const activeQueue = queue ?? null
          const cutoff = upsertedAfter ?? null
          const map: Record<string, Thread> = {}
          const order: string[] = []
          const seen = new Set<string>()
          for (const incoming of threads) {
            const upsertedAt = s.threadUpsertedAt[incoming.id] ?? 0
            const live = s.threads[incoming.id]
            const next = cutoff != null && live && upsertedAt > cutoff ? live : incoming
            if (!threadMatchesListQueue(next, activeQueue)) continue
            map[next.id] = next
            order.push(next.id)
            seen.add(next.id)
          }
          if (cutoff != null) {
            const fresh = Object.values(s.threads)
              .filter((thread) => {
                const upsertedAt = s.threadUpsertedAt[thread.id] ?? 0
                return (
                  upsertedAt > cutoff &&
                  !seen.has(thread.id) &&
                  threadMatchesListQueue(thread, activeQueue)
                )
              })
              .sort((a, b) => (s.threadUpsertedAt[b.id] ?? 0) - (s.threadUpsertedAt[a.id] ?? 0))
            for (const thread of fresh) map[thread.id] = thread
            order.unshift(...fresh.map((thread) => thread.id))
          }
          for (const id of s.subscriptions) {
            if (!map[id] && s.threads[id]) {
              map[id] = s.threads[id]
            }
          }
          return {
            threads: map,
            threadOrder: order,
            threadListCursor: cursor ?? null,
            threadListHasMore: cursor != null,
            threadListTotalCount: totalCount ?? 0,
            threadListQueue: activeQueue,
          }
        }),

      onThreadListAppend: (threads, cursor) =>
        set((s) => {
          const map = { ...s.threads }
          const order = [...s.threadOrder]
          for (const t of threads) {
            if (!map[t.id]) {
              order.push(t.id)
            }
            map[t.id] = t
          }
          return {
            threads: map,
            threadOrder: order,
            threadListCursor: cursor ?? null,
            threadListHasMore: cursor != null,
          }
        }),

      onThreadUpsert: (thread) =>
        set((s) => {
          const next = withPreservedAccess(s.threads[thread.id], thread)
          const threads = { ...s.threads, [thread.id]: next }
          const threadOrder = listOrderAfterUpsert(s.threadOrder, next, s.threadListQueue)
          // A search result shows the fresh title, but a new thread does not join it.
          const threadSearch =
            s.threadSearch?.threads.some((t) => t.id === thread.id) === true
              ? {
                  ...s.threadSearch,
                  threads: s.threadSearch.threads.map((t) => (t.id === thread.id ? next : t)),
                }
              : s.threadSearch
          return {
            threads,
            threadOrder,
            threadUpsertedAt: { ...s.threadUpsertedAt, [thread.id]: Date.now() },
            threadSearch,
          }
        }),

      onThreadDeleted: (threadId) =>
        set((s) => {
          const { [threadId]: _, ...threads } = s.threads
          const { [threadId]: _upserted, ...threadUpsertedAt } = s.threadUpsertedAt
          const { [threadId]: _e, ...events } = s.events
          const { [threadId]: _r, ...runs } = s.runs
          const { [threadId]: _o, ...optimistic } = s.optimistic
          const { [threadId]: _k, ...optimisticKeys } = s.optimisticKeys
          const { [threadId]: _p, ...eventPagination } = s.eventPagination
          const threadOrder = s.threadOrder.filter((id) => id !== threadId)
          const threadSearch = s.threadSearch
            ? {
                ...s.threadSearch,
                threads: s.threadSearch.threads.filter((t) => t.id !== threadId),
              }
            : null
          const subscriptions = new Set(s.subscriptions)
          subscriptions.delete(threadId)
          const loadingThreads = new Set(s.loadingThreads)
          loadingThreads.delete(threadId)
          // Clean up form states for events belonging to this thread
          const deletedEvents = s.events[threadId] ?? []
          const deletedEventIds = new Set(deletedEvents.map((e) => e.id))
          const formStates = { ...s.formStates }
          for (const key of Object.keys(formStates)) {
            if (deletedEventIds.has(key)) {
              delete formStates[key]
            }
          }
          return {
            threads,
            threadOrder,
            threadUpsertedAt,
            events,
            runs,
            optimistic,
            optimisticKeys,
            eventPagination,
            subscriptions,
            loadingThreads,
            formStates,
            threadSearch,
          }
        }),

      onThreadSearchStart: (query, queue, append) =>
        set((s) => ({
          threadSearch:
            append && s.threadSearch
              ? { ...s.threadSearch, isLoading: true }
              : {
                  query,
                  queue,
                  threads: [],
                  cursor: null,
                  hasMore: false,
                  totalCount: 0,
                  isLoading: true,
                },
        })),

      onThreadSearchResult: (query, threads, cursor, totalCount, append) =>
        set((s) => {
          const previous = append && s.threadSearch ? s.threadSearch : null
          const seen = new Set(previous?.threads.map((t) => t.id))
          return {
            threadSearch: {
              query,
              queue: s.threadSearch?.queue ?? null,
              threads: previous
                ? [...previous.threads, ...threads.filter((t) => !seen.has(t.id))]
                : threads,
              cursor,
              hasMore: cursor != null,
              // Cursor pages carry no total; the first page's count stands.
              totalCount: previous ? previous.totalCount : totalCount,
              isLoading: false,
            },
          }
        }),

      clearThreadSearch: () => set({ threadSearch: null }),

      onThreadSnapshot: (thread, snapshotEvents, runs, hasMore = false) =>
        set((s) => {
          const threads = { ...s.threads, [thread.id]: thread }
          const threadOrder = listOrderAfterUpsert(s.threadOrder, thread, s.threadListQueue)
          const loadingThreads = new Set(s.loadingThreads)
          loadingThreads.delete(thread.id)

          // Live appends can arrive before the snapshot (or a queue move can
          // resubscribe). Place snapshot rows by createdAt instead of appending
          // history after the tail the socket already has.
          const existing = s.events[thread.id] ?? []
          const mergedEvents = insertEventsChronologically(existing, snapshotEvents)

          // Snapshot is authoritative — clear optimistic state for this thread.
          const optimistic = { ...s.optimistic }
          const optimisticKeys = { ...s.optimisticKeys }
          delete optimistic[thread.id]
          delete optimisticKeys[thread.id]

          return {
            threads,
            threadOrder,
            events: { ...s.events, [thread.id]: mergedEvents },
            runs: { ...s.runs, [thread.id]: runs },
            optimistic,
            optimisticKeys,
            eventPagination: {
              ...s.eventPagination,
              [thread.id]: {
                cursor: snapshotEvents[0]?.id ?? null,
                hasMore,
              },
            },
            loadingThreads,
            formStates: extractFormStates(mergedEvents, s.formStates),
          }
        }),

      onEventAppend: (threadId, newEvents) =>
        set((s) => {
          const existing = s.events[threadId] ?? []
          return {
            events: { ...s.events, [threadId]: insertEventsChronologically(existing, newEvents) },
            formStates: extractFormStates(newEvents, s.formStates),
          }
        }),

      reconcileEvents: (threadId, newEvents, resolvedClientEventIds) =>
        set((s) => {
          const existing = s.events[threadId] ?? []
          const merged = insertEventsChronologically(existing, newEvents)

          // Remove reconciled optimistic events
          let optEvents = s.optimistic[threadId] ?? []
          let optKeys = s.optimisticKeys[threadId] ?? []
          for (const clientEventId of resolvedClientEventIds) {
            const idx = optKeys.indexOf(clientEventId)
            if (idx >= 0) {
              optEvents = [...optEvents]
              optEvents.splice(idx, 1)
              optKeys = [...optKeys]
              optKeys.splice(idx, 1)
            }
          }

          return {
            events: { ...s.events, [threadId]: merged },
            optimistic: { ...s.optimistic, [threadId]: optEvents },
            optimisticKeys: { ...s.optimisticKeys, [threadId]: optKeys },
          }
        }),

      onEventListResult: (threadId, olderEvents, cursor, hasMore) =>
        set((s) => {
          const existing = s.events[threadId] ?? []
          return {
            events: {
              ...s.events,
              [threadId]: insertEventsChronologically(existing, olderEvents),
            },
            eventPagination: {
              ...s.eventPagination,
              [threadId]: { cursor, hasMore },
            },
          }
        }),

      onRunUpsert: (run) =>
        set((s) => {
          const existing = s.runs[run.threadId] ?? []
          const idx = existing.findIndex((r) => r.id === run.id)
          const updated =
            idx >= 0 ? existing.map((r) => (r.id === run.id ? run : r)) : [...existing, run]
          return { runs: { ...s.runs, [run.threadId]: updated } }
        }),

      onEventDelta: (threadId, eventId, kind, delta) =>
        set((s) => {
          const existing = s.events[threadId]
          if (!existing) return s
          const index = existing.findIndex((event) => event.id === eventId)
          if (index < 0) return s
          const current = existing[index]
          if (!current) return s
          const next = existing.slice()
          next[index] = appendEventDelta(current, kind, delta)
          return { events: { ...s.events, [threadId]: next } }
        }),

      onMemoryListStart: (query, append) =>
        set((s) => ({
          memory: { ...s.memory, isLoading: true, query, ...(append ? {} : { cursor: null }) },
        })),

      onMemoryList: (items, meta, append) =>
        set((s) => {
          const merged = append
            ? [
                ...s.memory.items,
                ...items.filter((m) => !s.memory.items.some((x) => x.id === m.id)),
              ]
            : items
          return {
            memory: {
              ...s.memory,
              items: merged,
              available: meta.available,
              canManageWorkspace: meta.canManageWorkspace,
              hasMore: meta.hasMore,
              cursor: meta.cursor,
              loaded: true,
              isLoading: false,
            },
          }
        }),

      onMemoryUpsert: (memory) =>
        set((s) => {
          const others = s.memory.items.filter((m) => m.id !== memory.id)
          return { memory: { ...s.memory, items: sortMemories([memory, ...others]) } }
        }),

      onMemoryDeleted: (memoryId) =>
        set((s) => ({
          memory: { ...s.memory, items: s.memory.items.filter((m) => m.id !== memoryId) },
        })),

      onMemoryPrefs: (prefs, available) =>
        set((s) => ({
          memory: {
            ...s.memory,
            prefs,
            available: s.memory.loaded ? s.memory.available : available,
          },
        })),

      onSkillListStart: () => set((s) => ({ skills: { ...s.skills, isLoading: true } })),

      onSkillList: (items, meta) =>
        set(() => ({
          skills: {
            items: sortSkills(items),
            available: meta.available,
            canManageWorkspace: meta.canManageWorkspace,
            canManageAgent: meta.canManageAgent,
            inWorkspace: meta.inWorkspace,
            filesEnabled: !!meta.filesEnabled,
            storageUsedBytes: meta.storageUsedBytes ?? 0,
            storageLimitBytes: meta.storageLimitBytes ?? 0,
            loaded: true,
            isLoading: false,
          },
        })),

      onSkillUpsert: (skill) =>
        set((s) => {
          const others = s.skills.items.filter((x) => x.id !== skill.id)
          return { skills: { ...s.skills, items: sortSkills([skill, ...others]) } }
        }),

      onSkillDeleted: (skillId) =>
        set((s) => ({
          skills: { ...s.skills, items: s.skills.items.filter((x) => x.id !== skillId) },
        })),

      addOptimistic: (threadId, event, clientEventId) =>
        set((s) => ({
          optimistic: {
            ...s.optimistic,
            [threadId]: [...(s.optimistic[threadId] ?? []), event],
          },
          optimisticKeys: {
            ...s.optimisticKeys,
            [threadId]: [...(s.optimisticKeys[threadId] ?? []), clientEventId],
          },
        })),

      removeOptimistic: (threadId, clientEventId) =>
        set((s) => {
          const keys = s.optimisticKeys[threadId] ?? []
          const idx = keys.indexOf(clientEventId)
          if (idx < 0) return s
          const newKeys = [...keys]
          newKeys.splice(idx, 1)
          const newEvents = [...(s.optimistic[threadId] ?? [])]
          newEvents.splice(idx, 1)
          return {
            optimistic: { ...s.optimistic, [threadId]: newEvents },
            optimisticKeys: { ...s.optimisticKeys, [threadId]: newKeys },
          }
        }),

      addSubscription: (threadId) =>
        set((s) => {
          const subscriptions = new Set(s.subscriptions)
          subscriptions.add(threadId)
          const loadingThreads = new Set(s.loadingThreads)
          const alreadyHadEvents = (s.events[threadId]?.length ?? 0) > 0
          if (!alreadyHadEvents) {
            loadingThreads.add(threadId)
          }
          return { subscriptions, loadingThreads }
        }),

      removeSubscription: (threadId) =>
        set((s) => {
          const subscriptions = new Set(s.subscriptions)
          subscriptions.delete(threadId)
          const loadingThreads = new Set(s.loadingThreads)
          loadingThreads.delete(threadId)
          return { subscriptions, loadingThreads }
        }),

      onSettingsSnapshot: (fields, updatedAt) =>
        set(() => ({
          settings: { fields, updatedAt, isLoading: false },
        })),

      onSettingsPatch: (fieldId, value, updatedAt) =>
        set((s) => ({
          settings: {
            ...s.settings,
            updatedAt,
            fields: s.settings.fields.map((item) => {
              if (isSettingsFieldGroup(item)) {
                const hasField = item.fields.some((f) => f.id === fieldId)
                if (hasField) {
                  return {
                    ...item,
                    fields: item.fields.map((f) => (f.id === fieldId ? { ...f, value } : f)),
                  }
                }
                return item
              }
              return item.id === fieldId ? { ...item, value } : item
            }),
          },
        })),

      onFeedbackAck: (targetId, feedback) =>
        set((s) => {
          if (feedback === 'clear') {
            const next = { ...s.feedback }
            delete next[targetId]
            return {
              feedback: next,
              clearedFeedback: { ...s.clearedFeedback, [targetId]: true },
            }
          }
          const clearedFeedback = { ...s.clearedFeedback }
          delete clearedFeedback[targetId]
          return {
            feedback: { ...s.feedback, [targetId]: feedback },
            clearedFeedback,
          }
        }),

      rememberFeedback: (entries) =>
        set((s) => {
          const feedback = { ...s.feedback }
          for (const entry of entries) {
            if (s.clearedFeedback[entry.targetId] || feedback[entry.targetId]) continue
            feedback[entry.targetId] = entry.feedback
          }
          return { feedback }
        }),

      onAnalyticsEvent: (event) =>
        set((s) => {
          const events = [...s.analytics.events, event]
          const trimmed = events.length > 50 ? events.slice(-50) : events
          const counters = { ...s.analytics.counters }
          if (event.event === 'feedback.like') {
            counters.feedbackLikes += 1
          } else if (event.event === 'feedback.dislike') {
            counters.feedbackDislikes += 1
          } else {
            counters.totalRequests += 1
          }
          return { analytics: { events: trimmed, counters } }
        }),

      resetAnalytics: () =>
        set(() => ({
          analytics: {
            events: [],
            counters: { totalRequests: 0, feedbackLikes: 0, feedbackDislikes: 0 },
          },
        })),
      initFormState: (formEventId, defaults) =>
        set((s) => {
          if (s.formStates[formEventId]) return s
          return {
            formStates: {
              ...s.formStates,
              [formEventId]: {
                values: defaults,
                submitting: false,
                submitted: false,
                cancelled: false,
              },
            },
          }
        }),
      setFormSubmitting: (formEventId, submitting) =>
        set((s) => {
          const existing = s.formStates[formEventId]
          if (!existing) return s
          return {
            formStates: {
              ...s.formStates,
              [formEventId]: { ...existing, submitting },
            },
          }
        }),
      setFormValue: (formEventId, fieldName, value) =>
        set((s) => {
          const existing = s.formStates[formEventId]
          if (!existing || existing.submitted || existing.cancelled) return s
          return {
            formStates: {
              ...s.formStates,
              [formEventId]: {
                ...existing,
                values: { ...existing.values, [fieldName]: value },
              },
            },
          }
        }),
      setFormSubmitted: (formEventId) =>
        set((s) => {
          const existing = s.formStates[formEventId]
          if (!existing) return s
          return {
            formStates: {
              ...s.formStates,
              [formEventId]: { ...existing, submitting: false, submitted: true },
            },
          }
        }),
      setFormCancelled: (formEventId) =>
        set((s) => {
          const existing = s.formStates[formEventId]
          if (!existing) return s
          return {
            formStates: {
              ...s.formStates,
              [formEventId]: { ...existing, submitting: false, cancelled: true },
            },
          }
        }),
    },
  }))
}
