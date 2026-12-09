import { expect,test } from '@playwright/test';

const routes=[
  ['dashboard','Sales overview'],['leads','Leads'],['contacts','Contacts'],['companies','Companies'],
  ['pipeline','Deal pipeline'],['inbox','Inbox'],['tasks','Follow-up tasks'],['assistant','AI assistant'],
  ['knowledge','Knowledge base'],['automations','Automations'],['reports','Reports'],['settings','Workspace settings'],
] as const;

test('reviews primary routes at this viewport and operates the Kanban dialog with a keyboard',async({page},info)=>{
  const phone=info.project.name==='phone';
  await page.route('**/api/v1/config',route=>route.fulfill({status:503,json:{}}),{times:1});
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Connection unavailable'})).toBeVisible();
  await page.getByRole('button',{name:'Retry connection'}).click();
  await page.getByRole('button',{name:'Explore interactive demo'}).click();
  await expect(page.getByRole('heading',{name:'Sales overview'})).toBeVisible();
  if(phone) await page.getByRole('button',{name:'Open workspace menu'}).click();
  await page.getByRole('button',{name:'Demo Agency Sales workspace'}).click();
  await page.getByRole('button',{name:'Demo Agency '+process.env.LEADFORGE_QA_SUFFIX+' '+info.project.name,exact:true}).click();
  for(const [path,heading] of routes) {
    await page.goto('/'+path);
    await expect(page.getByRole('heading',{name:heading,level:1,exact:true})).toBeVisible({timeout:10000});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),path).toBe(true);
  }
  await page.goto('/pipeline');
  await expect(page.getByRole('heading',{name:'Deal pipeline'})).toBeVisible();
  const skip=page.getByRole('link',{name:'Skip to main content'});
  await skip.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  const card=page.getByRole('region',{name:'Qualified stage'}).getByRole('button').first();
  await card.focus();
  await page.keyboard.press('Enter');
  const dialog=page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const stage=dialog.getByRole('combobox',{name:'Move to stage'});
  await stage.focus();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('button',{name:'Move deal'})).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeFocused();
});
