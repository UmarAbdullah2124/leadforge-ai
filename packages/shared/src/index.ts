import { z } from 'zod';

export const stages = ['Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost'] as const;
export const probabilities = { Qualified: .3, Proposal: .55, Negotiation: .8, Won: 1, Lost: 0 };
export const openStages=['Qualified','Proposal','Negotiation'] as const;
const probability=z.number().min(0).max(1).multipleOf(.0001);
export const stageDefaults=z.strictObject({Qualified:probability,Proposal:probability,Negotiation:probability});
export type StageDefaults=z.infer<typeof stageDefaults>;
export const statuses = ['New', 'Contacted', 'Qualified', 'Disqualified', 'Archived'] as const;
export const permissions = ['Unknown', 'Permitted', 'Opted out'] as const;
export const roles = ['owner', 'manager', 'representative'] as const;
export const priorities = ['High', 'Medium', 'Low'] as const;
export const purposes = ['Follow-up', 'Introduction', 'Proposal'] as const;
export const tones = ['Professional', 'Friendly', 'Concise'] as const;
export const channels = ['Email', 'Manual'] as const;
export const portfolioKnowledgeQuestions = [
  'How much does a website redesign cost?',
  'What happens during website discovery?',
  'Estimate the expense of rebuilding an online storefront.',
] as const;
export const portfolioAssistantQuestions = [
  ...portfolioKnowledgeQuestions,
  'Which leads have high priority?',
  'Which follow-up tasks are overdue?',
  'Show the pipeline totals by stage.',
  'Generate a proposal draft for Horizon Commerce.',
] as const;
export const messageDirections = ['Incoming', 'Outgoing'] as const;
export const email = z.email().max(254).transform(value => value.toLowerCase());
export const id = z.uuid();
export const day = z.iso.date();
export const line = z.string().trim().min(1).max(250);
export const longText = z.string().trim().max(30_000);
export const currency = z.string().regex(/^[A-Z]{3}$/);
export const amount = z.number().min(0).max(999999999999).multipleOf(.01);

export const factors = [
  { name: 'Budget fit', weight: 25 }, { name: 'Service fit', weight: 25 },
  { name: 'Buying intent', weight: 20 }, { name: 'Engagement', weight: 15 },
  { name: 'Urgency', weight: 15 },
] as const;
export const evidenceSchema = z.object({ source: line, excerpt: line });
export const proposedSchema = z.object({
  service: line.nullable(), industry: line.nullable(), budget: amount.nullable(),
  budgetMax: amount.nullable(), currency: currency.nullable(), timeline: line.nullable(),
  intent: line.nullable(), fit: line.nullable(), missing: line.nullable(), nextAction: line.nullable(),
});
export const qualificationSchema = z.object({
  proposed: proposedSchema,
  values: z.array(z.number().int().min(0).max(100).nullable()).length(5),
  evidence: z.array(evidenceSchema.nullable()).length(5),
  provider: line, policy: z.literal('1.0'),
});
export type QualificationResult = z.infer<typeof qualificationSchema>;
export type Proposed = z.infer<typeof proposedSchema>;
export const replyFields = ['requirements', 'budget', 'timeline', 'objections'] as const;
export type ReplyField = typeof replyFields[number];
export type ConfirmedLead = Partial<Proposed> & {requirements?: string | null; objections?: string | null};
export interface ReplyAnalysis {
  requirements: string | null;
  budget: {amount: number; currency: string | null; quote: string} | null;
  timeline: string | null;
  objections: string | null;
  provider: string;
}

export function calculateScore(values: (number | null)[], evidence: (unknown | null)[]) {
  const breakdown = factors.map((factor, index) => {
    const evidenced = values[index] != null && evidence[index] != null;
    const value = evidenced ? values[index]! : 50;
    return { ...factor, evidenced, value, points: value * factor.weight / 100 };
  });
  const total = breakdown.reduce((sum, factor) => sum + factor.points, 0);
  return { total, display: Math.round(total), coverage: breakdown.filter(factor => factor.evidenced).length, breakdown };
}

