import { expect,test } from '@playwright/test';

test('shows the mocked Google connection, inbox and Calendar review on the workspace screen',async({page},info)=>{
  const account={email:'connected-fixture@example.test',capabilities:['gmail_read','calendar'],state:'Connected',
    last_sync_at:'2026-12-07T12:00:00Z',analyze_incoming:false,error:null};
  await page.route('**/integrations/google',route=>route.fulfill({json:{configured:true,liveOutreach:false,liveInvites:true,label:'LeadForge',
    connection:account,history:[{id:'fixture-sync',kind:'sync',state:'Complete',attempts:1,created_at:'2026-12-07T12:00:00Z',
      finished_at:'2026-12-07T12:01:00Z',result:{imported:1},error:null}]}}));
  let captured:{targetKind:string;targetId:string;details:{attendees:string[];invitationsConfirmed:boolean;confirmed:boolean}}|undefined;
  await page.route('**/google/meetings',route=>{
    if(route.request().method()!=='POST') return route.fulfill({json:[]});
    captured=route.request().postDataJSON();
    return route.fulfill({status:202,json:{id:'calendar-fixture',version:1}});
  });
  const thread={id:'gmail-fixture',title:'Sample Gmail thread',last_message_at:'2026-12-07T12:00:00Z',provider_thread_id:'mock-1',lead_id:null};
  await page.route('**/gmail/threads',route=>route.fulfill({json:[thread]}));
  await page.route('**/gmail/threads/gmail-fixture',route=>route.fulfill({json:{...thread,messages:[{
    provider_id:'mock-message',title:thread.title,sender:'fixture@example.test',recipients:[account.email],
    body:'<script>Untrusted text</script>',direction:'Incoming',occurred_at:thread.last_message_at,
  }]}}));
  const phone=info.project.name==='phone';
  await page.goto('/');
  await page.getByRole('button',{name:'Explore interactive demo'}).click();
  await expect(page.getByRole('heading',{name:'Sales overview'})).toBeVisible();
  if(phone) await page.getByRole('button',{name:'Open workspace menu'}).click();
  await page.getByRole('button',{name:'Demo Agency Sales workspace'}).click();
  await page.getByRole('button',{name:'Demo Agency '+process.env.LEADFORGE_QA_SUFFIX+' '+info.project.name,exact:true}).click();
  await page.goto('/automations');
  await expect(page.getByRole('heading',{name:'Google integrations'})).toBeVisible();
  await expect(page.getByText(account.email)).toBeVisible();
  await expect(page.getByText('Simulated by default')).toBeVisible();
  await page.getByText('Google operation history').click();
  await expect(page.getByText('1 messages imported')).toBeVisible();
  await page.getByRole('button',{name:'Schedule meeting'}).click();
  const modal=page.getByRole('dialog',{name:'Confirm Google Calendar meeting'});
  await modal.getByLabel('Link to').selectOption('lead');
  const record=modal.getByLabel('CRM record');
  await expect.poll(()=>record.locator('option').count()).toBeGreaterThan(1);
  await record.selectOption({index:1});
  await modal.getByLabel('Meeting title').fill('Reviewed Calendar fixture');
  await modal.getByLabel('Attendee emails, separated by commas').fill('external-fixture@example.test');
  await modal.getByLabel('I authorize Google').check();
  expect(captured).toBeUndefined();
  await modal.getByRole('button',{name:'Confirm meeting'}).click();
  await expect(modal).toHaveCount(0);
  expect(captured).toMatchObject({targetKind:'lead',details:{attendees:['external-fixture@example.test'],invitationsConfirmed:true,confirmed:true}});
  await page.getByRole('link',{name:'Open Gmail inbox'}).click();
  await page.getByRole('button',{name:/Sample Gmail thread/}).click();
  const message=page.getByRole('dialog',{name:thread.title});
  await expect(message.getByText('<script>Untrusted text</script>',{exact:true})).toBeVisible();
  await expect(message.getByRole('button',{name:'Link to a lead'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
