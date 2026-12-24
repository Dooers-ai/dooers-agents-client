// --- Send content parts (client → server, used in send()) ---

export interface TextSendPart {
  type: 'text'
  text: string
}

export interface AudioSendPart {
  type: 'audio'
  refId: string
  duration?: number
  /** Original name from upload; required for durable blob keys when the server resolves ``ref_id`` from storage. */
  filename?: string
  mimeType?: string
  /** When the upload response included a URL (persisted attachment). */
  url?: string
}

export interface ImageSendPart {
  type: 'image'
  refId: string
  filename?: string
  mimeType?: string
  /** When the upload response included a fetchable URL (persisted chat attachment). */
  url?: string
}

export interface DocumentSendPart {
  type: 'document'
  refId: string
  filename?: string
  mimeType?: string
  /** When the upload response included a URL (persisted attachment). */
  url?: string
}

/** A video attachment. Only agents that accept ``video`` (agents-server 0.38.0+, opt-in) take it. */
export interface VideoSendPart {
  type: 'video'
  refId: string
  filename?: string
  mimeType?: string
  /** When the upload response included a URL (persisted attachment). */
  url?: string
  sizeBytes?: number
  duration?: number
}

export type SendContentPart =
  | TextSendPart
  | AudioSendPart
  | ImageSendPart
  | DocumentSendPart
  | VideoSendPart

/** Per-turn execution hints sent on ``event.create`` as ``chat_context``. */
export interface ChatContext {
  llmModel?: string
  reasoningEffort?: string
  /** IANA time zone (``America/Sao_Paulo``). ``sendMessage`` fills the browser's by default. */
  timezone?: string
  /** BCP 47 locale (``pt-BR``). ``sendMessage`` fills the browser's by default. */
  locale?: string
  /**
   * The person's connector switches for this conversation (connector slugs). ``off``: turned off,
   * their tools are left out. ``use``: called with ``@`` in this message. Sent only to servers
   * that apply them (``supportsChatConnectors``); send the conversation's switches on every turn.
   */
  connectors?: ChatConnectors
}

/** Connector slugs the person turned off, or called with ``@``, in the conversation. */
export interface ChatConnectors {
  off?: string[]
  use?: string[]
}

/** Reserved settings field id: SELECT options are the chat model catalog. */
export const LLM_MODELS_FIELD_ID = 'llm_models'

// --- Display content parts (server → client, rendered in chat) ---

export interface TextDisplayPart {
  type: 'text'
  text: string
}

export interface AudioDisplayPart {
  type: 'audio'
  url?: string
  mimeType?: string
  duration?: number
  filename?: string
  /** Upload ref when present on the wire (replay / blob key correlation). */
  refId?: string
}

export interface ImageDisplayPart {
  type: 'image'
  url?: string
  mimeType?: string
  width?: number
  height?: number
  alt?: string
  filename?: string
  refId?: string
}

export interface DocumentDisplayPart {
  type: 'document'
  url?: string
  filename?: string
  mimeType?: string
  sizeBytes?: number
  refId?: string
}

export interface VideoDisplayPart {
  type: 'video'
  url?: string
  filename?: string
  mimeType?: string
  sizeBytes?: number
  duration?: number
  refId?: string
}

export type DisplayContentPart =
  | TextDisplayPart
  | AudioDisplayPart
  | ImageDisplayPart
  | DocumentDisplayPart
  | VideoDisplayPart

// Backward-compatible aliases
export type ContentPart = SendContentPart
export type TextPart = TextSendPart
export type ImagePart = ImageSendPart
export type DocumentPart = DocumentSendPart
export type VideoPart = VideoSendPart
export type AudioPart = AudioSendPart

// --- Form element types (content parts for form events) ---

export interface FormOption {
  value: string
  label: string
}

export interface FormTextElement {
  type: 'text_input'
  name: string
  label: string
  order: number
  required: boolean
  disabled: boolean
  placeholder: string | null
  default: string | null
  inputType: 'text' | 'password' | 'email' | 'number' | 'date'
}

export interface FormTextareaElement {
  type: 'textarea_input'
  name: string
  label: string
  order: number
  required: boolean
  disabled: boolean
  placeholder: string | null
  default: string | null
  rows: number | null
}

