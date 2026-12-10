import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { calculateScore, type QualificationResult } from '../packages/shared/src/index';
import data from '../docs/leadforge/fixtures/demo-workspace.json';

export const demoFixtures = data;

export function demoId(key: string) {
  const h = createHash('sha256').update('leadforge-seed:'+key).digest('hex');
  return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-');
}

export async function seedDemoAgency(db: PoolClient, workspace: string, ids: Record<string,string>, uid = demoId, seedQualifications=true) {
  const briefs = new Map(data.briefs.map(brief => [brief.key, brief.text]));
  for (const lead of data.leads) {
    const company = uid('company:'+lead.company);
    const contact = uid('contact:'+lead.email);
    const leadId = uid(lead.key);
    const confirmed = { service:lead.service,budget:lead.budget,budgetMax:lead.budget,currency:lead.currency,timeline:lead.timeline };
    await db.query('insert into companies(workspace_id,id,name) values($1,$2,$3) on conflict do nothing',[workspace,company,lead.company]);
    await db.query('insert into contacts(workspace_id,id,company_id,name,email,title,permission) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing',[workspace,contact,company,lead.contactName,lead.email,lead.title,lead.permission]);
    await db.query('insert into leads(workspace_id,id,contact_id,owner_id,source,status,created_on,brief,brief_ref,confirmed) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing',
      [workspace,leadId,contact,ids[lead.owner],lead.source,lead.status,lead.created,briefs.get(lead.brief) || '',lead.brief,confirmed]);
    if (lead.factorValues && lead.evidence) {
      const result: QualificationResult = {
        values: lead.factorValues, evidence: lead.evidence, provider:'AI sample output',policy:'1.0',
        proposed:{ ...confirmed, industry:null,intent:null,fit:null,missing:lead.missingInformation,nextAction:lead.missingInformation?'Confirm '+lead.missingInformation.toLowerCase():'Review the prospect brief' },
      };
      if (seedQualifications&&!(await db.query('select 1 from qualifications where workspace_id=$1 and lead_id=$2',[workspace,leadId])).rowCount) {
        await db.query('insert into qualifications(workspace_id,id,lead_id,result,total) values($1,$2,$3,$4,$5) on conflict do nothing',
          [workspace,uid('qual:'+lead.key),leadId,result,calculateScore(result.values,result.evidence).total]);
      }
      const known = new Set([lead.brief,...data.activities.filter(item=>item.lead===lead.key).map(item=>item.key)]);
      for (const evidence of lead.evidence) {
        if (!evidence || known.has(evidence.source)) continue;
        known.add(evidence.source);
        await db.query('insert into activities(workspace_id,id,lead_id,title,body,source,source_ref,date) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing',
          [workspace,uid(lead.key+evidence.source),leadId,evidence.source.startsWith('schedule')?'Requested timeline':'Lead engagement',evidence.excerpt,'Sample source',evidence.source,lead.created]);
      }
    }
  }
  for (const item of data.activities) {
    await db.query('insert into activities(workspace_id,id,lead_id,title,body,source,source_ref,date) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing',
      [workspace,uid(item.key),uid(item.lead),item.title,item.body,item.source,item.key,item.date]);
  }
  for (const deal of data.deals) {
    await db.query('insert into deals(workspace_id,id,lead_id,owner_id,title,amount,currency,stage,probability,created_on,stage_entered,expected_close,closed_on,reason) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict do nothing',
      [workspace,uid(deal.key),uid(deal.lead),ids[deal.owner],deal.title,deal.amount,deal.currency,deal.stage,deal.probability,deal.created,deal.stageEntered,deal.expectedClose,deal.closed,deal.reason]);
    for (const [index,event] of deal.history.entries()) {
      await db.query('insert into deal_history(workspace_id,id,deal_id,from_stage,stage,actor_id,moved_on,reason) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing',
        [workspace,uid(deal.key+':history:'+index),uid(deal.key),deal.history[index-1]?.stage??null,event.stage,ids[deal.owner],event.date,event.stage===deal.stage?deal.reason:null]);
    }
  }
  for (const task of data.tasks) {
    await db.query('insert into tasks(workspace_id,id,lead_id,owner_id,title,priority,due,created_on,completed_on) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing',
      [workspace,uid(task.key),uid(task.lead),ids[task.owner],task.title,task.priority,task.due,task.created,task.completed]);
  }
}