export function priority(score: number) {
  return score >= 75 ? 'High' : score >= 50 ? 'Medium' : 'Low';
}
export type Stage = typeof stages[number];
export const documentLimit = 8 * 1024 * 1024;
export const documentVisibility = ['workspace','staff'] as const;
export type DocumentVisibility = typeof documentVisibility[number];
export interface KnowledgeDocument {
  id: string; name: string; state: 'Uploading'|'Queued'|'Processing'|'Indexed'|'Failed'|'Deleting'|'Delete failed';
  visibility: DocumentVisibility; error: string | null; stored: boolean; created_at: string; page_count: number | null;
}
export interface KnowledgeReference {
  documentId: string; name: string; part: number; page: number | null; revision: string | null;
}
export interface KnowledgePassage extends KnowledgeReference { text: string }
export interface KnowledgeAnswer {
  answer: string; citations: KnowledgePassage[]; provider: string; sufficient: boolean;
}
export interface AssistantRecord {
  kind: 'lead'|'deal'|'task'|'pipeline';
  id: string;
  label: string;
}
export interface AssistantPipeline {
  currency: string;
  openCount: number;
  openAmount: string;
  wonAmount: string;
  stages: { stage: Stage; count: number; amount: string }[];
}
export interface AssistantAction {
  id: string;
  kind: 'create_task'|'update_lead'|'move_deal'|'generate_draft';
  title: string;
  target: AssistantRecord | null;
  fields: { label: string; value: string; previous?: string }[];
  state: 'pending'|'confirmed'|'rejected';
  result: AssistantRecord | { kind:'draft_job';id:string;leadId:string } | null;
}
export interface AssistantTurn extends KnowledgeAnswer {
  id: string;
  question: string;
  records: AssistantRecord[];
  pipeline: AssistantPipeline[];
  action: AssistantAction | null;
}
export type Role = typeof roles[number];
export type Permission = typeof permissions[number];
export type Status = typeof statuses[number];
export interface Workspace { id: string; name: string; timezone: string; role: Role; date: string; expiresAt?: string|null }
export interface Member { id: string; name: string; email: string; role: Role }
export interface Activity { id: string; lead_id: string; title: string; body: string; source: string; source_ref: string | null; date: string; actor?: string; company?: string; direction?: typeof messageDirections[number] | null; occurred_at?: string }
export interface Qualification {
  id: string; lead_id: string; result: QualificationResult; total: number; override_score: number | null;
  override_reason: string | null; reviewer: string | null; reviewed_at: string | null;
  decisions: Record<string, 'accept' | 'reject'> | null;
}
export interface Lead {
  id: string; contact_id: string; company_id: string; name: string; company: string; email: string; title: string | null;
  owner_id: string; owner: string; source: string; status: Status; permission: Permission;
  created_on: string; brief: string; brief_ref: string; confirmed: ConfirmedLead;
  score: number | null; deal_id: string | null;
}
export interface LeadDetail extends Lead { qualification: Qualification | null; qualifications: Qualification[]; activities: Activity[]; drafts: Draft[]; tasks: Task[] }
export interface Deal {
  id: string; lead_id: string; owner_id: string; owner: string; title: string; company: string;
  amount: number; currency: string; stage: Stage; probability: number; created_on: string;
  probability_overridden?:boolean;
  stage_entered: string; expected_close: string | null; closed_on: string | null; reason: string | null; version: number;
}
export interface DealHistory { id: string; from_stage: Stage | null; stage: Stage; actor: string; moved_on: string; moved_at: string; reason: string | null }
export interface Task {
  id: string; lead_id: string | null; deal_id: string | null; owner_id: string; owner: string;
  title: string; priority: typeof priorities[number]; due: string; completed_on: string | null; company: string | null;
}
export interface Draft {
  id: string; draft_id: string; lead_id: string; version: number; recipient: string; subject: string; body: string;
  tone: string; purpose: string; channel: string; provider: string; sources: string[]; created_at: string;
  approved_at: string | null; approved_by: string | null; delivered_at: string | null; latest: boolean;
  suppressed_at?: string | null;
  knowledge_sources?: KnowledgeReference[];
  knowledge_sufficient?: boolean | null;
}
export interface ImportRow { row: number; name: string; company: string; email: string; brief: string; status: 'Ready' | 'Duplicate' | 'Invalid'; reason?: string }
export interface ImportPreview { rows: ImportRow[]; ready: number; duplicate: number; invalid: number }
export interface Report {
  date: string; from: string; to: string; currency: string; openValue: number; openCount: number;
  wonRevenue: number; wonCount: number; lostCount: number; winRate: number; converted: number;
  cohort: number; conversion: number; overdue: number; today: number; forecast: number;
  stages: { stage: Stage; count: number; value: number; averageAge: number }[];
  trend: { date: string; openValue: number; wonRevenue: number }[];
  priority: Lead[]; followups: Task[];
}
export interface Job { id: string; state: 'queued' | 'running' | 'complete' | 'failed'; error: string | null; result: { id: string } | null; kind: string;
  attempts?:number;retry_at?:string|null }
