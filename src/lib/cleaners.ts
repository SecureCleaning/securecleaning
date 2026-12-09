import { parseCleanerLeadSource, parseCleanerLeadSourceDetails, type CleanerLeadSource } from '@/lib/cleanerLeadSource'
import { parseCleanerMachinery, type CleanerMachinery } from '@/lib/cleanerMachinery'
import { agentCleanerSearchFilter } from '@/lib/cleanerSearch'
import { createHash } from 'node:crypto'
import { validateDocumentContent } from '@/lib/documentContent'
import { csvCell } from '@/lib/csvCell'
import { getAdminSupabase } from '@/lib/supabase'
import { sendEmailOrThrow, EmailProviderRejectedError } from '@/lib/email'
import { writeAuditLog } from '@/lib/auditLog'
import type { AdminSessionIdentity } from '@/lib/adminAuth'
import { toAgentCleanerEmailHistory } from '@/lib/cleanerAgentPolicy'
import { cleanerServiceAreasForImportUpdate, cleanServiceAreas, normaliseCleanerServiceAreas } from '@/lib/cleanerServiceAreas'
import { resolveCleanerEmailSender } from '@/lib/cleanerEmailSenders'
import { plainTextToEmailHtml } from '@/lib/richEmailContent'
import { parseRichEmailContent, richEmailFingerprint, sanitizeRichEmailHtml } from '@/lib/richEmailServer'
import type { RichEmailContent } from '@/lib/richEmailContent'
import { applyEmailMergeFields, CLEANER_EMAIL_MERGE_FIELD_KEYS, findUnsupportedEmailMergeFields } from '@/lib/emailMergeFields'

export type CleanerStatus = 'lead' | 'pending_approval' | 'approved' | 'paused' | 'rejected' | 'inactive'
export const CLEANER_COMPLIANCE_STATUSES = ['current', 'docs_due', 'expired', 'not_checked'] as const
export type CleanerComplianceStatus = (typeof CLEANER_COMPLIANCE_STATUSES)[number]
export type CleanerEmailStatus = 'draft' | 'sent' | 'failed' | 'delivered' | 'opened' | 'clicked' | 'bounced'
export type CleanerDocumentType = 'insurance' | 'police_check' | 'induction' | 'contract' | 'other'

