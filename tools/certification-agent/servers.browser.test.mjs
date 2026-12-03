import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "../../server/node_modules/express/index.js";
import { chromium } from "./node_modules/playwright/index.mjs";
import { installCertificationRoutes } from "../../server/certification-agent.js";

const dist = fileURLToPath(new URL("../../client-react/dist", import.meta.url));

test("the dummy agent switches isolated servers, preserves recording sessions, and keeps active journeys on their server", { timeout: 45000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "certification-server-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = join(directory, 'key.pem'), cert = join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', key, '-out', cert], {stdio:'ignore'});
  const tls = {key:readFileSync(key), cert:readFileSync(cert)};
  const stacks = {};
  const calls = [];
  for (const mode of ['sandbox', 'live']) {
    const app = express(); app.use(express.json());
    const server = createServer(tls, app).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => {server.closeAllConnections();server.close();});
    stacks[mode] = {app, server, origin:`https://localhost:${server.address().port}`, recording:false};
  }
  for (const mode of ['sandbox', 'live']) {
    const stack = stacks[mode];
    stack.app.use((req, _res, next) => {calls.push({mode, method:req.method, path:req.path});next();});
    stack.app.get('/api/config', (_req, res) => res.json({vaultId:`synthetic-${mode}`, vaultEnv:mode === 'live' ? 'live':'sandbox',
      visaEnvironment:mode === 'live' ? 'live':'local', visaLocalApi:true, developerLiveTesting:mode === 'live', collectJsUrl:''}));
    stack.app.get('/api/certification/recording', (_req, res) => res.json({available:false,enabled:stack.recording,file:null}));
    stack.app.get('/collect.html', (_req, res) => res.send('<!doctype html>Synthetic sandbox card form. No external requests.'));
    installCertificationRoutes(stack.app, { mockConfig:null,
      config:{vaultEnv:mode === 'live'?'live':'sandbox',vaultId:`synthetic-${mode}`,apiUrl:'http://127.0.0.1:8084',
        cmpApiUrl:mode==='live'?'https://vgsapi.com':'https://sandbox.vgsapi.com'},
      env:{VGS_CLIENT_ID:`synthetic-${mode}`,VGS_CLIENT_SECRET:`synthetic-${mode}`,AGENTIC_CERTIFICATION_ENABLED:'1',
        AGENTIC_VISA_EU_CALLBACK_URL:`${stack.origin}/callback`,AGENTIC_CERTIFICATION_APP_ORIGIN:stack.origin,
        AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN:stacks.sandbox.origin,AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN:stacks.live.origin} });
    stack.app.use(express.static(dist));
  }
  const browser = await chromium.launch({channel:'chromium',headless:true});
  t.after(() => browser.close());
  const context = await browser.newContext({ignoreHTTPSErrors:true});
  const page = await context.newPage();
  const errors = []; page.on('pageerror',(error)=>errors.push(error.message));
  await page.goto(`${stacks.live.origin}/?flow=visa-eu-dummy-agent&cardId=must-not-transfer`);
  const selector = page.getByRole('combobox',{name:'Certification server'});
  await selector.waitFor();
  assert.equal(await selector.inputValue(),'live');
  const presentation = page.getByRole('combobox', { name: '3DS presentation' });
  assert.equal(await presentation.inputValue(), 'iframe');
  assert.deepEqual(await presentation.locator('option').evaluateAll(options => options.map(option => option.value)), ['iframe', 'popup']);
  await presentation.selectOption('popup');
  assert.equal(await presentation.inputValue(), 'popup');
  await presentation.selectOption('iframe');
  await page.evaluate(()=>{localStorage.setItem('isolation-proof','production');window.isolationProof='production';});
  await selector.selectOption('sandbox');
  await page.waitForURL(`${stacks.sandbox.origin}/?flow=visa-eu-dummy-agent`);
  await page.waitForFunction(()=>document.querySelector('.certification-mode-pill')?.textContent==='Sandbox');
  assert.equal(await selector.inputValue(),'sandbox');
  assert.equal(await page.evaluate(()=>localStorage.getItem('isolation-proof')),null);
  assert.equal(await page.evaluate(()=>window.isolationProof),undefined);
  await page.evaluate(()=>localStorage.setItem('isolation-proof','sandbox'));
  await selector.selectOption('live');
  await page.waitForURL(`${stacks.live.origin}/?flow=visa-eu-dummy-agent`);
  await selector.waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('isolation-proof')),'production');
  await selector.selectOption('sandbox');
  await page.waitForURL(`${stacks.sandbox.origin}/?flow=visa-eu-dummy-agent`);
  await selector.waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('isolation-proof')),'sandbox');
  stacks.sandbox.recording=true;
  await page.waitForFunction(()=>document.querySelector('select[aria-label="Certification server"]')?.disabled);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link',{name:'Open Production in a new tab'}).click();
  const popup = await popupPromise;
  await popup.waitForURL(`${stacks.live.origin}/?flow=visa-eu-dummy-agent`);
  assert.equal(stacks.sandbox.recording,true);
  assert.ok(!calls.some((call)=>call.path==='/api/certification/recording' && call.method==='POST'));
  await popup.close();
  stacks.sandbox.recording=false;
  await page.waitForFunction(()=>!document.querySelector('select[aria-label="Certification server"]')?.disabled);
  await page.getByRole('button',{name:'Send message'}).click();
  await page.waitForSelector('iframe[title="Secure Visa card entry with VGS Collect"]');
  assert.equal(await selector.isDisabled(),true);
  assert.equal(await page.getByRole('link',{name:'Open Production in a new tab'}).getAttribute('target'),'_blank');
  assert.ok(calls.some((call)=>call.mode==='sandbox' && call.path==='/api/certification/preflight' && call.method==='POST'));
  assert.ok(!calls.some((call)=>call.path.startsWith('/api/cards') || call.path==='/api/cryptograms' || call.path==='/api/certification/pay'));
  assert.deepEqual(errors,[]);
});
