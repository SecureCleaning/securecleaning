import { getCrmCommissionSources, resolveCrmCommissionSource } from '@/lib/commissionSources'
import { usesMelbournePriority, compareBookingPriority } from '@/lib/availabilityPriority'
import { crmCleaningFrequency, crmCleaningTime, resolveCrmCleaningPreferences } from '@/lib/crmCleaningPreferences'
import { getPremisesCatalog, validatePremisesSelection } from '@/lib/premisesCatalogServer'
import { getAdminSupabase } from '@/lib/supabase'
import { ClientCrmError } from '@/lib/clientCrmErrors'
import { normalizeCrmTemplateDocumentIds, type CrmTemplateDocument } from '@/lib/clientCrmTemplateDocuments'
import { parseRichEmailContent } from '@/lib/richEmailServer'
import { CLIENT_EMAIL_MERGE_FIELD_KEYS, findUnsupportedEmailMergeFields } from '@/lib/emailMergeFields'
import { findMatchingZones, getAvailabilityConfig } from '@/lib/availability'
import { canAgentSelfAssignCrmRegion, getCrmAgentRegion } from '@/lib/clientCrmAssignment'
import { listStaffAccounts, type StaffAccount } from '@/lib/staffAccounts'
import type { ClientCrmActor } from '@/lib/clientCrmAuth'
import { crmPostcodeMatchesRegion } from '@/lib/clientCrmLocation'
import { normalizeCrmPhone } from '@/lib/clientCrmOpportunity'
import {
  buildContactSourceExplanation,
  canActorAccessAssignedOpportunity,
  isInspectionStaffAccount,
  isValidCrmEmail,
  normalizeCrmContactBasis,
  normalizeCrmEmail,
  normalizeCrmPostcode,
  normalizeCrmSourceType,
  normalizeCrmStage,
  requiresNamedSourceProvider,
  type CrmContactBasis,
  type CrmSourceType,
} from '@/lib/clientCrmPolicy'

export type CrmAgentOption = Pick<StaffAccount, 'id' | 'displayName' | 'email' | 'jobTitle' | 'phone' | 'availabilityAssigneeId' | 'active'>
export type CrmSenderOption = Pick<StaffAccount, 'id' | 'displayName' | 'email' | 'jobTitle' | 'phone' | 'role' | 'availabilityAssigneeId' | 'active'>

// Renata Mezedi's Team Access account. The regional profile link can change.
const NSW_CRM_DEFAULT_STAFF_ID = '72bddeab-8e0e-4bb2-bee4-c48cafbeede6'

export type CrmQuoteSend = {
  id: string; quoteRef: string; version: number; at: string; subject: string
  senderName: string; recipient: string; hasEmail: boolean; hasDocument: boolean
}
export type CrmQuoteHistory = {
  id: string
  quoteRef: string
  status: string
  sequenceNumber: number
  createdAt: string
  hasFinalDocument: boolean
  finalDocumentVersion: number | null
  finalQuoteSentAt: string | null
}

export type CrmInspectionSummary = {
  bookingRef: string
  scheduledFor: string
  endsAt: string
  status: string
  assignedAgentName: string | null
}

export type CrmOpportunity = {
  id: string
  organisationId: string | null
  contactId: string | null
  siteId: string | null
  cycleNumber: number
  email: string
  businessName: string
  contactName: string
  firstName: string
  lastName: string
  positionTitle: string
  phone: string
  cleaningFrequency?: string
  cleaningTimePreference?: string
  premisesType?: string
  premisesTypeOther?: string
  siteName: string
  address: string
  suburb: string
  postcode: string
  city: 'melbourne' | 'sydney' | 'brisbane' | null
  state: string
  sourceType: CrmSourceType | string
  sourceProvider: string
  telemarketingCompanies?: string[]
  sourceExplanation: string
  contactBasis: CrmContactBasis | string
  stage: string
  notes: string
  nextFollowUpAt: string | null
  assignedStaffId: string | null
  assignedStaffName: string | null
  createdAt: string
  updatedAt: string
  organisationUpdatedAt: string
  contactUpdatedAt: string
  siteUpdatedAt: string | null
  suppressed: boolean
  suppression: { reason: string; source: string; createdAt: string; updatedAt: string } | null
  hasContactUnresolvedEmail: boolean
  productId: string | null
  productStatus: string | null
  scheduledInspections: CrmInspectionSummary[]
  quoteSends?: CrmQuoteSend[]
  quotes: CrmQuoteHistory[]
  communications: CrmCommunication[]
  internalNotes: CrmInternalNote[]
}

export type CrmInternalNote = {
  id: string
  body: string
  authorName: string
  createdAt: string
}

export type CrmEmailTemplate = {
  smsNotification?: string | null
  followUpDays: number | null
  followUpNote: string
  id: string
  name: string
  description: string
  category: string
  purpose: 'marketing' | 'transactional'
  visibility: 'shared' | 'personal'
  status: 'draft' | 'published' | 'archived'
  subject: string
  body: string
  bodyHtml: string
  bodyDocument: Record<string, unknown> | null
  attachments: CrmTemplateDocument[]
  currentVersion: number
  createdByStaffId: string | null
  updatedAt: string
}

export type CrmCommunication = {
  sms?: { status: string; reason: string | null; message: string; mobile: string } | null
  followUpToId: string | null
  id: string
  opportunityId: string
  templateId: string | null
  templateVersion: number | null
  purpose: 'marketing' | 'transactional'
  toEmail: string
  senderName: string
  subject: string
  finalHtml: string | null
  finalText: string | null
  status: 'sending' | 'sent' | 'rejected' | 'unknown'
  sentAt: string | null
  createdAt: string
}

export { ClientCrmError } from '@/lib/clientCrmErrors'

function clean(value: unknown, maxLength = 500) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function cityFromInput(value: unknown): 'melbourne' | 'sydney' | 'brisbane' | null {
  return value === 'melbourne' || value === 'sydney' || value === 'brisbane' ? value : null
}

function resolvePublicContactMatch(rows: Array<Record<string, unknown>>, input: {
  businessName: string
  contactName: string
  phone?: string
}) {
  if (rows.length === 0) return null
  const normalizedBusiness = input.businessName.trim().toLowerCase()
  const normalizedContact = input.contactName.trim().toLowerCase()
  const normalizedPhone = normalizeCrmPhone(input.phone)
  const matching = rows.filter((row) => {
    const savedPhone = normalizeCrmPhone(typeof row.phone === 'string' ? row.phone : null)
    return String(row.business_name ?? '').trim().toLowerCase() === normalizedBusiness
      && String(row.contact_name ?? '').trim().toLowerCase() === normalizedContact
      && (Boolean(savedPhone) && Boolean(normalizedPhone) && savedPhone === normalizedPhone)
  })
  if (matching.length !== 1) {
    throw new ClientCrmError('These contact details match more than one existing client record or conflict with the saved record. Please contact Secure Cleaning so we can reconcile the client before continuing.', 409)
  }
  return matching[0]
}

