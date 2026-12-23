// Wire format types — snake_case, matching the server's JSON exactly.
// These are internal. Public types in types.ts use camelCase.

export interface WireUser {
  user_id: string
  user_name?: string | null
  user_email?: string | null
  user_mobile_number?: string | null
  user_whatsapp_number?: string | null
  identity_ids?: string[]
  system_role: string
  organization_role: string
  workspace_role: string
}

export interface WireThread {
  id: string
  agent_id: string
  organization_id: string
  workspace_id: string
  owner: WireUser
  users: WireUser[]
  title: string | null
  metadata: Record<string, unknown> | null
  queue?: string | null
  created_at: string
  updated_at: string
  last_event_at: string
  access?: { read?: boolean; write?: boolean; manage?: boolean } | null
}

// --- C2S wire format (ref_id for uploads) ---

export interface WireC2S_TextPart {
  type: 'text'
  text: string
}

export interface WireC2S_AudioPart {
  type: 'audio'
  ref_id: string
  duration?: number
  filename?: string | null
  mime_type?: string | null
  url?: string | null
}

export interface WireC2S_ImagePart {
  type: 'image'
  ref_id: string
  filename?: string | null
  mime_type?: string | null
  url?: string | null
}

export interface WireC2S_DocumentPart {
  type: 'document'
  ref_id: string
  filename?: string | null
  mime_type?: string | null
  url?: string | null
}

export interface WireC2S_VideoPart {
  type: 'video'
  ref_id: string
  filename?: string | null
  mime_type?: string | null
  url?: string | null
  size_bytes?: number | null
  duration?: number | null
}

export type WireC2S_ContentPart =
  | WireC2S_TextPart
  | WireC2S_AudioPart
  | WireC2S_ImagePart
  | WireC2S_DocumentPart
  | WireC2S_VideoPart

// --- S2C wire format (URLs/metadata from server) ---

export interface WireS2C_TextPart {
  type: 'text'
  text: string
}

export interface WireS2C_AudioPart {
  type: 'audio'
  url?: string
  mime_type?: string
  duration?: number
  filename?: string
  /** Same id as POST /uploads when the part came from the ref_id upload path (server replay / signing). */
  ref_id?: string | null
}

export interface WireS2C_ImagePart {
  type: 'image'
  url?: string
  mime_type?: string
  width?: number
  height?: number
  alt?: string
  filename?: string
  ref_id?: string | null
}

export interface WireS2C_DocumentPart {
  type: 'document'
  url?: string
  filename?: string
  mime_type?: string
  size_bytes?: number
  ref_id?: string | null
}

export interface WireS2C_VideoPart {
  type: 'video'
  url?: string
  filename?: string
  mime_type?: string
  size_bytes?: number
  duration?: number
  ref_id?: string | null
}

export type WireS2C_ContentPart =
  | WireS2C_TextPart
  | WireS2C_AudioPart
  | WireS2C_ImagePart
  | WireS2C_DocumentPart
  | WireS2C_VideoPart

// Backward-compatible alias
export type WireContentPart = WireS2C_ContentPart

// --- Wire S2C form elements (content parts for form events) ---

export interface WireFormOption {
  value: string
  label: string
}

export interface WireS2C_FormTextElement {
  type: 'text_input'
  name: string
  label: string
  order?: number
  required?: boolean
  disabled?: boolean
  placeholder?: string | null
  default?: string | null
  input_type?: 'text' | 'password' | 'email' | 'number' | 'date'
}

export interface WireS2C_FormTextareaElement {
  type: 'textarea_input'
  name: string
  label: string
  order?: number
  required?: boolean
  disabled?: boolean
  placeholder?: string | null
  default?: string | null
  rows?: number | null
}

export interface WireS2C_FormSelectElement {
  type: 'select_input'
  name: string
  label: string
  options: WireFormOption[]
  order?: number
  required?: boolean
  disabled?: boolean
  default?: string | null
  placeholder?: string | null
}

export interface WireS2C_FormRadioElement {
  type: 'radio_input'
  name: string
  label: string
  options: WireFormOption[]
  order?: number
  required?: boolean
  disabled?: boolean
  default?: string | null
  variant?: 'native' | 'button'
}

export interface WireS2C_FormCheckboxElement {
  type: 'checkbox_input'
  name: string
  label: string
  options: WireFormOption[]
  order?: number
  required?: boolean
  disabled?: boolean
  default?: string[] | null
  variant?: 'native' | 'button'
}

export interface WireS2C_FormFileElement {
  type: 'file_input'
  name: string
  label: string
  upload_url: string
  order?: number
  required?: boolean
  disabled?: boolean
  accept?: string | null
  multiple?: boolean
}

export type WireS2C_FormElement =
  | WireS2C_FormTextElement
  | WireS2C_FormTextareaElement
  | WireS2C_FormSelectElement
  | WireS2C_FormRadioElement
  | WireS2C_FormCheckboxElement
  | WireS2C_FormFileElement

export type WireCardVariant = 'product' | 'image' | 'article' | 'profile' | 'place' | 'generic'