export interface FormSelectElement {
  type: 'select_input'
  name: string
  label: string
  options: FormOption[]
  order: number
  required: boolean
  disabled: boolean
  default: string | null
  placeholder: string | null
}

export interface FormRadioElement {
  type: 'radio_input'
  name: string
  label: string
  options: FormOption[]
  order: number
  required: boolean
  disabled: boolean
  default: string | null
  variant: 'native' | 'button'
}

export interface FormCheckboxElement {
  type: 'checkbox_input'
  name: string
  label: string
  options: FormOption[]
  order: number
  required: boolean
  disabled: boolean
  default: string[] | null
  variant: 'native' | 'button'
}

export interface FormFileElement {
  type: 'file_input'
  name: string
  label: string
  uploadUrl: string
  order: number
  required: boolean
  disabled: boolean
  accept: string | null
  multiple: boolean
}

export type FormElement =
  | FormTextElement
  | FormTextareaElement
  | FormSelectElement
  | FormRadioElement
  | FormCheckboxElement
  | FormFileElement

export type FormSize = 'small' | 'medium' | 'large'

export interface FormEventData {
  message: string
  elements: FormElement[]
  submitLabel: string
  cancelLabel: string
  size: FormSize
}

export interface FormResponseEventData {
  formEventId: string
  cancelled: boolean
  values: Record<string, unknown>
}

export type CardVariant = 'product' | 'image' | 'article' | 'profile' | 'place' | 'generic'

export interface CarouselCard {
  title: string
  variant: CardVariant
  id?: string
  description?: string
  imageUrl?: string
  imageAlt?: string
  url?: string
  price?: number
  originalPrice?: number
  currency?: string
  installments?: string
  rating?: number
  reviewCount?: number
  seller?: string
  logoUrl?: string
  source?: string
  role?: string
  address?: string
  badges?: string[]
  actions?: { label: string; url: string }[]
}

export interface CarouselEventData {
  version: 1
  message?: string
  items: CarouselCard[]
}

export type ChartType =
  | 'bar'
  | 'bar_horizontal'
  | 'stacked_bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'donut'
  | 'scatter'

export type ChartSize = 'small' | 'medium' | 'large'

export interface ChartSeries {
  key: string
  label: string | null
  color: string | null
}

export type ChartDataRow = Record<string, string | number | null>

export interface ChartEventData {
  title: string
  message: string
  chartType: ChartType
  size: ChartSize
  xKey: string
  yKeys: string[]
  data: ChartDataRow[]
  series: ChartSeries[]
  xLabel: string | null
  yLabel: string | null
}

export type Actor = 'user' | 'assistant' | 'system' | 'tool'
export type EventType =
  | 'message'
  | 'reasoning'
  | 'run.started'
  | 'run.finished'
  | 'tool.call'
  | 'tool.result'
  | 'tool.transaction'
  | 'form'
  | 'form.response'
  | 'chart'
  | 'carousel'
  | 'connector.interaction'
  | 'thread.update'
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'canceled'
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'

export interface User {
  userId: string
  userName?: string | null
  userEmail?: string | null
  userMobileNumber?: string | null
  userWhatsappNumber?: string | null
  identityIds?: string[]
  systemRole: string
  organizationRole: string
  workspaceRole: string
}

export interface ThreadAccess {
  read: boolean
  write: boolean
  manage: boolean
}

export interface Thread {
  id: string
  agentId: string
  organizationId: string
  workspaceId: string
  owner: User
  users: User[]
  title: string | null
  metadata: Record<string, unknown> | null
  queue?: string | null
  createdAt: string
  updatedAt: string
  lastEventAt: string
  access?: ThreadAccess | null
}

export type ArtifactDirection = 'in' | 'out'
export type ArtifactKind = 'audio' | 'image' | 'document'

export interface ThreadArtifact {
  eventId: string
  direction: ArtifactDirection
  kind: ArtifactKind
  filename?: string | null
  mimeType?: string | null
  url?: string | null
  refId?: string | null
  createdAt: string
  userId?: string | null
  userName?: string | null
}

export interface ThreadEvent {
  id: string
  threadId: string
  runId: string | null
  type: EventType
  actor: Actor
  author: string | null
  user?: User
  content?: DisplayContentPart[]
  data?: Record<string, unknown>
  createdAt: string
  clientEventId?: string
  /** True while the assistant is still generating this message (token streaming). */
  streaming?: boolean
}

