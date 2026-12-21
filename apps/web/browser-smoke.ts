import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {demoEntries} from './demo.ts';
import {dashboard} from './server.ts';

// Optional check against the production build. See docs/dashboard.md.
const {chromium} = createRequire(import.meta.url)('playwright') as typeof import('playwright');
const entries = await demoEntries(new Date(new Date().setHours(12,0,0,0)));
const token = randomUUID();
const browser = await chromium.launch({channel:'chrome',headless:true});
const server = dashboard(entries,0,true,token).listen(0,'127.0.0.1');
try {
  await once(server,'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const page = await browser.newPage({viewport:{width:1360,height:900}});
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{ if (message.type()==='error') errors.push(message.text()); });
  const fits = async () => assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.goto('http://127.0.0.1:'+address.port+'/#key='+token);
  await page.waitForSelector('table');
  assert.ok(!page.url().includes(token));
  await fits();
  await page.locator('.name').first().press('Enter');
  await page.getByText('Trace from',{exact:false}).waitFor();
  await page.getByText('Back to scans').click();
  await page.locator('.bars button').last().click();
  assert.equal(await page.locator('.name').count(),3);
  await page.getByText('Reset').click();
  await page.getByText('Next',{exact:true}).click();
  await page.getByLabel('Analysis',{exact:true}).selectOption('partial');
  await page.getByLabel('Finding class').selectOption('review');
  await page.locator('.name').first().click();
  await page.getByText('Analysis limitations').waitFor();
  await page.getByLabel('Search findings').fill('SDK002');
  assert.equal(await page.locator('.finding').count(),1);
  await page.setViewportSize({width:375,height:812});
  await fits();
  await page.getByText('Overview',{exact:true}).click();
  await page.getByLabel('Period').selectOption('30');
  await fits();

  const result = structuredClone(entries[0].report);
  result.findings[0].reason = '<img src=x onerror=alert(1)>';
  result.inputs.new.entry = 'a'.repeat(500);
  await page.locator('input[type=file]').setInputFiles({
    name:'sample.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(result))
  });
  await page.locator('.name').filter({hasText:'Local CLI'}).waitFor();
  await fits();
  await page.locator('.name').first().click();
  await page.getByText(result.findings[0].reason).waitFor();
  assert.equal(await page.locator('img').count(),0);
  await fits();
  await page.getByText('Close reports').click();
  await page.getByText('Demo data').waitFor();
  assert.deepEqual(errors,[]);
  console.log('Dashboard browser checks passed.');
} finally {
  await browser.close();
  server.close();
}
