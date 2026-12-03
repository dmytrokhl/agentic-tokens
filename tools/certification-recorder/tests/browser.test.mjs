import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, cpSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import express from "../../../server/node_modules/express/index.js";
import { chromium } from "../../certification-agent/node_modules/playwright/index.mjs";
import { installCertificationRoutes } from "../../../server/certification-agent.js";
import { build } from "../../../client-react/node_modules/vite/dist/node/index.js";

const extensionSource = fileURLToPath(new URL("../extension", import.meta.url));
async function command(page, command, payload) {
  return page.evaluate(({ command, payload }) => new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timeout = setTimeout(() => reject(new Error(`Extension ${command} timed out`)), 20000);
    function receive(event) {
      if (event.source !== window || event.data?.direction !== "response" || event.data.requestId !== requestId) return;
      clearTimeout(timeout); window.removeEventListener("message", receive);
      if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.result);
    }
    window.addEventListener("message", receive);
    window.postMessage({ channel: "vgs-certification-recorder", direction: "request", requestId, command, payload }, location.origin);
  }), { command, payload });
}

test("extension records cross-origin HTTP bodies, headers, messages, popups, and callback evidence", { timeout: 90000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "visa-browser-evidence-"));
  const profile = mkdtempSync(join(tmpdir(), "visa-recorder-profile-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const app = express(); app.use(express.json());
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = `http://localhost:${port}`, issuer = `http://127.0.0.1:${port}`;
  const peerDirectory = mkdtempSync(join(tmpdir(), "visa-peer-evidence-"));
  const peerApp = express(); peerApp.use(express.json());
  const peerServer = peerApp.listen(0);
  await new Promise((resolve) => peerServer.once("listening", resolve));
  t.after(() => {peerServer.closeAllConnections();peerServer.close();});
  const peerOrigin = `http://localhost:${peerServer.address().port}`;
  installCertificationRoutes(peerApp, { config:{vaultEnv:"sandbox",vaultId:"synthetic-sandbox",apiUrl:"http://localhost:8084",cmpApiUrl:"https://sandbox.vgsapi.com"},mockConfig:null,
    env:{AGENTIC_CERTIFICATION_ENABLED:"1",AGENTIC_CERTIFICATION_APP_ORIGIN:peerOrigin,AGENTIC_CERTIFICATION_RECORDING_DIR:peerDirectory,
      VGS_CLIENT_ID:"synthetic-sandbox-client",VGS_CLIENT_SECRET:"synthetic-sandbox-secret",AGENTIC_VISA_EU_CALLBACK_URL:`${peerOrigin}/callback`} });
  const extension = join(profile, "test-extension");
  cpSync(extensionSource, extension, { recursive: true });
  writeFileSync(join(extension, "configuration.js"), `export const allowedDemoOrigins = ${JSON.stringify([origin,peerOrigin])};`);
  installCertificationRoutes(app, {
    config: { vaultEnv: "live", vaultId: "synthetic-vault", apiUrl: "http://localhost:8082", cmpApiUrl: "https://vgsapi.com" }, mockConfig: null,
    env: { AGENTIC_CERTIFICATION_ENABLED: "1", AGENTIC_CERTIFICATION_APP_ORIGIN: origin, AGENTIC_CERTIFICATION_RECORDING_DIR: directory,
      VGS_CLIENT_ID: "synthetic-client", VGS_CLIENT_SECRET: "synthetic-secret", AGENTIC_VISA_EU_CALLBACK_URL: `${issuer}/callback` },
  });
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const entry = join(profile, "entry.tsx");
  writeFileSync(entry, `import React from ${JSON.stringify(join(root,"client-react/node_modules/react/index.js"))};
    import { createRoot } from ${JSON.stringify(join(root,"client-react/node_modules/react-dom/client.js"))};
    import { CertificationRecording } from ${JSON.stringify(join(root,"client-react/src/components/CertificationRecording.tsx"))};
    function Harness(){const [blocked,setBlocked]=React.useState(false);return <><CertificationRecording onBlockingChange={setBlocked}/><main inert={blocked}><button>Journey action</button></main></>}
    createRoot(document.getElementById('root')).render(<Harness/>);`);
  const bundle = await build({ root: join(root,"client-react"), configFile: false, logLevel: "silent", define: { "process.env.NODE_ENV": '"production"' },
    resolve: { alias: { react: join(root,"client-react/node_modules/react"), "react-dom": join(root,"client-react/node_modules/react-dom") } },
    build: { write: false, lib: { entry, formats: ["es"] }, rollupOptions: { output: { codeSplitting: false } } } });
  const script = (Array.isArray(bundle) ? bundle[0] : bundle).output.find((item) => item.type === "chunk").code;
  app.get("/fixture.js", (_req, res) => res.type("application/javascript").send(script));
  app.get("/", (_req, res) => res.send('<!doctype html><title>Recorder test</title><div id="root"></div><script type="module" src="/fixture.js"></script>'));
  peerApp.get("/fixture.js", (_req,res)=>res.type("application/javascript").send(script));
  peerApp.get("/", (_req,res)=>res.send('<!doctype html><title>Sandbox recorder test</title><div id="root"></div><script type="module" src="/fixture.js"></script>'));
  peerApp.post("/peer-payload",(req,res)=>res.json({proof:"sandbox-exclusive-response",received:req.body}));
  app.get("/frame", (_req, res) => res.send(`<!doctype html><script>
    addEventListener('message', async event => { if (event.data?.kind === 'app-to-vpp') {
      console.warn('issuer-console-evidence', {reference:'issuer-console-object'});
      setTimeout(() => { throw new Error('issuer-exception-evidence'); }, 0);
      await fetch('/payload', {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer synthetic-token'}, body:JSON.stringify({request:'issuer-private'})});
      await fetch('/binary'); const callback = document.createElement('iframe'); callback.src='/redirect'; document.body.append(callback);
      parent.postMessage({kind:'vpp-to-app', full:'€'.repeat(100000), binary:new Uint8Array([0,255,1])}, '*');
      const channel = new MessageChannel(); channel.port1.onmessage = event => {channel.port1.postMessage({kind:'port-to-app', data:event.data}); parent.postMessage({kind:'port-reply', data:event.data}, '*');};
      parent.postMessage({kind:'transfer-port'}, '*', [channel.port2]);
    }});
    parent.postMessage({kind:'issuer-ready'}, '*');
  </script>`));
  app.post("/payload", (req, res) => res.set({ "X-Issuer-Proof": "unfiltered-header", "Set-Cookie": "issuer-proof=synthetic; SameSite=Lax" }).json({ response: "issuer-private", received: req.body }));
  app.get("/binary", (_req, res) => res.type("application/octet-stream").send(Buffer.from([0, 255, 1, 128])));
  app.get("/redirect", (_req, res) => res.redirect(302, "/callback?transaction=synthetic"));
  app.get("/callback", (_req, res) => res.send('<!doctype html><script>(opener||parent).postMessage({kind:"callback-result",code:"synthetic"}, "*")</script>callback'));
  app.get("/popup", (_req, res) => res.send(`<script>console.log('popup-initial-console-evidence');opener.postMessage({kind:'popup-initial-message'},'*');setTimeout(async()=>{console.log('popup-console-evidence');await fetch('/payload', {method:'POST',headers:{'Content-Type':'application/json'},body:'{"request":"popup"}'});opener.postMessage({kind:'popup-result'}, '*')},300)</script>`));
  const plainBrowser = await chromium.launch({channel:"chromium", headless:true});
  try {
    const plain = await plainBrowser.newPage();
    await plain.goto(`${origin}/?flow=visa-eu-dummy-agent`);
    await plain.getByRole("combobox", {name:"Browser HAR capture"}).selectOption("extension");
    await plain.getByRole('checkbox', {name:'Record Visa certification requests and responses'}).click();
    await plain.getByRole('alert').filter({hasText:'Load the local certification recorder extension'}).waitFor();
    assert.equal(await plain.evaluate(async () => (await (await fetch('/api/certification/recording')).json()).enabled), false);
    assert.notEqual(await plain.locator('main').getAttribute('inert'), null);
    assert.equal(await plain.getByRole('checkbox').isChecked(), true);
    await plain.getByRole('checkbox').click();
    await plain.addInitScript(() => {
      addEventListener('message', event => {
        const message = event.data;
        if (event.source !== window || message?.direction !== 'request' || message.channel !== 'vgs-certification-recorder') return;
        if (message.command === 'ping') window.postMessage({channel:message.channel,direction:'response',requestId:message.requestId,
          result:{version:window.fakeRecorderUpdated?'1.3.0':'1.2.0',protocolVersion:2,environmentIsolation:true,
            capabilities:{console:true,exceptions:true,startupProbe:!!window.fakeRecorderUpdated,popupBarrier:!!window.fakeRecorderUpdated}}},location.origin);
        if (message.command === 'start' || message.command === 'stop') window.postMessage({channel:message.channel,direction:'response',requestId:message.requestId,
          ...(message.command==='start'?{error:'Synthetic debugger attach failure'}:{result:{stopped:true}})},location.origin);
      });
    });
    await plain.reload();
    await plain.getByRole("combobox", {name:"Browser HAR capture"}).selectOption("extension");
    await plain.getByRole('checkbox').click();
    await plain.getByRole('alert').filter({hasText:'Recorder extension 1.2.0 is outdated'}).waitFor();
    const stale = await plain.evaluate(async () => (await (await fetch('/api/certification/recording')).json()));
    assert.equal(stale.enabled, false);
    assert.equal(stale.recordingId, null, 'Stale extensions must fail before a recording is created');
    assert.notEqual(await plain.locator('main').getAttribute('inert'), null);
    await plain.evaluate(()=>{window.fakeRecorderUpdated=true;});
    await plain.getByRole('button',{name:'Retry browser recording'}).click();
    await plain.getByRole('alert').filter({hasText:'Synthetic debugger attach failure'}).first().waitFor();
    const failed = await plain.evaluate(async () => (await (await fetch('/api/certification/recording')).json()));
    assert.equal(failed.enabled,false);
    assert.equal(failed.browser.error,'Synthetic debugger attach failure');
    assert.equal(JSON.parse(readFileSync(failed.browser.files.manifest)).browser.error,'Synthetic debugger attach failure');
    await plain.getByRole('checkbox').click();
  } finally { await plainBrowser.close(); }
  const otherExtension = join(profile, "other-extension");
  mkdirSync(otherExtension);
  writeFileSync(join(otherExtension, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "Synthetic password manager", version: "1.0",
    content_scripts: [{ matches: ["http://localhost/*"], js: ["inject.js"] }],
    web_accessible_resources: [{ resources: ["frame.html"], matches: ["http://localhost/*"] }],
  }));
  writeFileSync(join(otherExtension, "frame.html"), "<!doctype html><title>Other extension frame</title>");
  writeFileSync(join(otherExtension, "inject.js"), `addEventListener('message', event => {
    if (event.source !== window || event.data !== 'show-extension-frame') return;
    const frame = document.createElement('iframe'); frame.id = 'other-extension-frame';
    frame.src = chrome.runtime.getURL('frame.html'); document.body.append(frame);
  });`);
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extension},${otherExtension}`, `--load-extension=${extension},${otherExtension}`, "--site-per-process"] });
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  worker.on("console", (msg) => { if (msg.type() === "error") console.error("extension:", msg.text()); });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("fixture error:", error.message));
  await page.goto(`${origin}/?flow=visa-eu-dummy-agent`);
  assert.ok(await command(page, "ping"));
  const unpaired = await context.newPage();
  await unpaired.goto(`${issuer}/?flow=visa-eu-dummy-agent`);
  await assert.rejects(command(unpaired, 'ping'), /local Visa certification demo/);
  await unpaired.close();
  await page.getByRole("combobox", {name:"Browser HAR capture"}).selectOption("extension");
  const checkbox = page.getByRole('checkbox', {name:'Record Visa certification requests and responses'});
  await checkbox.click();
  await page.waitForFunction(() => document.querySelector('input[type="checkbox"]')?.checked);
  await page.waitForFunction(() => document.body.textContent.includes('Browser recorder: recording'));
  const session = await page.evaluate(async () => (await (await fetch('/api/certification/recording')).json()));
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/certification/recording')).json()).enabled), true);
  await page.evaluate(() => window.postMessage('show-extension-frame', location.origin));
  await page.locator('#other-extension-frame').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('iframe')].some(frame => frame.contentWindow && frame.src.startsWith('chrome-extension://')));
  await page.waitForTimeout(500);
  const afterExtension = await page.evaluate(async () => (await (await fetch('/api/certification/recording')).json()));
  assert.equal(afterExtension.browser.state, 'recording');
  await page.evaluate(() => document.getElementById('other-extension-frame').remove());
  for (let attempt = 0; attempt < 30; attempt++) {
    await page.evaluate(() => fetch('/binary?after-extension'));
    await page.waitForTimeout(200);
    const traffic = readFileSync(session.browser.files.traffic, 'utf8');
    if (traffic.trim().split('\n').filter(Boolean).map(JSON.parse)
      .some(event => event.type === 'responseBody' && event.url.includes('/binary?after-extension'))) break;
  }
  const resumedEvents = readFileSync(session.browser.files.traffic, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(resumedEvents.some(event => event.type === 'responseBody' && event.url.includes('/binary?after-extension')),
    'Root response bodies must resume after the restricted frame closes');
  const peerPopup = context.waitForEvent("page");
  await page.evaluate((url)=>window.open(url,"sandbox-peer"), `${peerOrigin}/?flow=visa-eu-dummy-agent`);
  const peerPage = await peerPopup;
  await peerPage.waitForURL(`${peerOrigin}/?flow=visa-eu-dummy-agent`);
  await peerPage.getByRole("combobox", {name:"Browser HAR capture"}).selectOption("extension");
  const peerCheckbox = peerPage.getByRole('checkbox',{name:'Record Visa certification requests and responses'});
  await peerCheckbox.click();
  await peerPage.waitForFunction(()=>document.body.textContent.includes('Browser recorder: recording'));
  await peerPage.evaluate(async()=>{
    await fetch('/peer-payload',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer sandbox-exclusive-authorization'},body:JSON.stringify({request:'sandbox-exclusive-request'})});
    window.postMessage({kind:'sandbox-exclusive-message'},location.origin);
    opener?.postMessage({kind:'sandbox-exclusive-crossmessage'},'*');
  });
  await peerPage.waitForTimeout(200);
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/certification/recording')).json()).enabled),true);
  await peerCheckbox.click();
  await peerPage.waitForFunction(()=>document.body.textContent.includes('Browser recorder: stopped'));
  const peerState = await peerPage.evaluate(async()=>(await (await fetch('/api/certification/recording')).json()));
  const peerEvidence = readFileSync(peerState.browser.files.traffic,'utf8');
  assert.match(peerEvidence,/sandbox-exclusive-response/);
  assert.match(peerEvidence,/sandbox-exclusive-authorization/);
  assert.match(readFileSync(peerState.browser.files.messages,'utf8'),/sandbox-exclusive-message/);
  assert.notEqual(peerState.recordingId,session.recordingId);
  await page.evaluate((issuer) => {
    window.observed = [];
    addEventListener('message', event => { if(event.data?.kind === 'mutation-proof') event.data.second = 'changed-by-app'; });
    const cyclic = {kind:'mutation-proof', first:'snapshot', second:'original', big:123n, map:new Map([['key','value']]), blob:new Blob(['full-blob'])}; cyclic.self = cyclic;
    window.postMessage(cyclic, location.origin);
    window.postMessage(new ImageData(1, 1), location.origin);
    addEventListener('message', event => {
      if (event.data?.kind) window.observed.push(event.data.kind);
      if (event.data?.kind === 'issuer-ready') event.source.postMessage({kind:'app-to-vpp'}, '*');
      if (event.data?.kind === 'transfer-port') {event.ports[0].onmessage = () => {}; event.ports[0].postMessage({kind:'app-to-port', value:'private-port'});}
    });
    const frame = document.createElement('iframe'); frame.src = `${issuer}/frame`; document.body.append(frame);
  }, issuer);
  await page.waitForFunction(() => window.observed.includes('vpp-to-app') && window.observed.includes('port-reply'), { timeout: 20000 });
  const popupPromise = page.waitForEvent("popup");
  await page.evaluate(async ({issuer,recordingId}) => {
    const popup = window.open('about:blank','recorder-popup');
    const marker=crypto.randomUUID();
    const timer=setInterval(()=>popup.postMessage({recorderPopup:marker},location.origin),50);
    try { await new Promise((resolve,reject)=>{
      const requestId=crypto.randomUUID(),timer=setTimeout(()=>reject(new Error('Popup preparation timed out')),10000);
      const receive=event=>{if(event.data?.direction!=='response'||event.data.requestId!==requestId)return;
        clearTimeout(timer);removeEventListener('message',receive);event.data.error?reject(new Error(event.data.error)):resolve(event.data.result);};
      addEventListener('message',receive);
      window.postMessage({channel:'vgs-certification-recorder',direction:'request',requestId,command:'prepare-popup',payload:{recordingId,marker}},location.origin);
    }); } finally {clearInterval(timer);}
    popup.location.href=`${issuer}/popup`;
  }, {issuer,recordingId:session.recordingId});
  const popup = await popupPromise;
  await page.waitForFunction(() => window.observed.includes('popup-result'));
  await page.waitForTimeout(700);
  await page.evaluate(() => window.postMessage('show-extension-frame', location.origin));
  await page.locator('#other-extension-frame').waitFor();
  await page.waitForTimeout(600);
  await checkbox.click();
  await page.waitForFunction(() => document.body.textContent.includes('Browser recorder: stopped'));
  const state = await page.evaluate(async () => (await (await fetch('/api/certification/recording')).json()));
  assert.equal(state.enabled, false);
  assert.ok(state.browser.error === null || state.browser.error.includes('Chrome did not release the browser recorder debugger'),
    `Unexpected capture error: ${state.browser.error}`);
  const events = readFileSync(state.browser.files.traffic, "utf8").trim().split("\n").map(JSON.parse);
  const messages = readFileSync(state.browser.files.messages, "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(!readFileSync(state.browser.files.traffic,'utf8').includes('sandbox-exclusive'), 'Sandbox HTTP and message data must not enter production evidence');
  assert.ok(!peerEvidence.includes('issuer-private'), 'Production issuer data must not enter sandbox evidence');
  const manifest = JSON.parse(readFileSync(state.browser.files.manifest));
  const combinedHar = JSON.parse(readFileSync(state.browser.files.har));
  const popupHar = JSON.parse(readFileSync(state.browser.files.popupHar));
  const iframeHar = JSON.parse(readFileSync(state.browser.files.iframeHar));
  assert.equal(combinedHar.log.version, '1.2');
  assert.ok(popupHar.log.entries.some(entry => entry.request.url.endsWith('/payload')));
  assert.ok(iframeHar.log.entries.some(entry => entry.request.url.endsWith('/frame')));
  assert.ok(iframeHar.log.entries.some(entry => entry.request.url.endsWith('/frame') && entry.response.content.text?.includes('issuer-ready')),
    'The initial cross-origin iframe document body must survive HAR export');
  assert.ok(combinedHar.log.entries.some(entry => entry.response.content.text?.includes('issuer-private')));
  assert.ok(combinedHar.log.entries.some(entry => entry.request.headers.some(header => header.value.includes('synthetic-token'))));
  assert.ok(readFileSync(state.browser.files.browserText,'utf8').includes('postMessage'));
  const consoleEvent = events.find(event => event.method === 'Runtime.consoleAPICalled'
    && event.params.args.some(arg => arg.value === 'issuer-console-evidence'));
  assert.ok(consoleEvent, 'Missing iframe console log');
  assert.equal(consoleEvent.context.origin, issuer);
  assert.ok(consoleEvent.context.auxData.frameId);
  assert.ok(events.some(event => event.method === 'Runtime.exceptionThrown'
    && event.params.exceptionDetails.exception?.description.includes('issuer-exception-evidence')), 'Missing iframe exception');
  assert.ok(events.some(event => event.method === 'Runtime.consoleAPICalled'
    && event.params.args.some(arg => arg.value === 'popup-console-evidence')), 'Missing popup console log');
  assert.ok(events.some(event => event.method === 'Runtime.consoleAPICalled'
    && event.params.args.some(arg => arg.value === 'popup-initial-console-evidence')), 'Missing initial popup console log');
  assert.ok(messages.some(event=>event.data?.kind==='popup-initial-message'), 'Missing initial popup message');
  assert.equal(state.browser.incompleteRequests, combinedHar.log._incompleteRequests);
  assert.equal(manifest.browser.incompleteRequests, combinedHar.log._incompleteRequests);
  assert.deepEqual(manifest.browser.capabilities, { console: true, exceptions: true, startupProbe: true, popupBarrier: true });
  assert.deepEqual(manifest.browser.startupProbe, { http: true, console: true, messages: true });
  assert.equal(manifest.browser.extensionVersion, '1.3.1');
  assert.ok(events.some(event=>event.type==='popupPrepared'&&event.navigationHeld===true));
  assert.ok(popupHar.log.entries.some(entry=>entry.request.url===`${issuer}/popup`&&entry.response.content.text?.includes('popup-console-evidence')),
    'A prepared popup must retain its initial response body');
  if (state.browser.incompleteRequests) assert.ok(await page.getByRole('alert').filter({ hasText: 'HAR data is incomplete' }).count());
  const proof = (kind) => messages.find((message) => message.data?.kind === kind);
  for (const kind of ['app-to-vpp', 'vpp-to-app', 'callback-result', 'popup-result', 'port-to-app']) assert.ok(proof(kind), `Missing message ${kind}`);
  assert.equal(proof('app-to-vpp').documentURL, `${issuer}/frame`);
  assert.equal(proof('app-to-vpp').source.relation, 'parent');
  assert.equal(proof('mutation-proof').data.second, 'original');
  assert.deepEqual(proof('mutation-proof').data.self, {$ref:'$'});
  assert.deepEqual(proof('mutation-proof').data.big, {$type:'bigint',value:'123'});
  assert.equal(proof('mutation-proof').data.map.entries[0][1], 'value');
  assert.equal(proof('mutation-proof').data.blob.base64, Buffer.from('full-blob').toString('base64'));
  assert.equal(proof('vpp-to-app').data.full.length, 100000);
  assert.equal(proof('vpp-to-app').data.binary.base64, 'AP8B');
  assert.equal(proof('port-to-app').data.data.value, 'private-port');
  assert.ok(events.some((event) => event.type === 'responseBody' && event.body?.includes('issuer-private')));
  assert.ok(events.some((event) => event.type === 'responseBody' && event.url.endsWith('/frame')), 'Missing initial issuer document body');
  assert.ok(events.some((event) => event.type === 'responseBody' && event.url.endsWith('/popup'))
    || events.some((event) => event.type === 'gap' && event.url?.endsWith('/popup')), 'Missing popup body or explicit capture gap');
  assert.ok(events.some((event) => event.type === 'responseBody' && event.base64Encoded && event.body === 'AP8BgA=='));
  assert.ok(events.some((event) => event.method === 'Network.requestWillBeSent' && event.params.request.postData?.includes('issuer-private')));
  assert.ok(events.some((event) => event.method === 'Network.requestWillBeSentExtraInfo' && JSON.stringify(event.params.headers).includes('synthetic-token')));
  assert.ok(events.some((event) => event.method === 'Network.responseReceivedExtraInfo' && JSON.stringify(event.params.headers).includes('issuer-proof=synthetic')));
  assert.ok(events.some((event) => event.type === 'responseBody' && event.url.includes('/callback?transaction=synthetic')));
  assert.ok(events.some((event) => event.type === 'responseBody' && event.body?.includes('"request":"popup"')));
  assert.deepEqual(events.find((event)=>event.type==='ready').scope.excludedDemoOrigins,[peerOrigin]);
  assert.ok(manifest.gaps.some((gap) => gap.reason.includes('redirect')));
  assert.ok(manifest.gaps.some((gap) => gap.reason.includes('Unsupported structured message type: ImageData')));
  assert.ok(!events.some((event) => event.type === 'protocol' && event.params?.request?.url?.includes('/api/certification/recording')));
  for (const file of [state.file, ...Object.values(state.browser.files)]) assert.equal(statSync(file).mode & 0o777, 0o600);
  const count = statSync(state.browser.files.traffic).size;
  await popup.evaluate(() => fetch('/binary'));
  assert.equal(statSync(state.browser.files.traffic).size, count);
  await page.evaluate(() => document.getElementById('other-extension-frame')?.remove());
  const second = await page.evaluate(async () => (await fetch('/api/certification/recording', {method:'POST',headers:{'Content-Type':'application/json'},body:'{"enabled":true}'})).json());
  assert.notEqual(second.recordingId, state.recordingId);
  await command(page, 'start', second);
  await page.reload();
  for (let attempt = 0; attempt < 30; attempt++) {
    await page.evaluate(() => window.postMessage({kind:'after-reload', value:'still-recorded'}, location.origin));
    await page.waitForTimeout(200);
    if (readFileSync(second.browser.files.messages, 'utf8').includes('after-reload')) break;
  }
  assert.match(readFileSync(second.browser.files.messages, 'utf8'), /after-reload/);
  await popup.close();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/certification/recording')).json()).enabled), true);
  await page.goto('about:blank');
  await page.waitForTimeout(17000);
  const expired = await (await fetch(`${origin}/api/certification/recording`)).json();
  assert.equal(expired.enabled, true);
  assert.equal(expired.browser.state, 'stopped');
  await fetch(`${origin}/api/certification/recording`, {method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:'{"enabled":false}'});
  assert.ok(expired.browser.gaps > 0);
  const secondMessages = readFileSync(second.browser.files.messages, 'utf8');
  assert.match(secondMessages, /after-reload/);
  const artifact = join(directory, 'browser-recorder-test-result.json');
  writeFileSync(artifact, JSON.stringify({ directory, events: events.length, messages: messages.length, gaps: manifest.gaps }, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ events: events.length, messages: messages.length, gaps: manifest.gaps.length, evidence: directory }));
});