export interface Run {
  id: string
  threadId: string
  agentId: string | null
  status: RunStatus
  startedAt: string
  endedAt: string | null
  error: string | null
}

// --- Settings ---

export type SettingsFieldType =
  | 'text'
  | 'number'
  | 'select'
  | 'multiselect'
  | 'checkbox'
  | 'textarea'
  | 'password'
  | 'email'
  | 'date'
  | 'image'
  | 'file'
  | 'file_multi'

export type SettingsFieldVisibility = 'internal' | 'creator' | 'user'

export interface SettingsSelectOption {
  value: string
  label: string
}

export interface SettingsField {
  id: string
  type: SettingsFieldType
  label: string
  required: boolean
  readonly: boolean
  user_editable?: boolean
  visibility: SettingsFieldVisibility
  value: unknown
  placeholder: string | null
  /** Help text for an (i) icon next to the label (agents-server 0.32+). */
  hint: string | null
  options: SettingsSelectOption[] | null
  min: number | null
  max: number | null
  rows: number | null
  src: string | null
  width: number | null
  height: number | null
  uploadUrl: string | null
  accept: string | null
}

export interface SettingsFieldGroup {
  id: string
  label: string
  fields: SettingsField[]
  collapsible: 'open' | 'closed' | null
  visibility: SettingsFieldVisibility
  hint: string | null
}

export type SettingsItem = SettingsField | SettingsFieldGroup

export function isSettingsFieldGroup(item: SettingsItem): item is SettingsFieldGroup {
  return 'fields' in item && Array.isArray((item as SettingsFieldGroup).fields)
}

// --- Feedback ---

export type FeedbackType = 'like' | 'dislike'
export type FeedbackSignal = FeedbackType | 'clear'
export type FeedbackTarget = 'event' | 'run' | 'thread'

// --- Analytics ---

export interface AnalyticsEvent {
  event: string
  timestamp: string
  agentId: string
  threadId: string | null
  userId: string | null
  runId: string | null
  eventId: string | null
  data: Record<string, unknown> | null
}

export interface ThreadState {
  thread: Thread | null
  events: ThreadEvent[]
  runs: Run[]
  isLoading: boolean
  isWaiting: boolean
}

// --- Wire → Public transforms ---

import type {
  WireAnalyticsEvent,
  WireC2S_ContentPart,
  WireCarouselCard,
  WireMemoryPreferences,
  WireMemoryRecord,
  WireRun,
  WireS2C_ContentPart,
  WireS2C_FormElement,
  WireSettingsField,
  WireSettingsFieldGroup,
  WireSettingsItem,
  WireSkillRecord,
  WireThread,
  WireThreadArtifact,
  WireThreadEvent,
  WireUser,
} from './protocol/models'

export function toUser(w: WireUser): User
export function toUser(w: WireUser | undefined): User | undefined
export function toUser(w?: WireUser): User | undefined {
  if (!w) return undefined
  return {
    userId: w.user_id,
    userName: w.user_name,
    userEmail: w.user_email,
    userMobileNumber: w.user_mobile_number,
    userWhatsappNumber: w.user_whatsapp_number,
    identityIds: w.identity_ids,
    systemRole: w.system_role,
    organizationRole: w.organization_role,
    workspaceRole: w.workspace_role,
  }
}

export function toThread(w: WireThread): Thread {
  return {
    id: w.id,
    agentId: w.agent_id,
    organizationId: w.organization_id,
    workspaceId: w.workspace_id,
    owner: toUser(w.owner),
    users: w.users.map((u) => toUser(u)),
    title: w.title,
    metadata: w.metadata ?? null,
    queue: w.queue ?? null,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
    lastEventAt: w.last_event_at,
    access: w.access
      ? {
          read: Boolean(w.access.read),
          write: Boolean(w.access.write),
          manage: Boolean(w.access.manage),
        }
      : null,
  }
}