export interface CleanerRecord {
  id: string
  business_name: string
  lead_source?: CleanerLeadSource | null
  lead_source_details?: string | null
  first_name?: string | null
  last_name?: string | null
  contact_name: string
  email: string
  phone?: string | null
  alternate_phone?: string | null
  address?: string | null
  suburb?: string | null
  postcode?: string | null
  city?: string | null
  state?: string | null
  abn?: string | null
  status: CleanerStatus
  specialist_machinery?: CleanerMachinery | null
  services: string[]
  service_areas: string[]
  preferred_work?: string | null
  compliance_status?: string | null
  insurance_expiry?: string | null
  police_check_expiry?: string | null
  induction_expiry?: string | null
  working_with_children_check?: boolean | null
  internal_owner?: string | null
  rating?: number | null
  notes?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export interface CleanerComment {
  id: string
  cleaner_id: string
  author_name: string
  comment: string
  created_at: string
}

export interface CleanerEmailTemplate {
  id: string
  name: string
  description?: string | null
  subject: string
  body: string
  body_html?: string | null
  body_document?: Record<string, unknown> | null
  is_active: boolean
  created_at?: string | null
  updated_at?: string | null
}

export interface CleanerEmail {
  id: string
  cleaner_id: string
  template_id?: string | null
  template_name?: string | null
  to_email: string
  subject: string
  body: string
  body_html_snapshot?: string | null
  body_document_snapshot?: Record<string, unknown> | null
  final_html_snapshot?: string | null
  final_text_snapshot?: string | null
  status: CleanerEmailStatus
  delivery_outcome?: string | null
  provider_message_id?: string | null
  error_message?: string | null
  sent_by?: string | null
  sent_at?: string | null
  delivered_at?: string | null
  opened_at?: string | null
  clicked_at?: string | null
  created_at?: string | null
}

export interface CleanerDocument {
  id: string
  cleaner_id: string
  document_type: CleanerDocumentType
  file_name: string
  storage_path: string
  content_type?: string | null
  size_bytes?: number | null
  expiry_date?: string | null
  notes?: string | null
  uploaded_by?: string | null
  created_at?: string | null
}

export interface CleanerPayload {
  specialistMachinery?: CleanerMachinery | null
  businessName?: string | null
  leadSource?: string | null
  leadSourceDetails?: string | null
  firstName?: string | null
  lastName?: string | null
  contactName?: string | null
  email: string
  phone?: string | null
  alternatePhone?: string | null
  address?: string | null
  suburb?: string | null
  postcode?: string | null
  city?: string | null
  state?: string | null
  abn?: string | null
  status?: CleanerStatus
  services?: string[]
  serviceAreas?: string[]
  preferredWork?: string | null
  complianceStatus?: string | null
  insuranceExpiry?: string | null
  policeCheckExpiry?: string | null
  inductionExpiry?: string | null
  workingWithChildrenCheck?: boolean | null
  internalOwner?: string | null
  rating?: number | null
  notes?: string | null
}

export interface CleanerImportResult {
  created: number
  updated: number
  skipped: number
  errors: string[]
}

export interface CleanerFilters {
  query?: string
  city?: string
  state?: string
  status?: string
  service?: string
  compliance?: string
  wwcc?: string
  expiry?: string
  limit?: number
  page?: number
  pageSize?: number
}

export interface CleanerSearchResult {
  cleaners: CleanerRecord[]
  total: number
  page: number
  pageSize: number
}

export type CleanerAuditActor = Pick<AdminSessionIdentity, 'id' | 'username'> & { role: string }

export type AgentCleanerDetail = {
  cleaner: AgentCleanerRecord
  doNotDeal?: boolean
  comments: CleanerComment[]
  emails: AgentCleanerEmailHistory[]
  documents: CleanerDocument[]
}

export type AgentCleanerSummary = Pick<CleanerRecord, 'id' | 'business_name' | 'first_name' | 'last_name' | 'contact_name' | 'email' | 'phone' | 'alternate_phone' | 'suburb' | 'state' | 'status'>
export type AgentCleanerRecord = CleanerRecord
export type AgentCleanerEmailHistory = Pick<CleanerEmail, 'id' | 'subject' | 'status' | 'delivery_outcome' | 'template_name' | 'created_at' | 'sent_at' | 'final_html_snapshot' | 'to_email'>

const AGENT_CLEANER_LIST_SELECT = 'id, business_name, first_name, last_name, contact_name, email, phone, alternate_phone, suburb, state, status'
const AGENT_EMAIL_HISTORY_SELECT = 'id, subject, status, delivery_outcome, template_name, created_at, sent_at, final_html_snapshot, to_email'

const CLEANER_SELECT =
  'id, business_name, first_name, last_name, contact_name, email, phone, alternate_phone, address, suburb, postcode, city, state, abn, status, specialist_machinery, services, service_areas, preferred_work, compliance_status, insurance_expiry, police_check_expiry, induction_expiry, working_with_children_check, internal_owner, rating, notes, lead_source, lead_source_details, created_at, updated_at'
const AGENT_CLEANER_DETAIL_SELECT = CLEANER_SELECT

const COMMENT_SELECT = 'id, cleaner_id, author_name, comment, created_at'
const TEMPLATE_SELECT = 'id, name, description, subject, body, body_html, body_document, is_active, created_at, updated_at'
const EMAIL_SELECT =
  'id, cleaner_id, template_id, template_name, to_email, subject, body, body_html_snapshot, body_document_snapshot, final_html_snapshot, final_text_snapshot, status, provider_message_id, error_message, sent_by, sent_at, delivered_at, opened_at, clicked_at, created_at, delivery_outcome'
const DOCUMENT_SELECT =
  'id, cleaner_id, document_type, file_name, storage_path, content_type, size_bytes, expiry_date, notes, uploaded_by, created_at'
const CLEANER_DOCUMENT_BUCKET = 'cleaner-documents'
const CLEANER_DO_NOT_DEAL_MESSAGE = 'Cleaner is on the Do Not Deal list.'
const CLEANER_CSV_COLUMNS: Array<{ key: keyof CleanerRecord; label: string }> = [
  { key: 'business_name', label: 'business_name' },
  { key: 'first_name', label: 'first_name' },
  { key: 'last_name', label: 'last_name' },
  { key: 'email', label: 'email' },
  { key: 'phone', label: 'phone' },
  { key: 'alternate_phone', label: 'alternate_phone' },
  { key: 'address', label: 'address' },
  { key: 'suburb', label: 'suburb' },
  { key: 'postcode', label: 'postcode' },
  { key: 'city', label: 'city' },
  { key: 'state', label: 'state' },
  { key: 'abn', label: 'abn' },
  { key: 'status', label: 'status' },
  { key: 'services', label: 'services' },
  { key: 'service_areas', label: 'service_areas' },
  { key: 'preferred_work', label: 'preferred_work' },
  { key: 'compliance_status', label: 'compliance_status' },
  { key: 'insurance_expiry', label: 'insurance_expiry' },
  { key: 'police_check_expiry', label: 'police_check_expiry' },
  { key: 'induction_expiry', label: 'induction_expiry' },
  { key: 'working_with_children_check', label: 'working_with_children_check' },
  { key: 'internal_owner', label: 'internal_owner' },
  { key: 'rating', label: 'rating' },
  { key: 'notes', label: 'notes' },
  { key: 'lead_source', label: 'lead_source' },
  { key: 'lead_source_details', label: 'lead_source_details' },
]

function cleanString(value: unknown, maxLength = 500) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function withActorDetails(actor: CleanerAuditActor, details: Record<string, unknown> = {}) {
  return {
    ...details,
    actorId: actor.id,
    actorUsername: actor.username,
    actorRole: actor.role,
  }
}

function nullableString(value: unknown, maxLength = 500) {
  const cleaned = cleanString(value, maxLength)
  return cleaned || null
}

function cleanArray(value: unknown, maxItems = 30, maxLength = 80) {
  if (!Array.isArray(value)) return []
  return Array.from(
    new Set(
      value
        .map((item) => cleanString(item, maxLength))
        .filter(Boolean)
    )
  ).slice(0, maxItems)
}

function chunkArray<T>(items: T[], size: number) {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

function isCleanerStatus(value: unknown): value is CleanerStatus {
  return ['lead', 'pending_approval', 'approved', 'paused', 'rejected', 'inactive'].includes(String(value))
}

export function isCleanerComplianceStatus(value: unknown): value is CleanerComplianceStatus {
  return CLEANER_COMPLIANCE_STATUSES.includes(String(value) as CleanerComplianceStatus)
}

function isCleanerDocumentType(value: unknown): value is CleanerDocumentType {
  return ['insurance', 'police_check', 'induction', 'contract', 'other'].includes(String(value))
}

function formatDateOnly(date: Date) {
  return date.toISOString().slice(0, 10)
}

function toDbPayload(payload: Partial<CleanerPayload>) {
  if (payload.complianceStatus !== undefined && payload.complianceStatus !== null && !isCleanerComplianceStatus(payload.complianceStatus)) {
    throw new Error('Select a valid compliance status.')
  }
  const status = isCleanerStatus(payload.status) ? payload.status : undefined
  const firstName = payload.firstName !== undefined ? cleanString(payload.firstName, 80) : undefined
  const lastName = payload.lastName !== undefined ? cleanString(payload.lastName, 80) : undefined
  const joinedName = [firstName, lastName].filter(Boolean).join(' ').trim()
  const contactName = payload.contactName !== undefined
    ? cleanString(payload.contactName, 160)
    : joinedName || undefined

  return {
    business_name: payload.businessName !== undefined ? cleanString(payload.businessName, 160) : undefined,
    lead_source: parseCleanerLeadSource(payload.leadSource),
    lead_source_details: parseCleanerLeadSourceDetails(payload.leadSourceDetails),
    first_name: firstName,
    last_name: lastName,
    contact_name: contactName,
    email: payload.email !== undefined ? cleanString(payload.email, 254).toLowerCase() : undefined,
    phone: payload.phone !== undefined ? nullableString(payload.phone, 40) : undefined,
    alternate_phone: payload.alternatePhone !== undefined ? nullableString(payload.alternatePhone, 40) : undefined,
    address: payload.address !== undefined ? nullableString(payload.address, 240) : undefined,
    suburb: payload.suburb !== undefined ? nullableString(payload.suburb, 80) : undefined,
    postcode: payload.postcode !== undefined ? nullableString(payload.postcode, 12) : undefined,
    city: payload.city !== undefined ? nullableString(payload.city, 40) : undefined,
    state: payload.state !== undefined ? nullableString(payload.state, 8)?.toUpperCase() ?? null : undefined,
    abn: payload.abn !== undefined ? nullableString(payload.abn, 40) : undefined,
    status,
    specialist_machinery: parseCleanerMachinery(payload.specialistMachinery),
    services: payload.services !== undefined ? cleanArray(payload.services) : undefined,
    service_areas: payload.serviceAreas !== undefined ? cleanServiceAreas(payload.serviceAreas) : undefined,
    preferred_work: payload.preferredWork !== undefined ? nullableString(payload.preferredWork, 800) : undefined,
    compliance_status: payload.complianceStatus !== undefined ? nullableString(payload.complianceStatus, 80) : undefined,
    insurance_expiry: payload.insuranceExpiry || null,
    police_check_expiry: payload.policeCheckExpiry || null,
    induction_expiry: payload.inductionExpiry || null,
    working_with_children_check: payload.workingWithChildrenCheck !== undefined ? Boolean(payload.workingWithChildrenCheck) : undefined,
    internal_owner: payload.internalOwner !== undefined ? nullableString(payload.internalOwner, 120) : undefined,
    rating: typeof payload.rating === 'number' ? payload.rating : null,
    notes: payload.notes !== undefined ? nullableString(payload.notes, 2000) : undefined,
  }
}

function normaliseCleanerImportPayload(record: Partial<CleanerPayload>): CleanerPayload {
  const firstName = cleanString(record.firstName, 80)
  const lastName = cleanString(record.lastName, 80)
  return {
    businessName: cleanString(record.businessName, 160),
    // Blank or absent CSV attribution must not erase a saved source. Clear it in the record instead.
    leadSource: parseCleanerLeadSource(record.leadSource) ?? undefined,
    leadSourceDetails: parseCleanerLeadSourceDetails(record.leadSourceDetails) ?? undefined,
    firstName,
    lastName,
    contactName: cleanString(record.contactName, 160) || [firstName, lastName].filter(Boolean).join(' '),
    email: cleanString(record.email, 254).toLowerCase(),
    phone: nullableString(record.phone, 40),
    alternatePhone: nullableString(record.alternatePhone, 40),
    address: nullableString(record.address, 240),
    suburb: nullableString(record.suburb, 80),
    postcode: nullableString(record.postcode, 12),
    city: nullableString(record.city, 40),
    state: nullableString(record.state, 8),
    abn: nullableString(record.abn, 40),
    status: isCleanerStatus(record.status) ? record.status : 'lead',
    services: cleanArray(record.services),
    serviceAreas: normaliseCleanerServiceAreas(record.serviceAreas, record.suburb),
    preferredWork: nullableString(record.preferredWork, 800),
    complianceStatus: isCleanerComplianceStatus(record.complianceStatus) ? record.complianceStatus : 'not_checked',
    insuranceExpiry: record.insuranceExpiry || null,
    policeCheckExpiry: record.policeCheckExpiry || null,
    inductionExpiry: record.inductionExpiry || null,
    workingWithChildrenCheck: Boolean(record.workingWithChildrenCheck),
    internalOwner: nullableString(record.internalOwner, 120),
    rating: typeof record.rating === 'number' ? record.rating : null,
    notes: nullableString(record.notes, 2000),
  }
}

function assertCleanerPayload(payload: Partial<CleanerPayload>, partial = false) {
  if ((!partial || payload.firstName !== undefined) && !cleanString(payload.firstName, 80)) {
    throw new Error('First name is required.')
  }
  if ((!partial || payload.phone !== undefined) && !cleanString(payload.phone, 40)) {
    throw new Error('Mobile is required.')
  }
  if ((!partial || payload.email !== undefined) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanString(payload.email, 254))) {
    throw new Error('A valid email is required.')
  }
}

export async function searchCleanerPage(filters: CleanerFilters = {}): Promise<CleanerSearchResult> {
  const db = getAdminSupabase()
  const pageSize = Math.min(Math.max(filters.pageSize ?? filters.limit ?? 80, 1), 200)
  const page = Math.max(filters.page ?? 1, 1)
  const from = (page - 1) * pageSize
  const to = from + pageSize - 1
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const todayDate = formatDateOnly(today)
  const soon = new Date(today)
  soon.setDate(soon.getDate() + 30)
  const soonDate = formatDateOnly(soon)
  let query = db
    .from('cleaners')
    .select(CLEANER_SELECT, { count: 'exact' })
    .order('updated_at', { ascending: false })

  const search = cleanString(filters.query, 120)
  if (search) {
    const escaped = search.replace(/[%_]/g, '\\$&')
    query = query.or(
      [
        `business_name.ilike.%${escaped}%`,
        `first_name.ilike.%${escaped}%`,
        `last_name.ilike.%${escaped}%`,
        `contact_name.ilike.%${escaped}%`,
        `email.ilike.%${escaped}%`,
        `phone.ilike.%${escaped}%`,
        `alternate_phone.ilike.%${escaped}%`,
        `suburb.ilike.%${escaped}%`,
        `postcode.ilike.%${escaped}%`,
        `city.ilike.%${escaped}%`,
        `state.ilike.%${escaped}%`,
        `abn.ilike.%${escaped}%`,
      ].join(',')
    )
  }

  if (filters.city && filters.city !== 'all') {
    query = query.eq('city', filters.city)
  }
  if (filters.state && filters.state !== 'all') {
    query = query.eq('state', filters.state)
  }
  if (filters.status && filters.status !== 'all') {
    query = query.eq('status', filters.status)
  }
  if (filters.service && filters.service !== 'all') {
    query = query.contains('services', [filters.service])
  }
  if (filters.compliance && filters.compliance !== 'all') {
    query = query.eq('compliance_status', filters.compliance)
  }
  if (filters.wwcc === 'checked') {
    query = query.eq('working_with_children_check', true)
  }
  if (filters.wwcc === 'missing') {
    query = query.eq('working_with_children_check', false)
  }
  if (filters.expiry === 'any_expired') {
    query = query.or(`insurance_expiry.lte.${todayDate},police_check_expiry.lte.${todayDate},induction_expiry.lte.${todayDate}`)
  }
  if (filters.expiry === 'any_expiring_30') {
    query = query.or([
      `and(insurance_expiry.gte.${todayDate},insurance_expiry.lte.${soonDate})`,
      `and(police_check_expiry.gte.${todayDate},police_check_expiry.lte.${soonDate})`,
      `and(induction_expiry.gte.${todayDate},induction_expiry.lte.${soonDate})`,
    ].join(','))
  }
  if (filters.expiry === 'insurance_expired') {
    query = query.lte('insurance_expiry', todayDate)
  }
  if (filters.expiry === 'police_expired') {
    query = query.lte('police_check_expiry', todayDate)
  }
  if (filters.expiry === 'induction_expired') {
    query = query.lte('induction_expiry', todayDate)
  }

  const { data, error, count } = await query.range(from, to)
  if (error) {
    console.error('[cleaners] Failed to search cleaners:', error)
    return { cleaners: [], total: 0, page, pageSize }
  }

  return {
    cleaners: (data ?? []) as CleanerRecord[],
    total: count ?? data?.length ?? 0,
    page,
    pageSize,
  }
}

export async function searchCleaners(filters: CleanerFilters = {}) {
  const result = await searchCleanerPage(filters)
  return result.cleaners
}

export async function searchAgentCleanerPage(filters: CleanerFilters & { state: string }): Promise<{
  cleaners: AgentCleanerSummary[]; total: number; page: number; pageSize: number
}> {
  const db = getAdminSupabase()
  const pageSize = Math.min(Math.max(filters.pageSize ?? 50, 1), 100)
  const page = Math.max(filters.page ?? 1, 1)
  let query = db.from('cleaners').select(AGENT_CLEANER_LIST_SELECT, { count: 'exact' })
    .eq('state', cleanString(filters.state, 8).toUpperCase()).order('updated_at', { ascending: false })
  const search = cleanString(filters.query, 120)
  if (search) query = query.or(agentCleanerSearchFilter(search))
  if (filters.status && filters.status !== 'all') query = query.eq('status', filters.status)
  if (filters.service && filters.service !== 'all') query = query.contains('services', [filters.service])
  if (filters.compliance && filters.compliance !== 'all') query = query.eq('compliance_status', filters.compliance)
  const from = (page - 1) * pageSize
  const { data, error, count } = await query.range(from, from + pageSize - 1)
  if (error) throw error
  return { cleaners: (data ?? []) as AgentCleanerSummary[], total: count ?? 0, page, pageSize }
}

export async function getCleanerTemplates() {
  const db = getAdminSupabase()
  const { data, error } = await db
    .from('cleaner_email_templates')
    .select(TEMPLATE_SELECT)
    .eq('is_active', true)
    .order('name', { ascending: true })

  if (error) {
    console.error('[cleaners] Failed to load templates:', error)
    return [] as CleanerEmailTemplate[]
  }

  return (data ?? []) as CleanerEmailTemplate[]
}

async function isListedCleaner(cleanerId: string) {
  const { data, error } = await getAdminSupabase()
    .from('cleaner_do_not_deal').select('id').eq('cleaner_id', cleanerId).maybeSingle()
  if (error) throw error
  return Boolean(data)
}

export async function getCleanerDetail(cleanerId: string) {
  const db = getAdminSupabase()
  const [{ data: cleaner, error: cleanerError }, { data: comments }, { data: emails }, { data: documents }] = await Promise.all([
    db.from('cleaners').select(CLEANER_SELECT).eq('id', cleanerId).single(),
    db.from('cleaner_comments').select(COMMENT_SELECT).eq('cleaner_id', cleanerId).order('created_at', { ascending: false }).limit(30),
    db.from('cleaner_emails').select(EMAIL_SELECT).eq('cleaner_id', cleanerId).order('created_at', { ascending: false }).limit(30),
    db.from('cleaner_documents').select(DOCUMENT_SELECT).eq('cleaner_id', cleanerId).order('created_at', { ascending: false }).limit(50),
  ])

  if (cleanerError) {
    throw cleanerError
  }

  return {
    cleaner: cleaner as CleanerRecord,
    doNotDeal: await isListedCleaner(cleanerId),
    comments: (comments ?? []) as CleanerComment[],
    emails: (emails ?? []) as CleanerEmail[],
    documents: (documents ?? []) as CleanerDocument[],
  }
}

export async function getCleanerDetailForState(cleanerId: string, state: string): Promise<AgentCleanerDetail> {
  const db = getAdminSupabase()
  const normalizedState = cleanString(state, 8).toUpperCase()
  const { data: cleaner, error: cleanerError } = await db
    .from('cleaners')
    .select(AGENT_CLEANER_DETAIL_SELECT)
    .eq('id', cleanerId)
    .eq('state', normalizedState)
    .single()

  if (cleanerError || !cleaner) throw new Error('Cleaner not found.')

  const [{ data: comments }, { data: emails }, { data: documents }, doNotDeal] = await Promise.all([
    db.from('cleaner_comments').select(COMMENT_SELECT).eq('cleaner_id', cleanerId).order('created_at', { ascending: false }).limit(30),
    db.from('cleaner_emails').select(AGENT_EMAIL_HISTORY_SELECT).eq('cleaner_id', cleanerId).order('created_at', { ascending: false }).limit(30),
    db.from('cleaner_documents').select(DOCUMENT_SELECT).eq('cleaner_id', cleanerId).order('created_at', { ascending: false }).limit(50),
    isListedCleaner(cleanerId),
  ])

  return {
    cleaner: cleaner as AgentCleanerRecord,
    doNotDeal,
    comments: (comments ?? []) as CleanerComment[],
    emails: (emails ?? []) as AgentCleanerEmailHistory[],
    documents: (documents ?? []) as CleanerDocument[],
  }
}

async function assertCleanerInState(cleanerId: string, state: string) {
  const { data, error } = await getAdminSupabase().from('cleaners').select('id')
    .eq('id', cleanerId).eq('state', cleanString(state, 8).toUpperCase()).single()
  if (error || !data) throw new Error('Cleaner not found.')
}

export async function createCleanerForState(payload: CleanerPayload, state: string, actor: CleanerAuditActor) {
  return createCleaner({ ...payload, state: cleanString(state, 8).toUpperCase() }, actor)
}

export async function updateCleanerForState(cleanerId: string, payload: Partial<CleanerPayload>, state: string, actor: CleanerAuditActor) {
  await assertCleanerInState(cleanerId, state)
  return updateCleaner(cleanerId, { ...payload, state: cleanString(state, 8).toUpperCase() }, actor)
}

export async function uploadCleanerDocumentForState(payload: Parameters<typeof uploadCleanerDocument>[0] & { state: string }) {
  await assertCleanerInState(payload.cleanerId, payload.state)
  return uploadCleanerDocument(payload)
}

export async function downloadCleanerDocumentForState(cleanerId: string, documentId: string, state: string) {
  await assertCleanerInState(cleanerId, state)
  return downloadCleanerDocument(cleanerId, documentId)
}

export async function deleteCleanerDocumentForState(cleanerId: string, documentId: string, state: string, actor: CleanerAuditActor) {
  await assertCleanerInState(cleanerId, state)
  return deleteCleanerDocument(cleanerId, documentId, actor)
}

export async function getCleanerAdminData() {
  const [cleanerPage, templates] = await Promise.all([
    searchCleanerPage({ page: 1, pageSize: 50 }),
    getCleanerTemplates(),
  ])
  const cleaners = cleanerPage.cleaners

  let selected = null as Awaited<ReturnType<typeof getCleanerDetail>> | null
  if (cleaners[0]?.id) {
    try {
      selected = await getCleanerDetail(cleaners[0].id)
    } catch (error) {
      console.error('[cleaners] Failed to load selected cleaner:', error)
    }
  }

  return { cleaners, templates, selected, total: cleanerPage.total, page: cleanerPage.page, pageSize: cleanerPage.pageSize }
}

export async function deleteCleanerPermanently(cleanerId: string, actor: CleanerAuditActor) {
  const { data, error } = await getAdminSupabase().rpc('delete_cleaner_permanently', {
    p_cleaner_id: cleanerId,
    p_actor_id: actor.id,
    p_actor_username: actor.username,
    p_actor_role: actor.role,
  })
  if (error) {
    if (error.code === '23503') throw new Error('This cleaner has a linked sale or offer and cannot be deleted. Cancel or reassign that operational record first.')
    if (error.message === 'cleaner_has_documents') throw new Error('Remove the uploaded documents before deleting this cleaner.')
    throw new Error('Unable to delete cleaner. Check that the cleaner deletion migration has been applied.')
  }
  return data === true
}

export async function deleteSampleCleaners(actor: CleanerAuditActor) {
  const db = getAdminSupabase()
  const { data, error } = await db
    .from('cleaners')
    .delete()
    .ilike('email', 'sample.cleaner.%@example.com')
    .select('id')

  if (error) {
    throw error
  }

  const deletedCount = data?.length ?? 0
  await writeAuditLog('cleaner', 'sample-cleaners', 'cleaner.sample_data.deleted', withActorDetails(actor, { deletedCount }))
  return deletedCount
}

export async function exportCleanersCsv(actor: CleanerAuditActor) {
  const db = getAdminSupabase()
  const { data, error } = await db
    .from('cleaners')
    .select(CLEANER_SELECT)
    .order('updated_at', { ascending: false })
    .limit(5000)

  if (error) {
    throw error
  }

  const header = CLEANER_CSV_COLUMNS.map((column) => csvCell(column.label)).join(',')
  const cleanerRows = (data ?? []) as CleanerRecord[]
  const rows = cleanerRows.map((cleaner) =>
    CLEANER_CSV_COLUMNS.map((column) => csvCell(cleaner[column.key])).join(',')
  )

  await writeAuditLog('cleaner', 'bulk-export', 'cleaner.exported', withActorDetails(actor, { count: cleanerRows.length }))
  return [header, ...rows].join('\n')
}

export async function importCleaners(
  records: Array<Partial<CleanerPayload>>,
  actor: CleanerAuditActor,
): Promise<CleanerImportResult> {
  if (!Array.isArray(records)) {
    throw new Error('Cleaner import must be an array of records.')
  }

  const result: CleanerImportResult = {
    created: 0,
    updated: 0,
    skipped: 0,
    errors: [],
  }
  const prepared: Array<{ payload: CleanerPayload; hasServiceAreas: boolean; rowNumber: number }> = []
  const seenEmails = new Set<string>()

  records.slice(0, 4000).forEach((record, index) => {
    try {
      const payload = normaliseCleanerImportPayload(record)
      assertCleanerPayload(payload)
      if (seenEmails.has(payload.email)) {
        result.skipped += 1
        result.errors.push(`Row ${index + 2}: duplicate email in CSV (${payload.email}).`)
        return
      }
      seenEmails.add(payload.email)
      prepared.push({
        payload,
        hasServiceAreas: Array.isArray(record.serviceAreas) && cleanServiceAreas(record.serviceAreas).length > 0,
        rowNumber: index + 2,
      })
    } catch (error) {
      result.skipped += 1
      result.errors.push(`Row ${index + 2}: ${error instanceof Error ? error.message : 'Invalid cleaner record.'}`)
    }
  })

  if (prepared.length === 0) {
    return result
  }

  const db = getAdminSupabase()
  const emails = prepared.map(({ payload }) => payload.email)
  const { data: existingRows, error: existingError } = await db
    .from('cleaners')
    .select('id, email')
    .in('email', emails)

  if (existingError) {
    throw existingError
  }

  const existingByEmail = new Map((existingRows ?? []).map((row) => [String(row.email).toLowerCase(), String(row.id)]))
  const { data: conflicts, error: conflictError } = await db.rpc('get_cleaner_do_not_deal_import_conflicts', {
    p_candidates: prepared.map(({ payload, rowNumber }) => ({
      row_number: rowNumber,
      cleaner_id: existingByEmail.get(payload.email) ?? null,
      email: payload.email,
      phone: payload.phone,
      alternate_phone: payload.alternatePhone ?? null,
    })),
  })
  if (conflictError || !Array.isArray(conflicts)) throw new Error('The Do Not Deal list could not be checked. Try the import again.')
  const blockedRows = new Set<number>(conflicts)
  const eligible = prepared.filter(({ rowNumber }) => {
    if (!blockedRows.has(rowNumber)) return true
    result.skipped += 1
    result.errors.push(`Row ${rowNumber}: ${CLEANER_DO_NOT_DEAL_MESSAGE}`)
    return false
  })
  const inserts = eligible.filter(({ payload }) => !existingByEmail.has(payload.email)).map(({ payload }) => ({
    ...toDbPayload(payload),
    status: payload.status ?? 'lead',
    services: payload.services ?? [],
    service_areas: payload.serviceAreas ?? [],
  }))
  const updates = eligible.filter(({ payload }) => existingByEmail.has(payload.email))

  for (const chunk of chunkArray(inserts, 500)) {
    const { error } = await db.from('cleaners').insert(chunk)
    if (error) {
      throwCleanerSaveError(error, actor)
    }
    result.created += chunk.length
  }

  for (const { payload: record, hasServiceAreas } of updates) {
    const cleanerId = existingByEmail.get(record.email)
    if (!cleanerId) continue
    const { error } = await db
      .from('cleaners')
      .update(toDbPayload({
        ...record,
        // Missing optional CSV names must not clear an existing business.
        businessName: record.businessName || undefined,
        serviceAreas: hasServiceAreas ? cleanerServiceAreasForImportUpdate(record.serviceAreas) : undefined,
      }))
      .eq('id', cleanerId)
    if (error) {
      result.skipped += 1
      result.errors.push(`${record.email}: ${error.message}`)
      continue
    }
    result.updated += 1
  }

  await writeAuditLog('cleaner', 'bulk-import', 'cleaner.imported', withActorDetails(actor, {
    created: result.created,
    updated: result.updated,
    skipped: result.skipped,
  }))

  return result
}

function throwCleanerSaveError(error: { code?: string; message?: string }, actor: CleanerAuditActor): never {
  if (error.code === '23514' && error.message === CLEANER_DO_NOT_DEAL_MESSAGE) {
    throw new Error(actor.role === 'cleaner_portal' ? 'Unable to save your cleaner details.' : CLEANER_DO_NOT_DEAL_MESSAGE)
  }
  if (error.code === '23505' && error.message?.includes('idx_cleaners_email_unique')) {
    throw new Error('A cleaner with this email address is already on file. Search the Cleaner Database by email and edit the existing record instead of creating another. Email addresses are matched regardless of capital letters.')
  }
  throw error
}

export async function createCleaner(payload: CleanerPayload, actor: CleanerAuditActor) {
  assertCleanerPayload(payload)
  const db = getAdminSupabase()
  const serviceAreas = normaliseCleanerServiceAreas(payload.serviceAreas, payload.suburb)
  const { data, error } = await db
    .from('cleaners')
    .insert({
      ...toDbPayload(payload),
      business_name: cleanString(payload.businessName, 160),
      status: payload.status ?? 'lead',
      services: payload.services ?? [],
      service_areas: serviceAreas,
    })
    .select(CLEANER_SELECT)
    .single()

  if (error) throwCleanerSaveError(error, actor)
  await writeAuditLog('cleaner', data.id, 'cleaner.created', withActorDetails(actor, { email: data.email }))
  return data as CleanerRecord
}

export async function updateCleaner(cleanerId: string, payload: Partial<CleanerPayload>, actor: CleanerAuditActor) {
  assertCleanerPayload(payload, true)
  const updatePayload = toDbPayload(payload)
  const db = getAdminSupabase()
  const { data, error } = await db
    .from('cleaners')
    .update(updatePayload)
    .eq('id', cleanerId)
    .select(CLEANER_SELECT)
    .single()

  if (error) throwCleanerSaveError(error, actor)
  await writeAuditLog('cleaner', cleanerId, 'cleaner.updated', withActorDetails(actor, {
    fields: Object.keys(updatePayload).filter((key) => updatePayload[key as keyof typeof updatePayload] !== undefined),
  }))
  return data as CleanerRecord
}

export async function addCleanerComment(cleanerId: string, comment: string, actor: CleanerAuditActor, state?: string) {
  const cleaned = cleanString(comment, 2000)
  if (!cleaned) {
    throw new Error('Comment is required.')
  }

  if (state) await assertCleanerInState(cleanerId, state)
  const db = getAdminSupabase()
  const { data, error } = await db
    .from('cleaner_comments')
    .insert({
      cleaner_id: cleanerId,
      author_name: actor.username,
      comment: cleaned,
    })
    .select(COMMENT_SELECT)
    .single()

  if (error) throw error
  await writeAuditLog('cleaner', cleanerId, 'cleaner.comment.created', withActorDetails(actor, { commentId: data.id }))
  return data as CleanerComment
}

export async function addCleanerCommentForState(
  cleanerId: string,
  state: string,
  comment: string,
  actor: CleanerAuditActor,
) {
  return addCleanerComment(cleanerId, comment, actor, state)
}

function sanitizeFileName(value: string) {
  return value
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140) || 'document'
}