export interface ReplyReview {
  job: (Omit<Job, 'result'> & {result: {id: string; analysis: ReplyAnalysis} | null}) | null;
  confirmed: ConfirmedLead;
  version: string;
  archived: boolean;
  review: {fields: ReplyField[]; reviewer: string} | null;
  permission: Permission;
  optOutQuote: string | null;
}

export const automationTriggers=['Lead qualification completed','Lead priority changed','Deal stage changed','Task due',
  'Conversation analysis completed','Outreach opt-out'] as const;
const leadPriorities=['Unscored',...priorities] as const;
export const automationCondition=z.discriminatedUnion('field',[
  z.strictObject({field:z.literal('score'),op:z.literal('gte'),value:z.number().int().min(0).max(100)}),
  z.strictObject({field:z.literal('coverage'),op:z.literal('gte'),value:z.number().int().min(0).max(5)}),
  z.strictObject({field:z.literal('priority'),op:z.literal('eq'),value:z.enum(leadPriorities)}),
  z.strictObject({field:z.literal('previousPriority'),op:z.literal('eq'),value:z.enum(leadPriorities)}),
  z.strictObject({field:z.literal('stage'),op:z.literal('eq'),value:z.enum(stages)}),
  z.strictObject({field:z.literal('previousStage'),op:z.literal('eq'),value:z.enum(stages)}),
  z.strictObject({field:z.literal('taskPriority'),op:z.literal('eq'),value:z.enum(priorities)}),
  z.strictObject({field:z.literal('proposalRequested'),op:z.literal('eq'),value:z.boolean()}),
]);
export type AutomationCondition=z.infer<typeof automationCondition>;
export const automationConditionFields:Record<typeof automationTriggers[number],readonly AutomationCondition['field'][]>={
  'Lead qualification completed':['score','coverage','priority'],
  'Lead priority changed':['score','coverage','priority','previousPriority'],
  'Deal stage changed':['stage','previousStage'],
  'Task due':['taskPriority'],
  'Conversation analysis completed':['proposalRequested'],
  'Outreach opt-out':[],
};
export const automationAction=z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('create_follow_up'),title:line,priority:z.enum(priorities),dueDays:z.number().int().min(0).max(30)}),
  z.strictObject({type:z.literal('notify'),title:line}),
  z.strictObject({type:z.literal('generate_draft'),purpose:z.enum(['Follow-up','Introduction','Proposal']),tone:z.enum(tones)}),
  z.strictObject({type:z.literal('recommend_update'),field:z.enum(['timeline','requirements','objections']),value:z.string().trim().min(1).max(500)}),
  z.strictObject({type:z.literal('suppress_outreach')}),
]);
export type AutomationAction=z.infer<typeof automationAction>;
export const automationRule=z.strictObject({name:line,trigger:z.enum(automationTriggers),
  conditions:z.array(automationCondition).max(6),actions:z.array(automationAction).min(1).max(4),enabled:z.boolean(),
}).refine(rule=>rule.conditions.every(condition=>automationConditionFields[rule.trigger].includes(condition.field)),'A condition does not apply to this trigger.')
  .refine(rule=>rule.actions.every(action=>action.type!=='suppress_outreach'||rule.trigger==='Outreach opt-out'),'Outreach suppression requires an opt-out trigger.')
  .refine(rule=>rule.actions.every(action=>action.type!=='generate_draft'||rule.trigger!=='Outreach opt-out'),'Opt-out rules cannot generate outreach drafts.');