export function toDisplayContentPart(w: WireS2C_ContentPart): DisplayContentPart {
  switch (w.type) {
    case 'text':
      return { type: 'text', text: w.text }
    case 'audio':
      return {
        type: 'audio',
        url: w.url,
        mimeType: w.mime_type,
        duration: w.duration,
        filename: w.filename,
        ...(w.ref_id ? { refId: w.ref_id } : {}),
      }
    case 'image':
      return {
        type: 'image',
        url: w.url,
        mimeType: w.mime_type,
        width: w.width,
        height: w.height,
        alt: w.alt,
        filename: w.filename,
        ...(w.ref_id ? { refId: w.ref_id } : {}),
      }
    case 'document':
      return {
        type: 'document',
        url: w.url,
        filename: w.filename,
        mimeType: w.mime_type,
        sizeBytes: w.size_bytes,
        ...(w.ref_id ? { refId: w.ref_id } : {}),
      }
    case 'video':
      return {
        type: 'video',
        url: w.url,
        filename: w.filename,
        mimeType: w.mime_type,
        sizeBytes: w.size_bytes,
        duration: w.duration,
        ...(w.ref_id ? { refId: w.ref_id } : {}),
      }
  }
}

// Backward-compatible alias
export const toContentPart = toDisplayContentPart

export function toFormElement(w: WireS2C_FormElement): FormElement {
  const base = {
    name: w.name,
    label: w.label,
    order: w.order ?? 0,
    required: w.required ?? false,
    disabled: w.disabled ?? false,
  }
  switch (w.type) {
    case 'text_input':
      return {
        ...base,
        type: 'text_input',
        placeholder: w.placeholder ?? null,
        default: w.default ?? null,
        inputType: w.input_type ?? 'text',
      }
    case 'textarea_input':
      return {
        ...base,
        type: 'textarea_input',
        placeholder: w.placeholder ?? null,
        default: w.default ?? null,
        rows: w.rows ?? null,
      }
    case 'select_input':
      return {
        ...base,
        type: 'select_input',
        options: w.options,
        default: w.default ?? null,
        placeholder: w.placeholder ?? null,
      }
    case 'radio_input':
      return {
        ...base,
        type: 'radio_input',
        options: w.options,
        default: w.default ?? null,
        variant: w.variant ?? 'native',
      }
    case 'checkbox_input':
      return {
        ...base,
        type: 'checkbox_input',
        options: w.options,
        default: w.default ?? null,
        variant: w.variant ?? 'native',
      }
    case 'file_input':
      return {
        ...base,
        type: 'file_input',
        uploadUrl: w.upload_url,
        accept: w.accept ?? null,
        multiple: w.multiple ?? false,
      }
  }
}

export function toFormEventData(data: Record<string, unknown>): FormEventData {
  const elements = (data.elements as WireS2C_FormElement[]) ?? []
  return {
    message: (data.message as string) ?? '',
    elements: elements.map(toFormElement),
    submitLabel: (data.submit_label as string) ?? 'Send',
    cancelLabel: (data.cancel_label as string) ?? 'Cancel',
    size: ((data.size as string) ?? 'medium') as FormSize,
  }
}

export function toFormResponseEventData(data: Record<string, unknown>): FormResponseEventData {
  return {
    formEventId: (data.form_event_id as string) ?? '',
    cancelled: (data.cancelled as boolean) ?? false,
    values: (data.values as Record<string, unknown>) ?? {},
  }
}

export function toCarouselEventData(data: Record<string, unknown>): CarouselEventData {
  if (data.version !== 1 || !Array.isArray(data.items)) {
    throw new TypeError('Invalid or unsupported carousel event')
  }
  return {
    version: 1,
    message: typeof data.message === 'string' ? data.message : '',
    items: data.items.map((item: WireCarouselCard) => {
      const { image_url, image_alt, original_price, review_count, logo_url, ...fields } = item
      return {
        ...fields,
        imageUrl: image_url,
        imageAlt: image_alt,
        originalPrice: original_price,
        reviewCount: review_count,
        logoUrl: logo_url,
      }
    }),
  }
}

export function toChartSeries(w: {
  key: string
  label?: string | null
  color?: string | null
}): ChartSeries {
  return {
    key: w.key,
    label: w.label ?? null,
    color: w.color ?? null,
  }
}