export async function uploadCleanerDocument(payload: {
  cleanerId: string
  documentType: unknown
  fileName: string
  contentType?: string | null
  sizeBytes: number
  data: Buffer
  expiryDate?: string | null
  notes?: string | null
  actor: CleanerAuditActor
}) {
  const documentType = isCleanerDocumentType(payload.documentType) ? payload.documentType : 'other'
  const { fileName, contentType, sizeBytes } = validateDocumentContent(payload.data, payload.fileName, payload.contentType)
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const storagePath = `${payload.cleanerId}/${timestamp}-${fileName}`
  const db = getAdminSupabase()

  const { error: uploadError } = await db.storage
    .from(CLEANER_DOCUMENT_BUCKET)
    .upload(storagePath, payload.data, {
      contentType,
      upsert: false,
    })

  if (uploadError) {
    throw uploadError
  }

  const { data, error } = await db
    .from('cleaner_documents')
    .insert({
      cleaner_id: payload.cleanerId,
      document_type: documentType,
      file_name: fileName,
      storage_path: storagePath,
      content_type: contentType,
      size_bytes: sizeBytes,
      expiry_date: payload.expiryDate || null,
      notes: nullableString(payload.notes, 500),
      uploaded_by: payload.actor.username,
    })
    .select(DOCUMENT_SELECT)
    .single()

  if (error) {
    await db.storage.from(CLEANER_DOCUMENT_BUCKET).remove([storagePath])
    throw error
  }

  await writeAuditLog('cleaner', payload.cleanerId, 'cleaner.document.uploaded', withActorDetails(payload.actor, {
    documentId: data.id,
    documentType,
    fileName,
  }))

  return data as CleanerDocument
}