export type AutomationRule=z.infer<typeof automationRule>;
export const automationPayload=z.object({leadId:id.optional(),dealId:id.optional(),taskId:id.optional(),contactId:id.optional(),activityId:id.optional(),
  score:z.number().int().min(0).max(100).optional(),coverage:z.number().int().min(0).max(5).optional(),
  priority:z.enum(leadPriorities).optional(),previousPriority:z.enum(leadPriorities).optional(),
  stage:z.enum(stages).optional(),previousStage:z.enum(stages).optional(),taskPriority:z.enum(priorities).optional(),
  proposalRequested:z.boolean().optional(),due:day.optional(),
});
export type AutomationPayload=z.infer<typeof automationPayload>;
export function matchesAutomation(conditions:AutomationCondition[],payload:AutomationPayload) {
  return conditions.every(condition=>{
    const actual=payload[condition.field];
    return condition.op==='gte'?typeof actual==='number'&&actual>=condition.value:actual===condition.value;
  });
}
export interface AutomationResult {
  id?:string;
  href?:string;
  detail:string;
  jobState?:Job['state'];
  jobError?:string | null;
}
export type AutomationState='Queued'|'Complete'|'Failed'|'Skipped';
export interface AutomationActionRun {
  id:string;
  actionIndex:number;
  type:AutomationAction['type'];
  state:AutomationState;
  attempts:number;
  error:string|null;
  result:AutomationResult|null;
  nextAttemptAt:string;
  finishedAt:string|null;
  retryable:boolean;
}
export interface AutomationVersion extends AutomationRule {id:string;version:number;createdAt:string}
export interface AutomationRun {
  id:string;name:string;version:number;trigger:AutomationRule['trigger'];state:AutomationState;attempts:number;error:string|null;
  created_at:string;eventAt:string;eventKey:string;source:AutomationPayload;actions:AutomationActionRun[];
}

export const googleCapabilities=['gmail_read','gmail_send','calendar'] as const;
export type GoogleCapability=typeof googleCapabilities[number];
export const meetingRecordTypes=['task','lead','deal'] as const;
export const meetingDetails=z.strictObject({title:line,description:z.string().trim().max(3000).default(''),
  start:z.iso.datetime({offset:true}),end:z.iso.datetime({offset:true}),timeZone:z.string().trim().min(1).max(80),
  attendees:z.array(email).max(10).default([]),confirmed:z.literal(true),invitationsConfirmed:z.boolean().default(false),
}).refine(data=>Date.parse(data.end)>Date.parse(data.start),'The meeting must end after it begins.')
  .refine(data=>{
    try {
      const formatter=new Intl.DateTimeFormat('en',{timeZone:data.timeZone,timeZoneName:'longOffset'});
      return [data.start,data.end].every(timestamp=>{
        const zone=formatter.formatToParts(new Date(timestamp)).find(part=>part.type==='timeZoneName')?.value.slice(3)||'+00:00';
        const offset=timestamp.endsWith('Z')?'+00:00':timestamp.slice(-6);
        return offset===zone;
      });
    } catch {return false;}
  },'Use a valid IANA time zone and the UTC offset for each date in that zone.');
export type MeetingDetails=z.infer<typeof meetingDetails>;
export interface GoogleConnection {
  email:string;
  capabilities:GoogleCapability[];
  state:'Connected'|'Reconnect required'|'Disconnecting'|'Disconnected';
  last_sync_at:string|null;
  analyze_incoming:boolean;
  error:string|null;
}
export type GoogleWorkState='Queued'|'Running'|'Complete'|'Failed'|'Unknown'|'Blocked';
export interface GoogleJobStatus {
  id:string;kind:'sync'|'send'|'meeting'|'revoke'|'reconcile';state:GoogleWorkState;
  attempts:number;error:string|null;created_at:string;finished_at:string|null;result:{messageId?:string;imported?:number;skipped?:number;eventId?:string}|null;
}
export interface GoogleIntegration {
  configured:boolean;liveOutreach:boolean;liveInvites:boolean;label:string;
  connection:GoogleConnection|null;history:GoogleJobStatus[];
}
export interface GmailThread {
  id:string;title:string;last_message_at:string;provider_thread_id:string;lead_id:string|null;
  messages:{provider_id:string;title:string;sender:string;recipients:string[];body:string;direction:'Incoming'|'Outgoing';occurred_at:string}[];
}
export interface GoogleMeeting {
  id:string;target_kind:typeof meetingRecordTypes[number];target_id:string;provider_event_id:string;version:number;
  details:MeetingDetails;state:'Queued'|'Active'|'Cancelled'|'Failed'|'Unknown'|'Blocked';error:string|null;
}