export function toChartEventData(data: Record<string, unknown>): ChartEventData {
  const series = (data.series as Array<Record<string, unknown>>) ?? []
  return {
    title: (data.title as string) ?? '',
    message: (data.message as string) ?? '',
    chartType: (data.chart_type as ChartType) ?? 'bar',
    size: ((data.size as string) ?? 'medium') as ChartSize,
    xKey: (data.x_key as string) ?? '',
    yKeys: (data.y_keys as string[]) ?? [],
    data: (data.data as ChartDataRow[]) ?? [],
    series: series.map((item) =>
      toChartSeries({
        key: (item.key as string) ?? '',
        label: (item.label as string | null) ?? null,
        color: (item.color as string | null) ?? null,
      })
    ),
    xLabel: (data.x_label as string | null) ?? null,
    yLabel: (data.y_label as string | null) ?? null,
  }
}

export function toThreadEvent(w: WireThreadEvent): ThreadEvent {
  return {
    id: w.id,
    threadId: w.thread_id,
    runId: w.run_id,
    type: w.type,
    actor: w.actor,
    author: w.author,
    user: toUser(w.user),
    content: w.content?.map(toDisplayContentPart),
    data: w.data,
    createdAt: w.created_at,
    clientEventId: w.client_event_id,
    ...(w.streaming ? { streaming: true } : {}),
  }
}

export function toThreadArtifact(w: WireThreadArtifact): ThreadArtifact {
  return {
    eventId: w.event_id,
    direction: w.direction,
    kind: w.kind,
    filename: w.filename,
    mimeType: w.mime_type,
    url: w.url,
    refId: w.ref_id,
    createdAt: w.created_at,
    userId: w.user_id,
    userName: w.user_name,
  }
}

export function toRun(w: WireRun): Run {
  return {
    id: w.id,
    threadId: w.thread_id,
    agentId: w.agent_id,
    status: w.status,
    startedAt: w.started_at,
    endedAt: w.ended_at,
    error: w.error,
  }
}

// --- Settings transforms ---

export function toSettingsField(w: WireSettingsField): SettingsField {
  return {
    id: w.id,
    type: w.type as SettingsFieldType,
    label: w.label,
    required: w.required,
    readonly: w.readonly,
    user_editable: w.user_editable ?? true,
    visibility: w.visibility ?? 'user',
    value: w.value,
    placeholder: w.placeholder,
    hint: w.hint ?? null,
    options: w.options,
    min: w.min,
    max: w.max,
    rows: w.rows,
    src: w.src,
    width: w.width,
    height: w.height,
    uploadUrl: w.upload_url,
    accept: w.accept,
  }
}

export function toSettingsItem(w: WireSettingsItem): SettingsItem {
  if ('fields' in w && Array.isArray((w as WireSettingsFieldGroup).fields)) {
    const g = w as WireSettingsFieldGroup
    return {
      id: g.id,
      label: g.label,
      fields: g.fields.map(toSettingsField),
      collapsible: g.collapsible,
      visibility: g.visibility ?? 'user',
      hint: g.hint ?? null,
    }
  }
  return toSettingsField(w as WireSettingsField)
}

/** ``settings.public_schema.result`` — accept ``schema`` (wire) or ``schema_`` (0.19.0 dump bug). */
export function publicSchemaFromResultPayload(payload: {
  schema?: { version?: string; fields?: WireSettingsItem[] }
  schema_?: { version?: string; fields?: WireSettingsItem[] }
}): { version: string; fields: WireSettingsItem[] } {
  const raw = payload.schema ?? payload.schema_
  return {
    version: typeof raw?.version === 'string' ? raw.version : '1.0',
    fields: Array.isArray(raw?.fields) ? raw.fields : [],
  }
}

// --- Analytics transforms ---

export function toAnalyticsEvent(w: WireAnalyticsEvent): AnalyticsEvent {
  return {
    event: w.event,
    timestamp: w.timestamp,
    agentId: w.agent_id,
    threadId: w.thread_id,
    userId: w.user_id,
    runId: w.run_id,
    eventId: w.event_id,
    data: w.data,
  }
}

// --- Public → Wire transforms (for sending content) ---