export async function downloadCleanerDocument(cleanerId: string, documentId: string) {
  const db = getAdminSupabase()
  const { data: document, error } = await db
    .from('cleaner_documents')
    .select(DOCUMENT_SELECT)
    .eq('cleaner_id', cleanerId)
    .eq('id', documentId)
    .single()

  if (error) {
    throw error
  }

  const { data: file, error: downloadError } = await db.storage
    .from(CLEANER_DOCUMENT_BUCKET)
    .download(document.storage_path)

  if (downloadError) {
    throw downloadError
  }

  return {
    document: document as CleanerDocument,
    file,
  }
}

export async function deleteCleanerDocument(cleanerId: string, documentId: string, actor: CleanerAuditActor) {
  const db = getAdminSupabase()
  const { data: document, error } = await db
    .from('cleaner_documents')
    .select(DOCUMENT_SELECT)
    .eq('cleaner_id', cleanerId)
    .eq('id', documentId)
    .single()

  if (error) {
    throw error
  }

  const { error: storageError } = await db.storage
    .from(CLEANER_DOCUMENT_BUCKET)
    .remove([document.storage_path])

  if (storageError) {
    throw storageError
  }

  const { error: deleteError } = await db
    .from('cleaner_documents')
    .delete()
    .eq('cleaner_id', cleanerId)
    .eq('id', documentId)

  if (deleteError) {
    throw deleteError
  }

  await writeAuditLog('cleaner', cleanerId, 'cleaner.document.deleted', withActorDetails(actor, {
    documentId,
    documentType: document.document_type,
    fileName: document.file_name,
  }))

  return document as CleanerDocument
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

function applyTemplateTokens(value: string, cleaner: CleanerRecord, escapeValues = false) {
  const firstName = cleaner.first_name ?? cleaner.contact_name.split(/\s+/)[0] ?? ''
  const lastName = cleaner.last_name ?? cleaner.contact_name.split(/\s+/).slice(1).join(' ')
  const values: Record<string, string> = {
    first_name: firstName,
    last_name: lastName,
    name: cleaner.contact_name,
    contact_name: cleaner.contact_name,
    company: cleaner.business_name,
    business_name: cleaner.business_name,
    email: cleaner.email,
    cleaner_email: cleaner.email,
    phone: cleaner.phone ?? '',
    address: cleaner.address ?? '',
    suburb: cleaner.suburb ?? '',
    postcode: cleaner.postcode ?? '',
    city: cleaner.city ?? '',
    state: cleaner.state ?? '',
    abn: cleaner.abn ?? '',
    services: (cleaner.services ?? []).join(', '),
  }
  const resolved = escapeValues
    ? Object.fromEntries(Object.entries(values).map(([key, replacement]) => [key, escapeHtml(replacement)]))
    : values
  return applyEmailMergeFields(value, resolved)
}

function getProviderMessageId(response: unknown) {
  if (!response || typeof response !== 'object') return null
  const record = response as Record<string, unknown>
  return typeof record.id === 'string' ? record.id : null
}

type CleanerEmailInput = {
  cleanerId: string
  state?: string
  templateId?: string | null
  templateName?: string | null
  subject: string
  body: string
  bodyHtml?: string
  bodyDocument?: Record<string, unknown> | null
  requestId?: string
  previewFingerprint?: string
  senderStaffId?: string
  actor: CleanerAuditActor
}

function buildCleanerEmailHtml(bodyHtml: string) {
  return `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; color: #111827; line-height: 1.55;">
      <div style="background: #1a2744; padding: 22px 24px;">
        <h1 style="color: white; margin: 0; font-size: 22px;">Secure Cleaning</h1>
      </div>
      <div style="padding: 24px;">${bodyHtml}</div>
    </div>
  `.trim()
}

async function prepareCleanerEmail(payload: CleanerEmailInput) {
  const detail = payload.state
    ? await getCleanerDetailForState(payload.cleanerId, payload.state)
    : await getCleanerDetail(payload.cleanerId)
  if (detail.doNotDeal) throw new Error('Email is blocked for this cleaner.')
  const cleaner = detail.cleaner
  const subject = applyTemplateTokens(cleanString(payload.subject, 240), cleaner)
  let requestedContent: RichEmailContent
  try {
    requestedContent = parseRichEmailContent(payload as unknown as Record<string, unknown>, { maxText: 20_000, maxHtml: 120_000 })
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'Message is required.')
  }
  const unsupportedFields = findUnsupportedEmailMergeFields(
    CLEANER_EMAIL_MERGE_FIELD_KEYS,
    String(payload.subject ?? ''),
    requestedContent.text,
    requestedContent.html,
  )
  if (unsupportedFields.length > 0) {
    throw new Error(`Remove or correct unsupported database fields: ${unsupportedFields.join(', ')}.`)
  }
  const content = {
    document: requestedContent.document,
    html: sanitizeRichEmailHtml(applyTemplateTokens(requestedContent.html, cleaner, true)),
    text: applyTemplateTokens(requestedContent.text, cleaner),
  }
  if (!subject || !content.text) throw new Error('Subject and message are required.')

  const sender = await resolveCleanerEmailSender(payload.actor, payload.senderStaffId, payload.state)
  const senderEmail = sender.email
  const from = sender.from
  const finalHtml = buildCleanerEmailHtml(`${content.html}<div style="margin-top:28px">${plainTextToEmailHtml(sender.signature)}</div>`)
  const finalText = `${content.text}\n\n${sender.signature}`
  const previewFingerprint = richEmailFingerprint({ subject, html: finalHtml, text: finalText, context: JSON.stringify([cleaner.id, cleaner.email, from, senderEmail, sender.id, payload.actor.id]) })
  return { detail, cleaner, subject, content, senderEmail, from, finalHtml, finalText, previewFingerprint }
}

