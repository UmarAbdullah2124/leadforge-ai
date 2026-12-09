import { expect,test } from '@playwright/test';
import { pricingPdf } from '../knowledge-fixture';

test('uploads a PDF, searches its pages, and opens an assistant citation',async({page},info)=>{
  const phone=info.project.name==='phone';
  await page.goto('/');
  await page.getByRole('button',{name:'Explore interactive demo'}).click();
  await expect(page.getByRole('heading',{name:'Sales overview'})).toBeVisible();
  if(phone) await page.getByRole('button',{name:'Open workspace menu'}).click();
  await page.getByRole('button',{name:'Demo Agency Sales workspace'}).click();
  await page.getByRole('button',{name:'Demo Agency '+process.env.LEADFORGE_QA_SUFFIX+' '+info.project.name,exact:true}).click();
  await expect(page.getByRole('heading',{name:'Sales overview'})).toBeVisible();
  if(phone) await page.getByRole('button',{name:'Open workspace menu'}).click();
  await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('link',{name:'Knowledge base'}).click();
  await page.getByRole('button',{name:'Upload document'}).click();
  const upload=page.getByRole('dialog',{name:'Upload document'});
  const name='Studio pricing.pdf';
  await upload.getByLabel('Document file').setInputFiles({
    name,mimeType:'application/pdf',buffer:pricingPdf(['Studio price list.','Cedar redesign package costs USD 1,800.']),
  });
  await upload.getByRole('button',{name:'Upload and index'}).click();
  await expect(page.getByText('Indexed',{exact:true})).toBeVisible({timeout:15000});
  await page.getByLabel('Search documents').fill('Cedar redesign pricing');
  await page.getByRole('button',{name:'Search passages'}).click();
  const citation=page.getByRole('link',{name:'Studio pricing.pdf · Page 2 · Passage 2'});
  await expect(citation).toBeVisible();
  await page.getByRole('link',{name:'Open assistant'}).click();
  await page.getByLabel('Your question').fill('What is the Cedar redesign package price?');
  await page.getByRole('button',{name:'Ask assistant'}).click();
  const answer=page.locator('.assistant-answer');
  await expect(answer.getByText('“Cedar redesign package costs USD 1,800.”',{exact:true})).toBeVisible();
  await citation.click();
  const preview=page.getByRole('dialog',{name});
  await expect(preview.getByText('Page 2 · Passage 2')).toBeVisible();
  await expect(preview.getByText('Cedar redesign package costs USD 1,800.',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await preview.getByRole('button',{name:'Close dialog'}).click();
  await page.getByRole('button',{name:'Remove',exact:true}).click();
  await page.getByRole('dialog',{name:'Remove document?'}).getByRole('button',{name:'Remove document'}).click();
  await expect(page.getByText(name,{exact:true})).toHaveCount(0,{timeout:12000});
});