export function toWireContentPart(p: SendContentPart): WireC2S_ContentPart {
  switch (p.type) {
    case 'text':
      return { type: 'text', text: p.text }
    case 'audio': {
      const w: {
        type: 'audio'
        ref_id: string
        duration?: number
        filename?: string
        mime_type?: string
        url?: string
      } = {
        type: 'audio',
        ref_id: p.refId,
      }
      if (p.duration != null) w.duration = p.duration
      if (p.filename?.trim()) w.filename = p.filename.trim()
      if (p.mimeType?.trim()) w.mime_type = p.mimeType.trim()
      if (p.url) w.url = p.url
      return w
    }
    case 'image': {
      const w: {
        type: 'image'
        ref_id: string
        filename?: string
        mime_type?: string
        url?: string
      } = {
        type: 'image',
        ref_id: p.refId,
      }
      if (p.filename?.trim()) w.filename = p.filename.trim()
      if (p.mimeType?.trim()) w.mime_type = p.mimeType.trim()
      if (p.url) w.url = p.url
      return w
    }
    case 'document': {
      const w: {
        type: 'document'
        ref_id: string
        filename?: string
        mime_type?: string
        url?: string
      } = {
        type: 'document',
        ref_id: p.refId,
      }
      if (p.filename?.trim()) w.filename = p.filename.trim()
      if (p.mimeType?.trim()) w.mime_type = p.mimeType.trim()
      if (p.url) w.url = p.url
      return w
    }
    case 'video': {
      const w: {
        type: 'video'
        ref_id: string
        filename?: string
        mime_type?: string
        url?: string
        size_bytes?: number
        duration?: number
      } = {
        type: 'video',
        ref_id: p.refId,
      }
      if (p.filename?.trim()) w.filename = p.filename.trim()
      if (p.mimeType?.trim()) w.mime_type = p.mimeType.trim()
      if (p.url) w.url = p.url
      if (p.sizeBytes != null) w.size_bytes = p.sizeBytes
      if (p.duration != null) w.duration = p.duration
      return w
    }
  }
}

// --- Long-term memory ---

export type MemoryScope = 'user' | 'workspace'
export type MemoryKind = 'fact' | 'preference' | 'instruction' | 'context' | 'note'

export interface MemoryRecord {
  id: string
  scope: MemoryScope
  kind: MemoryKind
  content: string
  tags: string[]
  pinned: boolean
  workspaceId: string
  userId: string
  createdBy: string | null
  /** The person the memory came from; on workspace memory, who may edit it besides managers. */
  authorId: string
  authorName: string
  sourceThreadId: string | null
  useCount: number
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
}

export interface MemoryPreferences {
  enabled: boolean
  customInstructions: string
  aboutMe: string
  updatedAt: string | null
}

export interface MemoryState {
  items: MemoryRecord[]
  /** False when the agent has no long-term memory (or the user is a guest / old server). */
  available: boolean
  canManageWorkspace: boolean
  loaded: boolean
  isLoading: boolean
  hasMore: boolean
  cursor: string | null
  query: string
  prefs: MemoryPreferences | null
}

export function toMemoryRecord(w: WireMemoryRecord): MemoryRecord {
  return {
    id: w.id,
    scope: w.scope,
    kind: w.kind,
    content: w.content,
    tags: w.tags ?? [],
    pinned: !!w.pinned,
    workspaceId: w.workspace_id ?? '',
    userId: w.user_id ?? '',
    createdBy: w.created_by ?? null,
    authorId: w.author_id ?? '',
    authorName: w.author_name ?? '',
    sourceThreadId: w.source_thread_id ?? null,
    useCount: w.use_count ?? 0,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
    lastUsedAt: w.last_used_at ?? null,
  }
}

/**
 * Whether ``viewerId`` may edit or delete ``record``: personal memory belongs to its owner (the
 * server only lists the viewer's own); workspace memory to the managers and to its author.
 */
export function canEditMemory(
  record: MemoryRecord,
  viewer: { userId: string; canManageWorkspace: boolean }
): boolean {
  if (record.scope !== 'workspace') return true
  return viewer.canManageWorkspace || (!!record.authorId && record.authorId === viewer.userId)
}

// --- Skills added to the agent (agents-server ≥ 0.43.0) ---

/**
 * ``user``: personal. ``workspace``: every member. ``agent``: the agent's own, set by who
 * configures it and followed for everyone in any channel (agents-server ≥ 0.44.0).
 */