export async function previewCleanerEmail(payload: CleanerEmailInput) {
  const prepared = await prepareCleanerEmail(payload)
  return {
    subject: prepared.subject,
    from: prepared.from,
    to: prepared.cleaner.email,
    cc: prepared.senderEmail,
    replyTo: prepared.senderEmail,
    html: prepared.finalHtml,
    text: prepared.finalText,
    previewFingerprint: prepared.previewFingerprint,
  }
}

export async function sendCleanerEmail(payload: CleanerEmailInput) {
  const prepared = await prepareCleanerEmail(payload)
  const { cleaner, subject, content, senderEmail, from, finalHtml, finalText, previewFingerprint } = prepared
  if (cleanString(payload.previewFingerprint, 100) !== previewFingerprint) {
    throw new Error('Preview this exact email before sending it.')
  }

  const db = getAdminSupabase()

  if (payload.state) await assertCleanerInState(cleaner.id, payload.state)

  // The server-recomputed preview fingerprint identifies the exact actor, recipient, sender and rendered message.
  // A unique reservation survives response loss and prevents concurrent duplicate sends.
  if (payload.requestId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.requestId)) throw new Error('Invalid email request.')
  const deliveryKey = payload.requestId ? createHash('sha256').update(JSON.stringify([payload.actor.id, payload.requestId, previewFingerprint])).digest('hex') : previewFingerprint
  let { data: emailRow, error: insertError } = await db
    .from('cleaner_emails')
    .insert({
      individual_delivery_key: deliveryKey,
      individual_draft_fingerprint: previewFingerprint,
      delivery_outcome: 'sending',
      cleaner_id: cleaner.id,
      template_id: payload.templateId || null,
      template_name: payload.templateName || null,
      to_email: cleaner.email,
      subject,
      body: content.text,
      body_html_snapshot: content.html,
      body_document_snapshot: content.document,
      final_html_snapshot: finalHtml,
      final_text_snapshot: finalText,
      status: 'draft',
      sent_by: payload.actor.username,
    })
    .select(EMAIL_SELECT)
    .single()

  const uncertain = 'Delivery may already have occurred. Check email history and provider activity before sending another copy.'
  if (insertError?.code === '23505') {
    const { data: existing, error } = await db.from('cleaner_emails').select(EMAIL_SELECT)
      .eq('individual_delivery_key', deliveryKey).single()
    if (error || !existing) throw new Error(uncertain)
    if (existing.delivery_outcome === 'sent') return existing as CleanerEmail
    if (existing.delivery_outcome !== 'failed') throw new Error(uncertain)
    // Only a definitive provider rejection can be retried; claim it atomically.
    const retry = await db.from('cleaner_emails').update({ delivery_outcome: 'sending', status: 'draft', error_message: null })
      .eq('id', existing.id).eq('delivery_outcome', 'failed').select(EMAIL_SELECT).maybeSingle()
    if (retry.error || !retry.data) throw new Error(uncertain)
    emailRow = retry.data
    insertError = null
  }
  if (insertError) throw insertError
  if (!emailRow) throw new Error('Unable to reserve this email.')

  let outcome: 'sent' | 'failed' | 'unknown' = 'sent'
  let providerMessageId: string | null = null
  try {
    const response = await sendEmailOrThrow({ from, to: cleaner.email, cc: senderEmail, replyTo: senderEmail, subject, html: finalHtml, text: finalText }, { idempotencyKey: `cleaner-email/${emailRow.id}` })
    providerMessageId = getProviderMessageId(response)
    if (!providerMessageId) throw new Error('Missing provider confirmation.')
  } catch (error) {
    outcome = error instanceof EmailProviderRejectedError && (error.outcome === 'not_sent'
      || ['validation_error', 'missing_required_field', 'invalid_access', 'invalid_api_key', 'rate_limit_exceeded'].includes(error.providerErrorName || ''))
      ? 'failed' : 'unknown'
  }
  // Persistence and audit errors must never convert accepted delivery into retryable failure.
  const { data: completed, error: completionError } = await db.from('cleaner_emails').update({
    delivery_outcome: outcome,
    status: outcome === 'sent' ? 'sent' : outcome === 'failed' ? 'failed' : 'draft',
    provider_message_id: providerMessageId,
    sent_at: outcome === 'sent' ? new Date().toISOString() : null,
    error_message: outcome === 'unknown' ? uncertain : outcome === 'failed' ? 'Provider rejected this email. Correct the issue before retrying.' : null,
  }).eq('id', emailRow.id).eq('delivery_outcome', 'sending').select(EMAIL_SELECT).single()
  if (completionError || !completed) throw new Error(uncertain)
  await writeAuditLog('cleaner', cleaner.id, `cleaner.email.${outcome}`, withActorDetails(payload.actor, { emailId: emailRow.id, providerMessageId }))
  if (outcome !== 'sent') throw new Error(completed.error_message || uncertain)
  return completed as CleanerEmail
}

export async function sendCleanerEmailForState(payload: {
  cleanerId: string
  state: string
  templateId?: string | null
  subject: string
  body: string
  bodyHtml?: string
  bodyDocument?: Record<string, unknown> | null
  requestId?: string
  previewFingerprint?: string
  senderStaffId?: string
  actor: CleanerAuditActor
}) {
  let templateName: string | null = null
  if (payload.templateId) {
    const { data: template, error } = await getAdminSupabase()
      .from('cleaner_email_templates')
      .select('id, name')
      .eq('id', payload.templateId)
      .eq('is_active', true)
      .single()
    if (error || !template) throw new Error('Email template not found.')
    templateName = template.name
  }

  const email = await sendCleanerEmail({
    cleanerId: payload.cleanerId,
    state: payload.state,
    templateId: payload.templateId || null,
    templateName,
    subject: payload.subject,
    body: payload.body,
    bodyHtml: payload.bodyHtml,
    bodyDocument: payload.bodyDocument,
    requestId: payload.requestId,
    previewFingerprint: payload.previewFingerprint,
    senderStaffId: payload.senderStaffId,
    actor: payload.actor,
  })
  return toAgentCleanerEmailHistory(email)
}