export async function resolvePublicSubmissionClient(input: {
  businessName: string
  contactName: string
  email: string
  phone?: string
  address?: string
  city: 'melbourne' | 'sydney' | 'brisbane'
}) {
  const db = getAdminSupabase()
  const email = normalizeCrmEmail(input.email)
  const { data: existingRows, error: existingError } = await db.rpc('find_client_crm_contacts_by_email', { p_email: email })
  if (existingError) throw existingError
  const existing = resolvePublicContactMatch((existingRows ?? []) as Array<Record<string, unknown>>, input)
  if (existing?.id) return { id: String(existing.id), existing: true }

  const { data: created, error: createError } = await db.from('clients').insert({
    business_name: input.businessName,
    contact_name: input.contactName,
    email,
    phone: input.phone || null,
    address: input.address || null,
    city: input.city,
  }).select('id').single()
  if (!createError && created?.id) return { id: created.id, existing: false }
  if (createError?.code !== '23505') throw createError

  const { data: racedRows, error: racedError } = await db.rpc('find_client_crm_contacts_by_email', { p_email: email })
  if (racedError) throw racedError
  const raced = resolvePublicContactMatch((racedRows ?? []) as Array<Record<string, unknown>>, input)
  if (!raced?.id) throw createError
  return { id: String(raced.id), existing: true }
}

async function getCrmAutomaticAssignment(input: {
  address?: string
  suburb?: string
  postcode?: string
  city: 'melbourne' | 'sydney' | 'brisbane'
}) {
  const [config, staff] = await Promise.all([
    getAvailabilityConfig(),
    listStaffAccounts(),
  ])
  const searchText = [input.address, input.suburb, input.postcode].filter(Boolean).join(' ')
  const matchingZoneIds = new Set(findMatchingZones(searchText, input.city, config).map((zone) => zone.id))
  const priorityMode = usesMelbournePriority(config, input.city)
  const assigneeIds = new Set(config.weeklySlots
    .filter((slot) => slot.active && slot.date === undefined && slot.city === input.city && slot.zoneIds.some((zoneId) => matchingZoneIds.has(zoneId)))
    .map((slot) => slot.assigneeId))
  const eligibleProfiles = config.assignees.filter(a => a.active && a.city === input.city)
  const eligibleStaff = staff.filter(account =>
    isInspectionStaffAccount(account) && eligibleProfiles.some(profile => profile.id === account.availabilityAssigneeId),
  )
  const regionalDefault = input.city === 'sydney' && crmPostcodeMatchesRegion(input.postcode ?? '', input.city)
    ? eligibleStaff.find(account => account.id === NSW_CRM_DEFAULT_STAFF_ID && account.role === 'agent')
    : undefined
  const zoneStaff = eligibleStaff
    .filter(account => assigneeIds.has(account.availabilityAssigneeId!) && account.id !== regionalDefault?.id)
    .sort((a, b) => priorityMode ? compareBookingPriority(eligibleProfiles.find(p => p.id === a.availabilityAssigneeId)!, eligibleProfiles.find(p => p.id === b.availabilityAssigneeId)!) : 0)
  const orderedStaff = regionalDefault ? [regionalDefault, ...zoneStaff] : zoneStaff
  return {
    method: regionalDefault ? 'regional_default' : zoneStaff.length ? 'postcode_auto' : 'unassigned',
    candidates: orderedStaff.map((account) => ({
      id: account.id,
      displayName: account.displayName,
      email: account.email,
      jobTitle: account.jobTitle,
      phone: account.phone,
      availabilityAssigneeId: account.availabilityAssigneeId,
      active: account.active,
    })),
  }
}

async function getAllowedCrmAgents(actor: ClientCrmActor) {
  if (actor.role === 'agent') {
    return isInspectionStaffAccount(actor) ? [{
      id: actor.id,
      displayName: actor.displayName,
      email: actor.email,
      jobTitle: actor.jobTitle,
      phone: actor.phone,
      availabilityAssigneeId: actor.availabilityAssigneeId,
      active: actor.active,
    }] : []
  }
  return (await listStaffAccounts())
    .filter(isInspectionStaffAccount)
    .map((account) => ({
      id: account.id,
      displayName: account.displayName,
      email: account.email,
      jobTitle: account.jobTitle,
      phone: account.phone,
      availabilityAssigneeId: account.availabilityAssigneeId,
      active: account.active,
    }))
}

async function getAllowedCrmSenders(actor: ClientCrmActor): Promise<CrmSenderOption[]> {
  if (actor.role === 'agent') return [actor]
  return (await listStaffAccounts())
    .filter((account) => account.active && ['owner', 'manager', 'agent'].includes(account.role))
    .map((account) => ({
      id: account.id,
      displayName: account.displayName,
      email: account.email,
      jobTitle: account.jobTitle,
      phone: account.phone,
      role: account.role,
      availabilityAssigneeId: account.availabilityAssigneeId,
      active: account.active,
    }))
}

function mapTemplate(row: Record<string, unknown>): CrmEmailTemplate {
  return {
    smsNotification: typeof row.sms_notification === 'string' ? row.sms_notification : null,
    followUpDays: typeof row.follow_up_days === 'number' ? row.follow_up_days : null,
    followUpNote: String(row.follow_up_note ?? ''),
    id: String(row.id),
    name: String(row.name ?? ''),
    description: String(row.description ?? ''),
    category: String(row.category ?? ''),
    purpose: row.purpose === 'transactional' ? 'transactional' : 'marketing',
    visibility: row.visibility === 'personal' ? 'personal' : 'shared',
    status: row.status === 'draft' || row.status === 'archived' ? row.status : 'published',
    subject: String(row.subject ?? ''),
    body: String(row.body ?? ''),
    bodyHtml: String(row.body_html ?? ''),
    bodyDocument: row.body_document && typeof row.body_document === 'object' ? row.body_document as Record<string, unknown> : null,
    attachments: [],
    currentVersion: Number(row.current_version ?? 1),
    createdByStaffId: typeof row.created_by_staff_id === 'string' ? row.created_by_staff_id : null,
    updatedAt: String(row.updated_at ?? ''),
  }
}

function mapCommunication(row: Record<string, unknown>): CrmCommunication {
  return {
    id: String(row.id),
    opportunityId: String(row.opportunity_id),
    templateId: typeof row.template_id === 'string' ? row.template_id : null,
    templateVersion: typeof row.template_version === 'number' ? row.template_version : null,
    purpose: row.purpose === 'transactional' ? 'transactional' : 'marketing',
    toEmail: String(row.to_email ?? ''),
    senderName: String(row.sender_name ?? ''),
    followUpToId: typeof row.follow_up_to_id === 'string' ? row.follow_up_to_id : null,
    subject: String(row.subject_snapshot ?? ''),
    finalHtml: typeof row.final_html_snapshot === 'string' ? row.final_html_snapshot : null,
    finalText: typeof row.final_text_snapshot === 'string' ? row.final_text_snapshot : null,
    status: row.status === 'sent' || row.status === 'rejected' || row.status === 'unknown' ? row.status : 'sending',
    sentAt: typeof row.sent_at === 'string' ? row.sent_at : null,
    createdAt: String(row.created_at ?? ''),
  }
}