export type SkillScope = 'user' | 'workspace' | 'agent'

export interface SkillRecord {
  id: string
  scope: SkillScope
  name: string
  description: string
  body: string
  enabled: boolean
  workspaceId: string
  userId: string
  /** ``assistant`` when the agent saved it, ``user:<id>`` when written or uploaded in the UI. */
  createdBy: string | null
  authorId: string
  authorName: string
  sourceThreadId: string | null
  useCount: number
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
  /** Agent Skills ``name`` (lowercase-hyphen): folder name in the sandbox and in the ``.zip``. */
  slug: string
  /** Active version number (every content change makes a new one). */
  version: number
  /** Files besides ``SKILL.md`` and their total size. */
  fileCount: number
  totalBytes: number
  /** Secret names the skill's scripts use; each person allows them one by one. */
  secrets: string[]
  /** Set while the skill is in the trash. */
  deletedAt: string | null
}

/** One file of a skill version (``SKILL.md`` excluded). */
export interface SkillFile {
  path: string
  sha256: string
  size: number
  mime: string
}

export interface SkillVersionInfo {
  number: number
  createdAt: string
  createdBy: string | null
  authorName: string
  /** ``uploaded``, ``edited``, ``restored from v3``... */
  note: string
  fileCount: number
  totalBytes: number
}

export interface SkillsState {
  items: SkillRecord[]
  /** False when the agent has no skills store (or the user is a guest / old server). */
  available: boolean
  canManageWorkspace: boolean
  /** The user configures the agent: ``items`` include agent-wide skills and they may edit them. */
  canManageAgent: boolean
  /** The conversation has a workspace, so skills can be shared with it. */
  inWorkspace: boolean
  /** Skills may hold files besides SKILL.md (agents-server ≥ 0.45.0 with file storage). */
  filesEnabled: boolean
  /** Bucket space used by the agent's skill files (every version, each file once) and its limit. */
  storageUsedBytes: number
  storageLimitBytes: number
  loaded: boolean
  isLoading: boolean
}

export function toSkillRecord(w: WireSkillRecord): SkillRecord {
  return {
    id: w.id,
    scope: w.scope,
    name: w.name,
    description: w.description ?? '',
    body: w.body ?? '',
    enabled: w.enabled !== false,
    workspaceId: w.workspace_id ?? '',
    userId: w.user_id ?? '',
    createdBy: w.created_by ?? null,
    authorId: w.author_id ?? '',
    authorName: w.author_name ?? '',
    sourceThreadId: w.source_thread_id ?? null,
    useCount: w.use_count ?? 0,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
    lastUsedAt: w.last_used_at ?? null,
    slug: w.slug ?? '',
    version: w.version ?? 1,
    fileCount: w.file_count ?? 0,
    totalBytes: w.total_bytes ?? 0,
    secrets: w.secrets ?? [],
    deletedAt: w.deleted_at ?? null,
  }
}

/** Personal → its owner; workspace → managers and its author; agent → who configures the agent. */
export function canEditSkill(
  record: SkillRecord,
  viewer: { userId: string; canManageWorkspace: boolean; canManageAgent?: boolean }
): boolean {
  if (record.scope === 'agent') return !!viewer.canManageAgent
  if (record.scope !== 'workspace') return true
  return viewer.canManageWorkspace || (!!record.authorId && record.authorId === viewer.userId)
}

function yamlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** The ``.md`` file a skill is downloaded as (upload it in another agent to reuse it). */
export function skillToMarkdown(skill: Pick<SkillRecord, 'name' | 'description' | 'body'>): string {
  return `---\nname: ${yamlString(skill.name)}\ndescription: ${yamlString(skill.description)}\n---\n\n${skill.body.trim()}\n`
}

/** A safe file name for :func:`skillToMarkdown`'s output. */
export function skillFileName(skill: Pick<SkillRecord, 'name'>): string {
  const slug = skill.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return `${slug || 'skill'}.md`
}

export function toMemoryPreferences(w: WireMemoryPreferences): MemoryPreferences {
  return {
    enabled: w.enabled !== false,
    customInstructions: w.custom_instructions ?? '',
    aboutMe: w.about_me ?? '',
    updatedAt: w.updated_at ?? null,
  }
}