export interface WireCarouselCard {
  title: string
  variant: WireCardVariant
  id?: string
  description?: string
  image_url?: string
  image_alt?: string
  url?: string
  price?: number
  original_price?: number
  currency?: string
  installments?: string
  rating?: number
  review_count?: number
  seller?: string
  logo_url?: string
  source?: string
  role?: string
  address?: string
  badges?: string[]
  actions?: { label: string; url: string }[]
}

export interface WireCarouselEventData {
  version: 1
  message?: string
  items: WireCarouselCard[]
}

export type WireChartType =
  | 'bar'
  | 'bar_horizontal'
  | 'stacked_bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'donut'
  | 'scatter'

export interface WireS2C_ChartSeries {
  key: string
  label?: string | null
  color?: string | null
}

export interface WireS2C_ChartEventData {
  title?: string
  message?: string
  chart_type: WireChartType
  size?: 'small' | 'medium' | 'large'
  x_key: string
  y_keys: string[]
  data: Array<Record<string, string | number | null>>
  series?: WireS2C_ChartSeries[]
  x_label?: string | null
  y_label?: string | null
}

export type WireActor = 'user' | 'assistant' | 'system' | 'tool'
export type WireEventType =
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
export type WireRunStatus = 'running' | 'succeeded' | 'failed' | 'canceled'

export interface WireThreadEvent {
  id: string
  thread_id: string
  run_id: string | null
  type: WireEventType
  actor: WireActor
  author: string | null
  user?: WireUser
  content?: WireS2C_ContentPart[]
  data?: Record<string, unknown>
  created_at: string
  streaming?: boolean
  finalized?: boolean
  client_event_id?: string
}

export interface WireThreadArtifact {
  event_id: string
  direction: 'in' | 'out'
  kind: 'audio' | 'image' | 'document'
  filename?: string | null
  mime_type?: string | null
  url?: string | null
  ref_id?: string | null
  created_at: string
  user_id?: string | null
  user_name?: string | null
}

export interface WireRun {
  id: string
  thread_id: string
  agent_id: string | null
  status: WireRunStatus
  started_at: string
  ended_at: string | null
  error: string | null
}

// --- Settings ---

export interface WireSettingsSelectOption {
  value: string
  label: string
}

export interface WireSettingsField {
  id: string
  type: string
  label: string
  required: boolean
  readonly: boolean
  /** When false, user audience cannot patch (template-fixed at worker). */
  user_editable?: boolean
  visibility?: 'internal' | 'creator' | 'user'
  value: unknown
  placeholder: string | null
  hint?: string | null
  options: WireSettingsSelectOption[] | null
  min: number | null
  max: number | null
  rows: number | null
  src: string | null
  width: number | null
  height: number | null
  upload_url: string | null
  accept: string | null
}

export interface WireSettingsFieldGroup {
  id: string
  label: string
  fields: WireSettingsField[]
  collapsible: 'open' | 'closed' | null
  visibility?: 'internal' | 'creator' | 'user'
  hint?: string | null
}

export type WireSettingsItem = WireSettingsField | WireSettingsFieldGroup

// --- Analytics ---

export interface WireAnalyticsEvent {
  event: string
  timestamp: string
  agent_id: string
  thread_id: string | null
  user_id: string | null
  run_id: string | null
  event_id: string | null
  data: Record<string, unknown> | null
}

// --- Long-term memory (agents-server ≥ 0.31.0) ---

export type WireMemoryScope = 'user' | 'workspace'
/** ``agent``: set by who configures the agent, followed for everyone (agents-server ≥ 0.44.0). */
export type WireSkillScope = 'user' | 'workspace' | 'agent'
export type WireMemoryKind = 'fact' | 'preference' | 'instruction' | 'context' | 'note'

export interface WireMemoryRecord {
  id: string
  agent_id: string
  organization_id: string
  workspace_id: string
  user_id: string
  scope: WireMemoryScope
  kind: WireMemoryKind
  content: string
  tags: string[]
  pinned: boolean
  source_thread_id?: string | null
  source_event_id?: string | null
  created_by?: string | null
  /** Who the memory came from (agents-server ≥ 0.31, rows written before have it empty). */
  author_id?: string
  author_name?: string
  use_count: number
  created_at: string
  updated_at: string
  last_used_at?: string | null
  expires_at?: string | null
}

// --- Skills added to the agent (agents-server ≥ 0.43.0) ---

export interface WireSkillRecord {
  id: string
  agent_id: string
  organization_id: string
  workspace_id: string
  user_id: string
  scope: WireSkillScope
  name: string
  description: string
  body: string
  enabled: boolean
  created_by?: string | null
  author_id?: string
  author_name?: string
  source_thread_id?: string | null
  use_count: number
  created_at: string
  updated_at: string
  last_used_at?: string | null
  /** agents-server ≥ 0.45.0: Agent Skills folder name, version and files. */
  slug?: string
  version?: number
  file_count?: number
  total_bytes?: number
  secrets?: string[]
  deleted_at?: string | null
}

export interface WireMemoryPreferences {
  agent_id: string
  organization_id: string
  user_id: string
  enabled: boolean
  custom_instructions: string
  about_me: string
  updated_at?: string | null
}
