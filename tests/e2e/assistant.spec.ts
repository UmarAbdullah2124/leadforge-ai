import { expect,test } from '@playwright/test';

test('answers from the CRM and saves a reviewed assistant action across refreshes',async({page},info)=>{
  const phone=info.project.name==='phone';
  await page.goto('/');
  await page.getByRole('button',{name:'Explore interactive demo'}).click();
  await expect(page.getByRole('heading',{name:'Sales overview'})).toBeVisible();
  if(phone) await page.getByRole('button',{name:'Open workspace menu'}).click();
  await page.getByRole('button',{name:'Demo Agency Sales workspace'}).click();
  await page.getByRole('button',{name:'Demo Agency '+process.env.LEADFORGE_QA_SUFFIX+' '+info.project.name,exact:true}).click();
  if(phone) await page.getByRole('button',{name:'Open workspace menu'}).click();
  await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('link',{name:'AI assistant'}).click();
  const keys:string[]=[];
  await page.route('**/ai/chat',async route=>{
    keys.push(route.request().headers()['idempotency-key']);
    if(keys.length>1) return route.continue();
    await route.fulfill({status:503,headers:{'Retry-After':'2'},json:{error:{
      code:'PROVIDER_UNAVAILABLE',message:'The AI provider is temporarily unavailable.',retryAfterSeconds:2,
    }}});
  });
  await page.getByRole('button',{name:'Show pipeline by stage'}).click();
  await expect(page.getByRole('alert')).toContainText('temporarily unavailable');
  const retry=page.getByRole('button',{name:'Retry question'});
  await expect(retry).toBeDisabled();
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(page.getByText(/USD 114500.00 open across 7 deals/)).toBeVisible();
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await expect(page.getByRole('link',{name:'Deal pipeline'})).toBeVisible();
  const ask=async(question:string)=>{
    await page.getByLabel('Your question').fill(question);
    await page.getByRole('button',{name:'Ask assistant'}).click();
  };
  await ask('Create a follow-up task for Horizon Commerce due tomorrow titled Verify assistant task');
  const review=page.getByRole('region',{name:'Create follow-up task'});
  await expect(review.getByText('Needs confirmation')).toBeVisible();
  await expect(review.getByText('Verify assistant task',{exact:true})).toBeVisible();
  await review.getByRole('button',{name:'Review action'}).click();
  const dialog=page.getByRole('dialog',{name:'Confirm assistant action?'});
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await expect(review.getByText('Needs confirmation')).toBeVisible();
  await review.getByRole('button',{name:'Review action'}).click();
  await dialog.getByRole('button',{name:'Confirm action'}).click();
  await expect(review.getByRole('link',{name:'Open task'})).toBeVisible();
  await page.reload();
  await expect(review.getByText('Confirmed',{exact:true})).toBeVisible();
  await ask('Update Horizon Commerce timeline to twelve weeks');
  const decline=page.getByRole('region',{name:'Update lead details'});
  await decline.getByRole('button',{name:'Reject suggestion'}).click();
  await expect(decline.getByText('Rejected',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await review.getByRole('link',{name:'Open task'}).click();
  await expect(page.getByRole('region',{name:'Linked follow-up'}).getByRole('heading',{name:'Verify assistant task'})).toBeVisible();
});
