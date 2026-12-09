import { type Draft,type Permission } from '@leadforge/shared';
import { first } from '../db';
import { conflict,draftQuery,invalid,required } from '../domain';
import type { WorkspaceActor } from '../http';

export interface DeliveryReview {recipient:string;subject:string;version:number}

export async function approvedDelivery(c:WorkspaceActor,id:string,input:DeliveryReview) {
  const {db,w}=c;
  const initial=required(await first<Draft>(db,draftQuery+' and v.id=$2',[w,id]));
  const lead=required(await first<{id:string;contact_id:string;status:string}>(db,
    'select id,contact_id,status from leads where workspace_id=$1 and id=$2 for update',[w,initial.lead_id]));
  const draft=required(await first<Draft>(db,draftQuery+' and v.id=$2',[w,id]));
  if(!draft.latest||!draft.approved_at||draft.version!==input.version||draft.recipient!==input.recipient||draft.subject!==input.subject) {
    conflict('Approve the exact current version before delivery.');
  }
  if(draft.channel!=='Email') invalid('Email is required for delivery.');
  const contact=required(await first<{email:string;permission:Permission}>(db,
    'select email,permission from contacts where workspace_id=$1 and id=$2 for share',[w,lead.contact_id]));
  if(contact.permission==='Opted out') invalid('This contact has opted out. Outreach is blocked.');
  if(draft.suppressed_at) invalid('Outreach is suppressed for this draft version.');
  if(contact.permission!=='Permitted'||lead.status==='Archived') invalid('Outreach is blocked by the lead’s current permission or status.');
  if(contact.email!==draft.recipient) conflict('The recipient changed. Save and approve a new version.');
  return {draft,lead};
}