export async function getClientCrmWorkspace(actor: ClientCrmActor, followUpsOnly = false, requestedOpportunityId = '') {
  const db = getAdminSupabase()
  let opportunityQuery = db
    .from('crm_opportunities')
    .select('id, organisation_id, primary_contact_id, site_id, assigned_staff_id, stage, cycle_number, notes, next_follow_up_at, created_at, updated_at, cleaning_frequency, cleaning_time_preference')
    .order('updated_at', { ascending: false })
    .limit(200)
  if (actor.role === 'agent') opportunityQuery = opportunityQuery.eq('assigned_staff_id', actor.id)

  async function readOpportunities() {
    if (!followUpsOnly) {
      const result = await opportunityQuery
      if (result.error || !requestedOpportunityId || (result.data ?? []).some((row) => row.id === requestedOpportunityId)) return result
      let selectedQuery = db.from('crm_opportunities').select('id, organisation_id, primary_contact_id, site_id, assigned_staff_id, stage, cycle_number, notes, next_follow_up_at, created_at, updated_at, cleaning_frequency, cleaning_time_preference').eq('id', requestedOpportunityId)
      if (actor.role === 'agent') selectedQuery = selectedQuery.eq('assigned_staff_id', actor.id)
      const selected = await selectedQuery.maybeSingle()
      if (selected.error) return { data: null, error: selected.error }
      return { data: selected.data ? [selected.data, ...(result.data ?? [])] : result.data, error: null }
    }
    const rows: Record<string, unknown>[] = []
    for (let offset = 0; ; offset += 200) {
      let query = db.from('crm_opportunities').select('id, organisation_id, primary_contact_id, site_id, assigned_staff_id, stage, cycle_number, notes, next_follow_up_at, created_at, updated_at, cleaning_frequency, cleaning_time_preference').not('next_follow_up_at', 'is', null).not('stage', 'in', '(won,lost,cancelled)').order('next_follow_up_at').order('id').range(offset, offset + 199)
      if (actor.role === 'agent') query = query.eq('assigned_staff_id', actor.id)
      const result = await query
      if (result.error) return result
      rows.push(...(result.data ?? []))
      if ((result.data ?? []).length < 200) return { data: rows, error: null }
    }
  }
  const [opportunitiesResult, templatesResult, agents, senders] = await Promise.all([
    readOpportunities(),
    db.from('crm_email_templates')
      .select('id, name, description, category, purpose, visibility, status, subject, body, body_html, body_document, follow_up_days, follow_up_note, sms_notification, current_version, created_by_staff_id, updated_at')
      .neq('status', 'archived')
      .order('name', { ascending: true }),
    getAllowedCrmAgents(actor),
    getAllowedCrmSenders(actor),
  ])
  if (opportunitiesResult.error) throw opportunitiesResult.error
  if (templatesResult.error) throw templatesResult.error

  const templateRows = ((templatesResult.data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => row.created_by_staff_id === actor.id || row.visibility === 'shared')
  const templateIds = templateRows.map((row) => String(row.id))
  const templateDocumentLinks = templateIds.length > 0
    ? await db.from('crm_email_template_version_documents')
      .select('template_id,template_version,document_id,position')
      .in('template_id', templateIds)
      .order('position', { ascending: true })
    : { data: [], error: null }
  if (templateDocumentLinks.error) throw templateDocumentLinks.error
  const currentVersions = new Map(templateRows.map((row) => [String(row.id), Number(row.current_version ?? 1)]))
  const currentTemplateDocumentLinks = (templateDocumentLinks.data ?? [])
    .filter((link) => currentVersions.get(String(link.template_id)) === Number(link.template_version))
  const linkedDocumentIds = [...new Set(currentTemplateDocumentLinks.map((link) => String(link.document_id)))]
  const templateDocumentsResult = actor.role === 'agent'
    ? linkedDocumentIds.length > 0
      ? await db.from('crm_email_template_documents')
        .select('id,file_name,size_bytes,sha256,created_at')
        .in('id', linkedDocumentIds)
        .eq('status', 'active')
        .not('sha256', 'is', null)
        .order('created_at', { ascending: false })
      : { data: [], error: null }
    : await db.from('crm_email_template_documents')
      .select('id,file_name,size_bytes,sha256,created_at')
      .eq('status', 'active')
      .not('sha256', 'is', null)
      .order('created_at', { ascending: false })
  if (templateDocumentsResult.error) throw templateDocumentsResult.error
  const templateDocuments: CrmTemplateDocument[] = (templateDocumentsResult.data ?? []).map((row) => ({
    id: String(row.id),
    fileName: String(row.file_name ?? ''),
    sizeBytes: Number(row.size_bytes ?? 0),
    sha256: String(row.sha256 ?? ''),
    createdAt: String(row.created_at ?? ''),
  }))
  const templateDocumentsById = new Map(templateDocuments.map((document) => [document.id, document]))

  const opportunityRows = (opportunitiesResult.data ?? []) as Array<Record<string, unknown>>
  const opportunityIds = opportunityRows.map((row) => String(row.id))
  const contactIds = Array.from(new Set(opportunityRows.map((row) => String(row.primary_contact_id ?? '')).filter(Boolean)))
  const siteIds = Array.from(new Set(opportunityRows.map((row) => String(row.site_id ?? '')).filter(Boolean)))
  const organisationIds = Array.from(new Set(opportunityRows.map((row) => String(row.organisation_id ?? '')).filter(Boolean)))
  const [organisations, contacts, sites, intakeLinks, quoteLinks, scheduledInspections, emails, unresolvedEmails] = await Promise.all([
    organisationIds.length > 0
      ? db.from('crm_organisations').select('id, business_name, updated_at').in('id', organisationIds)
      : Promise.resolve({ data: [], error: null }),
    contactIds.length > 0
      ? db.from('clients').select('id, business_name, contact_name, first_name, last_name, position_title, email, phone, city, updated_at').in('id', contactIds)
      : Promise.resolve({ data: [], error: null }),
    siteIds.length > 0
      ? db.from('sites').select('id, site_name, address, suburb, postcode, city, premises_type, premises_type_other, updated_at').in('id', siteIds)
      : Promise.resolve({ data: [], error: null }),
    opportunityIds.length > 0
      ? db.from('crm_opportunity_intakes').select('opportunity_id, lead_id, linked_at').in('opportunity_id', opportunityIds).order('linked_at', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    opportunityIds.length > 0
      ? db.from('crm_opportunity_quotes').select('opportunity_id, quote_id, sequence_number').in('opportunity_id', opportunityIds).order('sequence_number', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    opportunityIds.length > 0
      ? db.from('bookings')
        .select('booking_ref, opportunity_id, status, inspection_scheduled_for, inputs')
        .in('opportunity_id', opportunityIds)
        .in('status', ['pending', 'confirmed', 'in_progress'])
        .eq('inspection_status', 'scheduled')
        .order('inspection_scheduled_for', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    opportunityIds.length > 0
    ? await db.from('crm_communications')
      .select('id, opportunity_id, template_id, template_version, purpose, to_email, sender_name, subject_snapshot, status, sent_at, created_at, follow_up_to_id')
      .in('opportunity_id', opportunityIds)
      .order('created_at', { ascending: false })
    : Promise.resolve({ data: [], error: null }),
    contactIds.length > 0
      ? db.from('crm_communications').select('contact_id').in('contact_id', contactIds).in('status', ['sending', 'unknown'])
      : Promise.resolve({ data: [], error: null }),
  ])
  for (const result of [organisations, contacts, sites, intakeLinks, quoteLinks, scheduledInspections, emails, unresolvedEmails]) {
    if (result.error) throw result.error
  }

  const intakeIds = Array.from(new Set((intakeLinks.data ?? []).map((row) => String(row.lead_id))))
  const quoteIds = Array.from(new Set((quoteLinks.data ?? []).map((row) => String(row.quote_id))))
  const [intakes, quotes, products] = await Promise.all([
    intakeIds.length > 0
      ? db.from('leads').select('id, source, source_provider, source_explanation, contact_basis, address, suburb, postcode, city').in('id', intakeIds)
      : Promise.resolve({ data: [], error: null }),
    quoteIds.length > 0
      ? db.from('quotes').select('id, quote_ref, status, created_at, cleaning_frequency:inputs->>frequency, cleaning_time_preference:inputs->>timePreference, document_version:final_quote_document->version, final_quote_document_version, final_quote_sent_at').in('id', quoteIds)
      : Promise.resolve({ data: [], error: null }),
    opportunityIds.length > 0
      ? db.from('contract_products').select('id, opportunity_id, status').in('opportunity_id', opportunityIds)
      : Promise.resolve({ data: [], error: null }),
  ])
  if (intakes.error) throw intakes.error
  if (quotes.error) throw quotes.error
  if (products.error) throw products.error

  const quoteRefs = (quotes.data ?? []).map(quote => String(quote.quote_ref))
  const sends = quoteRefs.length ? await db.from('quote_send_attempts')
    .select('id,quote_ref,document_version,finalized_at,provider_accepted_at,actor,recipient,email_subject:email_snapshot->>subject,snapshot_version:document_snapshot->>version')
    .in('quote_ref', quoteRefs).eq('status', 'finalized') : { data: [], error: null }
  if (sends.error) throw sends.error
  const organisationsById = new Map((organisations.data ?? []).map((row) => [String(row.id), row]))
  const contactsById = new Map((contacts.data ?? []).map((row) => [String(row.id), row]))
  const sitesById = new Map((sites.data ?? []).map((row) => [String(row.id), row]))
  const intakesById = new Map((intakes.data ?? []).map((row) => [String(row.id), row]))
  const telemarketingByOpportunity = new Map<string, Set<string>>()
  const primaryIntakeByOpportunity = new Map<string, Record<string, unknown>>()
  for (const link of intakeLinks.data ?? []) {
    const opportunityId = String(link.opportunity_id)
    const linkedIntake = intakesById.get(String(link.lead_id))
    if (linkedIntake?.source === 'telemarketing_partner') {
      const companies = telemarketingByOpportunity.get(opportunityId) ?? new Set<string>()
      companies.add(String(linkedIntake.source_provider || 'Telemarketing partner'))
      telemarketingByOpportunity.set(opportunityId, companies)
    }
    if (!primaryIntakeByOpportunity.has(opportunityId)) {
      const intake = intakesById.get(String(link.lead_id))
      if (intake) primaryIntakeByOpportunity.set(opportunityId, intake)
    }
  }
  const normalizedEmails = Array.from(new Set((contacts.data ?? []).map((row) => normalizeCrmEmail(row.email)).filter(Boolean)))
  const suppressions = normalizedEmails.length > 0
    ? await db.from('crm_email_suppressions').select('email_normalized, reason, source, created_at, updated_at').in('email_normalized', normalizedEmails)
    : { data: [], error: null }
  if (suppressions.error) throw suppressions.error
  const suppressionsByEmail = new Map((suppressions.data ?? []).map((row) => [row.email_normalized, {
    reason: String(row.reason ?? ''),
    source: String(row.source ?? ''),
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
  }]))
  const unresolvedContactIds = new Set((unresolvedEmails.data ?? []).map((row) => String(row.contact_id)))
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.displayName]))
  const agentNamesByAvailabilityId = new Map(agents.flatMap((agent) => (
    agent.availabilityAssigneeId ? [[agent.availabilityAssigneeId, agent.displayName] as const] : []
  )))
  const inspectionsByOpportunity = new Map<string, CrmInspectionSummary[]>()
  for (const row of (scheduledInspections.data ?? []) as Array<Record<string, unknown>>) {
    const opportunityId = String(row.opportunity_id ?? '')
    const scheduledFor = String(row.inspection_scheduled_for ?? '')
    const start = new Date(scheduledFor)
    if (!opportunityId || Number.isNaN(start.getTime())) continue
    const inputs = row.inputs && typeof row.inputs === 'object' ? row.inputs as Record<string, unknown> : {}
    const requestedDuration = Number(inputs.inspectionDurationMinutes)
    const durationMinutes = Number.isInteger(requestedDuration) && requestedDuration >= 15 && requestedDuration <= 480
      ? requestedDuration
      : 10
    const availabilityAssigneeId = typeof inputs.preferredInspectionAssigneeId === 'string'
      ? inputs.preferredInspectionAssigneeId
      : ''
    const summary: CrmInspectionSummary = {
      bookingRef: String(row.booking_ref ?? ''),
      scheduledFor: start.toISOString(),
      endsAt: new Date(start.getTime() + durationMinutes * 60_000).toISOString(),
      status: String(row.status ?? 'pending'),
      assignedAgentName: agentNamesByAvailabilityId.get(availabilityAssigneeId) ?? null,
    }
    inspectionsByOpportunity.set(opportunityId, [
      ...(inspectionsByOpportunity.get(opportunityId) ?? []),
      summary,
    ])
  }
  const smsHistory = opportunityIds.length > 0 ? await db.from('sms_jobs')
    .select('crm_communication_id,status,reason,message,template,mobile').eq('purpose', 'purchased_lead_first_outreach')
    .in('entity_ref', opportunityIds) : { data: [], error: null }
  if (smsHistory.error) throw smsHistory.error
  const smsByCommunication = new Map((smsHistory.data ?? []).map(job => [job.crm_communication_id, {
    status: String(job.status), reason: job.reason ? String(job.reason) : null,
    message: String(job.message || job.template || ''), mobile: String(job.mobile || ''),
  }]))
  const communicationsByOpportunity = new Map<string, CrmCommunication[]>()
  for (const row of (emails.data ?? []) as Array<Record<string, unknown>>) {
    const item = mapCommunication(row)
    item.sms = smsByCommunication.get(item.id) ?? null
    communicationsByOpportunity.set(item.opportunityId, [...(communicationsByOpportunity.get(item.opportunityId) ?? []), item])
  }
  const quotesById = new Map((quotes.data ?? []).map((row) => [String(row.id), row]))
  const productsByOpportunity = new Map((products.data ?? []).map((row) => [String(row.opportunity_id), row]))
  const quotesByOpportunity = new Map<string, CrmQuoteHistory[]>()
  for (const link of quoteLinks.data ?? []) {
    const quote = quotesById.get(String(link.quote_id))
    if (!quote) continue
    const opportunityId = String(link.opportunity_id)
    quotesByOpportunity.set(opportunityId, [...(quotesByOpportunity.get(opportunityId) ?? []), {
      id: String(quote.id),
      quoteRef: String(quote.quote_ref ?? ''),
      status: String(quote.status ?? ''),
      sequenceNumber: Number(link.sequence_number),
      createdAt: String(quote.created_at ?? ''),
      hasFinalDocument: quote.document_version != null,
      finalDocumentVersion: typeof quote.final_quote_document_version === 'number' ? quote.final_quote_document_version : null,
      finalQuoteSentAt: typeof quote.final_quote_sent_at === 'string' ? quote.final_quote_sent_at : null,
    }])
  }

  const opportunities: CrmOpportunity[] = opportunityRows.map((row) => {
    const id = String(row.id)
    const contactId = String(row.primary_contact_id ?? '')
    const siteId = typeof row.site_id === 'string' ? row.site_id : null
    const contact = contactsById.get(contactId)
    const site = siteId ? sitesById.get(siteId) : null
    const organisation = organisationsById.get(String(row.organisation_id ?? ''))
    const intake = primaryIntakeByOpportunity.get(id)
    // Before a site is established, the intake retains the entered locality.
    // Once linked, use only the site so cleared fields do not revive old intake data.
    const location = siteId ? site : intake
    const city = cityFromInput(location?.city ?? contact?.city)
    const assignedStaffId = typeof row.assigned_staff_id === 'string' ? row.assigned_staff_id : null
    const product = productsByOpportunity.get(id)
    const latestLink = (quoteLinks.data ?? []).find((link) => String(link.opportunity_id) === id)
    const latestQuote = (quotes.data ?? []).find((quote) => String(quote.id) === String(latestLink?.quote_id))
    const latestInspection = (scheduledInspections.data ?? []).filter((booking) => String(booking.opportunity_id) === id).at(-1)
    const recorded = latestQuote ? { frequency: latestQuote.cleaning_frequency, timePreference: latestQuote.cleaning_time_preference } : latestInspection?.inputs ?? {}
    const cleaning = resolveCrmCleaningPreferences(recorded, { frequency: row.cleaning_frequency, timePreference: row.cleaning_time_preference })
    return {
      id,
      organisationId: typeof row.organisation_id === 'string' ? row.organisation_id : null,
      contactId: contactId || null,
      siteId,
      cycleNumber: Number(row.cycle_number ?? 1),
      cleaningFrequency: cleaning.frequency,
      cleaningTimePreference: cleaning.timePreference,
      email: String(contact?.email ?? ''),
      businessName: String(organisation?.business_name ?? contact?.business_name ?? ''),
      contactName: String(contact?.contact_name ?? ''),
      firstName: String(contact?.first_name ?? '').trim() || String(contact?.contact_name ?? '').trim().split(/\s+/)[0] || '',
      lastName: String(contact?.last_name ?? '').trim() || String(contact?.contact_name ?? '').trim().split(/\s+/).slice(1).join(' '),
      positionTitle: String(contact?.position_title ?? ''),
      phone: String(contact?.phone ?? ''),
      premisesType: String(site?.premises_type ?? ''),
      premisesTypeOther: String(site?.premises_type_other ?? ''),
      siteName: String(site?.site_name ?? ''),
      address: String(location?.address ?? ''),
      suburb: String(location?.suburb ?? ''),
      postcode: String(location?.postcode ?? ''),
      city,
      state: city === 'brisbane' ? 'QLD' : city === 'sydney' ? 'NSW' : city === 'melbourne' ? 'VIC' : '',
      sourceType: String(intake?.source ?? 'manual'),
      sourceProvider: String(intake?.source_provider ?? ''),
      telemarketingCompanies: [...(telemarketingByOpportunity.get(id) ?? [])],
      sourceExplanation: String(intake?.source_explanation ?? ''),
      contactBasis: String(intake?.contact_basis ?? ''),
      stage: String(row.stage ?? 'new'),
      notes: String(row.notes ?? ''),
      nextFollowUpAt: typeof row.next_follow_up_at === 'string' ? row.next_follow_up_at : null,
      assignedStaffId,
      assignedStaffName: assignedStaffId ? agentNames.get(assignedStaffId) ?? null : null,
      createdAt: String(row.created_at ?? ''),
      updatedAt: String(row.updated_at ?? row.created_at ?? ''),
      organisationUpdatedAt: String(organisation?.updated_at ?? ''),
      contactUpdatedAt: String(contact?.updated_at ?? ''),
      siteUpdatedAt: site?.updated_at ? String(site.updated_at) : null,
      suppressed: suppressionsByEmail.has(normalizeCrmEmail(contact?.email)),
      suppression: suppressionsByEmail.get(normalizeCrmEmail(contact?.email)) ?? null,
      hasContactUnresolvedEmail: unresolvedContactIds.has(contactId),
      productId: product?.id ? String(product.id) : null,
      productStatus: product?.status ? String(product.status) : null,
      scheduledInspections: inspectionsByOpportunity.get(id) ?? [],
      quoteSends: (sends.data ?? []).filter(send => (quotesByOpportunity.get(id) ?? []).some(quote => quote.quoteRef === send.quote_ref)).map(send => ({
        id: String(send.id), quoteRef: String(send.quote_ref), version: Number(send.document_version),
        at: String(send.finalized_at || send.provider_accepted_at), subject: String(send.email_subject || `Quote sent: ${send.quote_ref}`),
        senderName: String(send.actor?.name || 'Secure Cleaning'), recipient: String(send.recipient),
        hasEmail: Boolean(send.email_subject), hasDocument: Boolean(send.snapshot_version),
      })),
      quotes: [...(quotesByOpportunity.get(id) ?? [])].sort((left, right) => (
        right.sequenceNumber - left.sequenceNumber
        || right.createdAt.localeCompare(left.createdAt)
      )),
      communications: communicationsByOpportunity.get(id) ?? [],
      internalNotes: String(row.notes ?? '').trim() ? [{
        id: `legacy-${id}`,
        body: String(row.notes).trim(),
        authorName: 'Imported CRM note',
        createdAt: String(row.created_at ?? ''),
      }] : [],
    }
  })

  const templates = templateRows
    .map((row) => {
      const template = mapTemplate(row)
      const attachments = currentTemplateDocumentLinks
        .filter((link) => String(link.template_id) === template.id && Number(link.template_version) === template.currentVersion)
        .map((link) => templateDocumentsById.get(String(link.document_id)))
        .filter((document): document is CrmTemplateDocument => Boolean(document))
      return { ...template, attachments }
    })
    .filter((template) => (
      template.createdByStaffId === actor.id
      || template.visibility === 'shared'
    ))

  const availabilityConfig = await getAvailabilityConfig()
  const defaultCity = getCrmAgentRegion(actor.availabilityAssigneeId, availabilityConfig.assignees)
  return { opportunities, templates, templateDocuments, agents, senders, actor, defaultCity, premisesOptions: await getPremisesCatalog(), commissionSources: await getCrmCommissionSources(actor) }
}

export async function updateCrmProfile(actor: ClientCrmActor, input: Record<string, unknown>) {
  const opportunityId = clean(input.opportunityId, 100)
  const businessName = clean(input.businessName, 200)
  const firstName = clean(input.firstName, 100)
  const lastName = clean(input.lastName, 100)
  const positionTitle = clean(input.positionTitle, 160)
  const email = normalizeCrmEmail(input.email)
  const phone = clean(input.phone, 40)
  const siteName = clean(input.siteName, 200)
  const address = clean(input.address, 300)
  const suburb = clean(input.suburb, 120)
  const postcode = normalizeCrmPostcode(input.postcode)
  if (!opportunityId || (email && !isValidCrmEmail(email))) {
    throw new ClientCrmError('Enter a valid email address or leave it blank.')
  }

  const db = getAdminSupabase()
  const { data: current, error: currentError } = await db.from('crm_opportunities')
    .select('id, assigned_staff_id, primary_contact_id, site_id')
    .eq('id', opportunityId)
    .maybeSingle()
  if (currentError) throw currentError
  if (!current || !canActorAccessAssignedOpportunity(actor.role, actor.id, current.assigned_staff_id)) {
    throw new ClientCrmError('Opportunity not found.', 404)
  }
  if (email) {
    const { data: emailMatches, error: emailMatchError } = await db.rpc('find_client_crm_contacts_by_email', { p_email: email })
    if (emailMatchError) throw emailMatchError
    if (((emailMatches ?? []) as Array<Record<string, unknown>>).some((row) => String(row.id) !== String(current.primary_contact_id))) {
      throw new ClientCrmError('That email belongs to another CRM contact. Reconcile the records before saving.', 409)
    }
  }

  let currentPremisesType: string | null = null
  if (current.site_id) {
    const site = await db.from('sites').select('premises_type').eq('id', current.site_id).single()
    if (site.error) throw site.error
    currentPremisesType = String(site.data?.premises_type ?? '')
  }
  const selection = await validatePremisesSelection(input, currentPremisesType)
  const { data, error } = await db.rpc('save_crm_record_with_premises', { p_operation: 'update', p_premises_type: selection.type, p_premises_other: selection.other, p_values: {
    p_opportunity_id: opportunityId,
    p_expected_opportunity_updated_at: clean(input.expectedOpportunityUpdatedAt, 100),
    p_expected_organisation_updated_at: clean(input.expectedOrganisationUpdatedAt, 100),
    p_expected_contact_updated_at: clean(input.expectedContactUpdatedAt, 100),
    p_expected_site_updated_at: clean(input.expectedSiteUpdatedAt, 100) || null,
    p_business_name: businessName,
    p_first_name: firstName,
    p_last_name: lastName,
    p_position_title: positionTitle,
    p_email: email,
    p_phone: phone,
    p_site_name: siteName,
    p_address: address,
    p_suburb: suburb,
    p_postcode: postcode,
    p_actor_id: actor.id,
    p_actor_role: actor.role,
  } })
  if (error?.code === '40001') throw new ClientCrmError('These client details changed while you were editing. Reload and apply your update again.', 409)
  if (error?.code === '23505') throw new ClientCrmError('That email or site already belongs to another CRM record. Reconcile the records before saving.', 409)
  if (error?.code === '42501') throw new ClientCrmError('You do not have access to update this client record.', 403)
  if (error?.code === '23514') throw new ClientCrmError(error.message)
  if (error) throw error
  return { id: String(data) }
}

export async function getCrmOpportunityNotes(actor: ClientCrmActor, opportunityIdInput: unknown, beforeInput?: unknown) {
  const opportunityId = clean(opportunityIdInput, 100)
  const before = clean(beforeInput, 100)
  if (!opportunityId) throw new ClientCrmError('Opportunity ID is required.')
  const [beforeCreatedAt = '', beforeId = ''] = before.split('|')
  if (before && (Number.isNaN(new Date(beforeCreatedAt).getTime()) || !/^[0-9a-f-]{36}$/i.test(beforeId))) {
    throw new ClientCrmError('Invalid notes cursor.')
  }

  const db = getAdminSupabase()
  const { data: opportunity, error: opportunityError } = await db.from('crm_opportunities')
    .select('id, assigned_staff_id, notes, created_at')
    .eq('id', opportunityId)
    .maybeSingle()
  if (opportunityError) throw opportunityError
  if (!opportunity || !canActorAccessAssignedOpportunity(actor.role, actor.id, opportunity.assigned_staff_id)) {
    throw new ClientCrmError('Opportunity not found.', 404)
  }

  let query = db.from('crm_opportunity_notes')
    .select('id, body, author_name_snapshot, source, created_at')
    .eq('opportunity_id', opportunityId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(51)
  if (before) query = query.or(`created_at.lt.${beforeCreatedAt},and(created_at.eq.${beforeCreatedAt},id.lt.${beforeId})`)
  const { data, error } = await query
  if (error) throw error
  const rows = (data ?? []) as Array<Record<string, unknown>>
  const hasMore = rows.length > 50
  const pageRows = rows.slice(0, 50)
  const notes: CrmInternalNote[] = pageRows.map((row) => ({
    id: String(row.id),
    body: String(row.body ?? ''),
    authorName: String(row.author_name_snapshot ?? 'Secure Cleaning team'),
    createdAt: String(row.created_at ?? ''),
  }))
  let hasStoredLegacyNote = false
  if (!before && String(opportunity.notes ?? '').trim()) {
    const { data: legacyNote, error: legacyError } = await db.from('crm_opportunity_notes')
      .select('id')
      .eq('opportunity_id', opportunityId)
      .eq('source', 'legacy_summary')
      .limit(1)
      .maybeSingle()
    if (legacyError) throw legacyError
    hasStoredLegacyNote = Boolean(legacyNote)
  }
  if (!before && String(opportunity.notes ?? '').trim() && !hasStoredLegacyNote) {
    notes.push({
      id: `legacy-${opportunityId}`,
      body: String(opportunity.notes).trim(),
      authorName: 'Imported CRM note',
      createdAt: String(opportunity.created_at ?? ''),
    })
  }
  return {
    notes,
    nextCursor: hasMore
      ? `${String(pageRows[pageRows.length - 1]?.created_at ?? '')}|${String(pageRows[pageRows.length - 1]?.id ?? '')}`
      : null,
  }
}

export async function addCrmOpportunityNote(actor: ClientCrmActor, input: Record<string, unknown>) {
  const opportunityId = clean(input.opportunityId, 100)
  const body = clean(input.body, 4000)
  const idempotencyKey = clean(input.idempotencyKey, 100)
  if (!opportunityId || !body || !/^[0-9a-f-]{36}$/i.test(idempotencyKey)) {
    throw new ClientCrmError('Enter a note before adding it.')
  }
  const db = getAdminSupabase()
  const { data, error } = await db.rpc('add_client_crm_note', {
    p_opportunity_id: opportunityId,
    p_body: body,
    p_idempotency_key: idempotencyKey,
    p_actor_id: actor.id,
    p_actor_role: actor.role,
  })
  if (error?.code === 'P0002') throw new ClientCrmError('Opportunity not found.', 404)
  if (error?.code === '42501') throw new ClientCrmError('You do not have access to add a note to this opportunity.', 403)
  if (error?.code === '23514') throw new ClientCrmError(error.message)
  if (error) throw error
  return { id: String(data) }
}

export async function prepareManualCrmOpportunity(actor: ClientCrmActor, input: Record<string, unknown>) {
  const businessName = clean(input.businessName, 200)
  const firstName = clean(input.firstName, 100)
  const lastName = clean(input.lastName, 100)
  const contactName = firstName
    ? [firstName, lastName].filter(Boolean).join(' ')
    : clean(input.contactName, 200)
  const email = normalizeCrmEmail(input.email)
  const phone = clean(input.phone, 40)
  const address = clean(input.address, 300)
  const suburb = clean(input.suburb, 120)
  const postcode = normalizeCrmPostcode(input.postcode)
  const availabilityConfig = await getAvailabilityConfig()
  const city = input.city == null || input.city === ''
    ? getCrmAgentRegion(actor.availabilityAssigneeId, availabilityConfig.assignees)
    : cityFromInput(input.city)
  const sourceType = normalizeCrmSourceType(input.sourceType) ?? 'manual'
  if (typeof input.sourceType === 'string' && input.sourceType.startsWith('referral:') && sourceType === 'manual') throw new ClientCrmError('Select a valid enquiry source.')
  const commissionSource = await resolveCrmCommissionSource(actor, sourceType)
  const contactBasis = normalizeCrmContactBasis(input.contactBasis)
  const sourceProvider = commissionSource?.name ?? clean(input.sourceProvider, 200)
  const sourceReference = clean(input.sourceReference, 200)
  const customExplanation = clean(input.sourceExplanation, 500)
  const notes = clean(input.notes, 5000)
  const frequency = crmCleaningFrequency(input.cleaningFrequency)
  const timePreference = crmCleaningTime(input.cleaningTimePreference) ?? 'after_hours'
  if (input.cleaningFrequency && !frequency) throw new ClientCrmError('Select a valid cleaning frequency.')
  if (input.cleaningTimePreference && !crmCleaningTime(input.cleaningTimePreference)) throw new ClientCrmError('Select a valid cleaning time preference.')
  const requestedAssigneeId = commissionSource?.agent_id ?? clean(input.assignedStaffId, 100)

  if (!firstName || !contactName || !isValidCrmEmail(email) || !city || !postcode || !contactBasis) {
    throw new ClientCrmError('Provide the first name, valid email, service region, postcode, and contact basis.')
  }
  if (requiresNamedSourceProvider(sourceType, contactBasis) && !sourceProvider) {
    throw new ClientCrmError('Name the lead provider or public source before creating this opportunity.')
  }

  if (!crmPostcodeMatchesRegion(postcode, city)) {
    throw new ClientCrmError('The postcode does not match the selected service region.')
  }
  const automaticAssignment = await getCrmAutomaticAssignment({ address, suburb, postcode, city })
  const { candidates } = automaticAssignment
  let assignedStaffId: string | null = null
  let assignmentMethod = 'unassigned'
  if (actor.role === 'agent') {
    if (!canAgentSelfAssignCrmRegion({
      availabilityAssigneeId: actor.availabilityAssigneeId,
      city,
      assignees: availabilityConfig.assignees,
    })) {
      throw new ClientCrmError('This location is outside your assigned state or service region. Ask an owner or manager to assign the opportunity.', 403)
    }
    assignedStaffId = actor.id
    assignmentMethod = 'agent_self'
  } else if (requestedAssigneeId) {
    const allowed = (await getAllowedCrmAgents(actor)).some((agent) => agent.id === requestedAssigneeId)
    if (!allowed) throw new ClientCrmError('Select an active regional agent.')
    assignedStaffId = requestedAssigneeId
    assignmentMethod = 'manual_override'
  } else if (candidates[0]) {
    assignedStaffId = candidates[0].id
    assignmentMethod = automaticAssignment.method
  }

  const selection = await validatePremisesSelection(input)
  const sourceExplanation = buildContactSourceExplanation({ sourceType, sourceProvider, customExplanation })
  return { selection, candidates, values: {
    p_cleaning_frequency: frequency,
    p_cleaning_time_preference: timePreference,
    p_business_name: businessName,
    p_contact_name: contactName,
    p_email: email,
    p_phone: phone,
    p_address: address,
    p_suburb: suburb,
    p_postcode: postcode,
    p_city: city,
    p_source: sourceType,
    p_source_provider: sourceProvider,
    p_source_reference: sourceReference,
    p_source_explanation: sourceExplanation,
    p_contact_basis: contactBasis,
    p_assigned_staff_id: assignedStaffId,
    p_assignment_method: assignmentMethod,
    p_notes: notes,
    p_actor_id: actor.id,
    p_actor_role: actor.role,
  } }
}

export async function createManualCrmOpportunity(actor: ClientCrmActor, input: Record<string, unknown>, importKey?: string) {
  const prepared = await prepareManualCrmOpportunity(actor, input)
  const { data: opportunityId, error: opportunityError } = await getAdminSupabase().rpc(
    'save_crm_record_with_premises', { p_operation: 'create', p_values: prepared.values, p_premises_type: prepared.selection.type, p_premises_other: prepared.selection.other, p_import_key: importKey ?? null })
  if (opportunityError) {
    if (prepared.values.p_source.startsWith('referral:') && opportunityError.code === '23514') throw new ClientCrmError('The enquiry source or linked agent is unavailable. Refresh and review Team Access.', 409)
    if (opportunityError.code === '23505') throw new ClientCrmError('An active opportunity already exists for this customer and site. Add future quotes to that opportunity, or close it before starting a new sales cycle.', 409)
    if (opportunityError.code === '42501') throw new ClientCrmError('This contact belongs to another agent. Ask an owner or manager to reconcile it.', 409)
    if (opportunityError.code === '23514') throw new ClientCrmError('The saved contact details differ from this entry. Reconcile the contact before starting another opportunity.', 409)
    throw opportunityError
  }
  return { id: String(opportunityId), candidates: prepared.candidates }
}

export async function updateCrmOpportunity(actor: ClientCrmActor, input: Record<string, unknown>) {
  const id = clean(input.id, 100)
  if (!id) throw new ClientCrmError('Opportunity ID is required.')
  const db = getAdminSupabase()
  const { data: current, error } = await db.from('crm_opportunities')
    .select('id, assigned_staff_id, assignment_method, stage, closed_at, notes, next_follow_up_at, updated_at')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!current || !canActorAccessAssignedOpportunity(actor.role, actor.id, current.assigned_staff_id)) {
    throw new ClientCrmError('Opportunity not found.', 404)
  }

  if (input.expectedNextFollowUpAt !== undefined && input.expectedNextFollowUpAt !== current.next_follow_up_at) {
    throw new ClientCrmError('This reminder has changed. Refresh before updating it.', 409)
  }

  const { data: intakeLink, error: intakeLinkError } = await db.from('crm_opportunity_intakes')
    .select('lead_id')
    .eq('opportunity_id', id)
    .order('linked_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (intakeLinkError) throw intakeLinkError
  const intake = intakeLink?.lead_id
    ? await db.from('leads').select('id, source, contact_basis, source_provider, source_explanation').eq('id', intakeLink.lead_id).maybeSingle()
    : { data: null, error: null }
  if (intake.error) throw intake.error

  const update: Record<string, unknown> = {}
  const intakeUpdate: Record<string, unknown> = {}
  const stage = input.stage === undefined ? undefined : normalizeCrmStage(input.stage)
  if (input.stage !== undefined && !stage) throw new ClientCrmError('Select a valid opportunity stage.')
  if (stage === 'won' && current.stage !== 'won') {
    throw new ClientCrmError('Use Close as won so the winning final quote and contract product are created together.', 409)
  }
  if (stage && current.closed_at && stage !== current.stage) {
    throw new ClientCrmError('Closed opportunities are retained as history. Start a new opportunity for a repeat sales cycle.', 409)
  }
  if (stage) {
    update.stage = stage
    if (['won', 'lost', 'cancelled'].includes(stage) && !current.closed_at) update.closed_at = new Date().toISOString()
  }
  if (input.notes !== undefined) update.notes = clean(input.notes, 5000) || null
  if (input.nextFollowUpAt !== undefined) {
    const date = clean(input.nextFollowUpAt, 100)
    if (date && (!/(Z|[+-]\d{2}:\d{2})$/.test(date) || Number.isNaN(new Date(date).getTime()))) throw new ClientCrmError('Enter a valid follow-up date.')
    update.next_follow_up_at = date ? new Date(date).toISOString() : null
  }
  if (input.assignedStaffId !== undefined) {
    const assignedStaffId = clean(input.assignedStaffId, 100) || null
    if (actor.role === 'agent') {
      if (assignedStaffId !== current.assigned_staff_id) {
        throw new ClientCrmError('Only an owner or manager can reassign an opportunity.', 403)
      }
    } else if (assignedStaffId) {
      const allowed = (await getAllowedCrmAgents(actor)).some((agent) => agent.id === assignedStaffId)
      if (!allowed) throw new ClientCrmError('Select an active regional agent.')
    }
    if (actor.role !== 'agent') {
      update.assigned_staff_id = assignedStaffId
      update.assignment_method = 'manual_override'
    }
  }
  if (input.contactBasis !== undefined || input.sourceProvider !== undefined || input.sourceExplanation !== undefined) {
    const contactBasis = input.contactBasis === undefined
      ? normalizeCrmContactBasis(intake.data?.contact_basis)
      : normalizeCrmContactBasis(input.contactBasis)
    const sourceType = normalizeCrmSourceType(intake.data?.source) ?? 'manual'
    const sourceProvider = sourceType.startsWith('referral:') || input.sourceProvider === undefined
      ? clean(intake.data?.source_provider, 200)
      : clean(input.sourceProvider, 200)
    const customExplanation = input.sourceExplanation === undefined
      ? clean(intake.data?.source_explanation, 500)
      : clean(input.sourceExplanation, 500)
    if (!contactBasis) throw new ClientCrmError('Select a valid contact basis.')
    if (requiresNamedSourceProvider(sourceType, contactBasis) && !sourceProvider) {
      throw new ClientCrmError('Name the lead provider or public source before enabling outreach.')
    }
    intakeUpdate.contact_basis = contactBasis
    intakeUpdate.source_provider = sourceProvider || null
    intakeUpdate.source_explanation = buildContactSourceExplanation({ sourceType, sourceProvider, customExplanation })
  }

  const resolved = (field: string, fallback: unknown) => Object.prototype.hasOwnProperty.call(update, field) ? update[field] : fallback
  const resolvedIntake = (field: string, fallback: unknown) => Object.prototype.hasOwnProperty.call(intakeUpdate, field) ? intakeUpdate[field] : fallback
  const { data, error: updateError } = await db.rpc('update_client_crm_opportunity', {
    p_opportunity_id: id,
    p_expected_updated_at: current.updated_at,
    p_stage: resolved('stage', current.stage),
    p_notes: resolved('notes', current.notes),
    p_next_follow_up_at: resolved('next_follow_up_at', current.next_follow_up_at),
    p_assigned_staff_id: resolved('assigned_staff_id', current.assigned_staff_id),
    p_assignment_method: resolved('assignment_method', current.assignment_method),
    p_contact_basis: resolvedIntake('contact_basis', intake.data?.contact_basis ?? null),
    p_source_provider: resolvedIntake('source_provider', intake.data?.source_provider ?? null),
    p_source_explanation: resolvedIntake('source_explanation', intake.data?.source_explanation ?? null),
    p_actor_id: actor.id,
    p_actor_role: actor.role,
  })
  if (updateError?.code === '40001') throw new ClientCrmError('This opportunity changed while you were editing it. Reload the CRM record and apply your update again.', 409)
  if (updateError) throw updateError
  return { id: String(data) }
}

export async function saveCrmTemplate(actor: ClientCrmActor, input: Record<string, unknown>) {
  const id = clean(input.id, 100)
  const attachmentIds = normalizeCrmTemplateDocumentIds(input.attachmentIds)
  const followUpDays = input.followUpDays == null ? null : Number(input.followUpDays)
  if (followUpDays !== null && (!Number.isInteger(followUpDays) || followUpDays < 1 || followUpDays > 60)) throw new ClientCrmError('Choose 1 to 60 business days for the follow-up.')
  const followUpNote = clean(input.followUpNote, 1000)
  const name = clean(input.name, 160)
  const description = clean(input.description, 500)
  const category = clean(input.category, 80) || 'outreach'
  const visibility = input.visibility === 'personal' ? 'personal' : 'shared'
  const status = input.status === 'draft' || input.status === 'archived' ? input.status : 'published'
  const subject = clean(input.subject, 240)
  let richBody
  try {
    richBody = parseRichEmailContent(input)
  } catch (error) {
    throw new ClientCrmError(error instanceof Error ? error.message : 'Template message is required.')
  }
  const body = richBody.text
  if (!name || !subject || !body) throw new ClientCrmError('Template name, subject, and message are required.')
  const unsupportedFields = findUnsupportedEmailMergeFields(
    CLIENT_EMAIL_MERGE_FIELD_KEYS,
    subject,
    richBody.text,
    richBody.html,
  )
  if (unsupportedFields.length > 0) {
    throw new ClientCrmError(`Remove or correct unsupported database fields: ${unsupportedFields.join(', ')}.`)
  }
  const db = getAdminSupabase()
  const { data, error } = await db.rpc('save_client_crm_template_with_documents', {
    p_template_id: id || null,
    p_name: name,
    p_description: description,
    p_category: category,
    p_visibility: visibility,
    p_status: status,
    p_subject: subject,
    p_body: body,
    p_actor_id: actor.id,
    p_actor_role: actor.role,
    p_document_ids: attachmentIds,
  })
  if (error) {
    if (error.code === '42501') {
      throw new ClientCrmError('Regional agents can only edit their own personal draft templates.', 403)
    }
    throw error
  }
  const saved = Array.isArray(data) ? data[0] : data
  if (!saved?.template_id) throw new Error('Template save did not return an ID.')
  const templateId = String(saved.template_id)
  const templateVersion = Number(saved.template_version)
  const [{ error: templateSnapshotError }, { error: versionSnapshotError }] = await Promise.all([
    db.from('crm_email_templates').update({ body_html: richBody.html, body_document: richBody.document, follow_up_days: followUpDays, follow_up_note: followUpNote }).eq('id', templateId),
    db.from('crm_email_template_versions').update({ body_html: richBody.html, body_document: richBody.document, follow_up_days: followUpDays, follow_up_note: followUpNote }).eq('template_id', templateId).eq('version', templateVersion),
  ])
  if (templateSnapshotError) throw templateSnapshotError
  if (versionSnapshotError) throw versionSnapshotError
  return { id: templateId, version: templateVersion }
}

export async function syncOnlineQuoteCrmOpportunity(input: {
  quoteId: string
  clientId: string | null
  businessName: string
  contactName: string
  email: string
  phone?: string
  address?: string
  suburb?: string
  postcode: string
  city: 'melbourne' | 'sydney' | 'brisbane'
}) {
  if (!input.clientId) throw new ClientCrmError('A saved contact is required before linking the quote to the CRM.', 409)
  const db = getAdminSupabase()
  const { candidates, method } = await getCrmAutomaticAssignment(input)
  const assignedStaffId = candidates[0]?.id ?? null
  const { data, error } = await db.rpc('sync_client_crm_opportunity', {
    p_quote_id: input.quoteId,
    p_booking_id: null,
    p_contact_id: input.clientId,
    p_site_id: null,
    p_address: input.address ?? '',
    p_suburb: input.suburb ?? '',
    p_postcode: input.postcode,
    p_city: input.city,
    p_source: 'online_quote',
    p_source_explanation: buildContactSourceExplanation({ sourceType: 'online_quote' }),
    p_assigned_staff_id: assignedStaffId,
    p_assignment_method: method,
  })
  if (error?.code === '23514') throw new ClientCrmError(error.message)
  if (error) throw error
  return { id: String(data) }
}

export async function syncBookingCrmOpportunity(input: {
  bookingId: string
  quoteId: string | null
  clientId: string
  siteId: string | null
  businessName: string
  contactName: string
  email: string
  phone?: string
  address?: string
  suburb?: string
  postcode: string
  city: 'melbourne' | 'sydney' | 'brisbane'
  availabilityAssigneeId?: string | null
}) {
  const db = getAdminSupabase()
  const linkedAgent = input.availabilityAssigneeId
    ? (await listStaffAccounts()).find((account) => isInspectionStaffAccount(account) && account.availabilityAssigneeId === input.availabilityAssigneeId)
    : undefined
  const automaticAssignment = linkedAgent ? undefined : await getCrmAutomaticAssignment(input)
  const assignedStaffId = linkedAgent?.id ?? automaticAssignment?.candidates[0]?.id ?? null
  const assignmentMethod = automaticAssignment?.method === 'regional_default'
    ? automaticAssignment.method
    : assignedStaffId ? 'booking_assignee' : 'unassigned'
  const sourceType = input.quoteId ? 'online_quote' : 'direct_booking'
  const { data, error } = await db.rpc('sync_client_crm_opportunity', {
    p_quote_id: input.quoteId,
    p_booking_id: input.bookingId,
    p_contact_id: input.clientId,
    p_site_id: input.siteId,
    p_address: input.address ?? '',
    p_suburb: input.suburb ?? '',
    p_postcode: input.postcode,
    p_city: input.city,
    p_source: sourceType,
    p_source_explanation: buildContactSourceExplanation({ sourceType }),
    p_assigned_staff_id: assignedStaffId,
    p_assignment_method: assignmentMethod,
  })
  if (error?.code === '23514') throw new ClientCrmError(error.message)
  if (error) throw error
  return { id: String(data) }
}
