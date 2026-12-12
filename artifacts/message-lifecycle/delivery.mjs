// Failure inventory: failure-cases.md. Production UI + authenticated Runtime;
// synthetic runner receipts, no model process or paid API.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openChat, sleep } from "../browser.ts";

if (!process.argv[2]) throw Error("Pass a disposable output directory");
const output = resolve(process.argv[2]); mkdirSync(output, { recursive: true });
const build = readFileSync(".next/BUILD_ID", "utf8").trim();
const home = mkdtempSync(join(tmpdir(), "perry-delivery-ui-"));
const key = "synthetic-delivery-key", token = "synthetic-delivery-runner";
process.env.PERRY_HOME = home; process.env.DASHBOARD_KEY = key;
process.env.PERRY_CREDENTIAL_KEY = "61".repeat(32);
const report = { checks: {}, build, modelTurnsStarted: 0, homeRemoved: false };
const save = () => writeFileSync(join(output, "result.json"), JSON.stringify(report, null, 2) + "\n");
const check = (name, ok) => { report.checks[name] = Boolean(ok); save(); assert.ok(ok, name); };
const until = async (test, label, timeout = 20000) => { const end=Date.now()+timeout; while (!await test()) { if(Date.now()>end) throw Error(`Timed out: ${label}`); await sleep(80); } };
let runtime, database, server, browser;
try {
  const [{ Runtime }, { default: schema }, { modules }, { initializeCredentialEncryption }] = await Promise.all([
    import("../../server/runtime.ts"), import("../../convex/schema.ts"), import("../../server/modules.ts"), import("../../server/credential-encryption.ts"),
  ]);
  database = new DatabaseSync(join(home,"perry.sqlite")); initializeCredentialEncryption(database,home);
  runtime = new Runtime(database,schema,modules,{storageDir:join(home,"storage")}); await runtime.stop();
  runtime.store.insert("installation",{defaultEngine:"codex",onboarding:"skipped",claimedAt:Date.now(),createdAt:Date.now(),autoUpdate:false});
  runtime.store.insert("runners",{token,name:"Synthetic delivery runner",createdAt:Date.now(),lastSeenAt:Date.now(),engines:["codex","claude","grok"].map(kind=>({kind,installed:true,signedIn:true,auth:{},models:[],updatedAt:Date.now()}))});
  const seed = async () => (await runtime.call("dashboard:createChat",{key},{internal:true})).value;
  const chat = await seed(), heldChat = await seed();
  const heldRun = runtime.store.insert("runs",{conversationId:heldChat,prompt:"Held message",status:"running",startedAt:Date.now()});
  runtime.store.insert("codexTurns",{conversationId:heldChat,runId:heldRun,prompt:"Held message",instructions:"Synthetic wait",engine:"codex",status:"error",retrying:true,waiting:{until:Date.now()+3600000,why:"Synthetic provider reset"},createdAt:Date.now()});
  await runtime.stop(); database.close(); runtime=null;database=null;
  const probe=createServer(); await new Promise(done=>probe.listen(0,"127.0.0.1",done)); const port=probe.address().port; await new Promise(done=>probe.close(done));
  const base=`http://127.0.0.1:${port}`;
  server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-p",String(port),"-H","127.0.0.1"],{cwd:resolve("."),windowsHide:true,stdio:["ignore","pipe","pipe"],env:{...process.env,PERRY_PORT:String(port),PERRY_WAKE_DISABLED:"1",COMPOSIO_API_KEY:"",TELEGRAM_BOT_TOKEN:"",GROQ_API_KEY:"",GEMINI_API_KEY:""}});
  let log=""; for(const stream of [server.stdout,server.stderr]) stream.on("data",chunk=>{log=(log+chunk).slice(-12000);writeFileSync(join(output,"server.log"),log);});
  await until(async()=>{if(server.exitCode!==null)throw Error(log);return fetch(base).then(r=>r.ok,()=>false);},"production server");
  const call=async(path,args)=>{const response=await fetch(`${base}/api/backend/admin`,{method:"POST",headers:{"content-type":"application/json","x-perry-key":key,origin:base},body:JSON.stringify({path,args}),signal:AbortSignal.timeout(20000)}); const data=await response.json();if(!response.ok)throw Error(data.error??path);return data.value;};
  const messages=()=>call("dashboard:getChatMessages",{key,id:chat,paginationOpts:{cursor:null,numItems:50}});
  const prepare=async(text,queue=false,conversationId=chat)=>{const id=await call("codex:prepareTurn",{conversationId,prompt:text,queue});return {id,text,turn:await call("codex:preparation",{id})};};
  const enqueue=(entry,engine="codex")=>call("codex:enqueueTurn",{conversationId:entry.turn.conversationId,runId:entry.turn.runId,prompt:entry.text,instructions:"Synthetic delivery fixture",engine,policy:"steer",preparingId:entry.id});
  process.env.PERRY_E2E_BROWSER ??= process.platform==="win32"?"C:/Program Files/Google/Chrome/Application/chrome.exe":process.platform==="darwin"?"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome":"/usr/bin/google-chrome";
  browser=await openChat(base,key);
  const pageUntil=(expression,label=expression)=>until(()=>browser.evaluate(`Boolean(${expression})`).catch(error=>{if(/context|navigated|closed/.test(String(error)))return false;throw error;}),label);
  // Page code here is a function run with its arguments as values (Runtime.callFunctionOn), never a script built from them.
  const inPage=async(fn,...args)=>{
    const {result:global}=await browser.send("Runtime.evaluate",{expression:"globalThis"});
    const result=await browser.send("Runtime.callFunctionOn",{functionDeclaration:fn.toString(),objectId:global.objectId,arguments:args.map(value=>({value})),returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
    return result.result.value;
  };
  const inPageUntil=(label,fn,...args)=>until(()=>inPage(fn,...args).catch(error=>{if(/context|navigated|closed/.test(String(error)))return false;throw error;}),label);
  const row=text=>`Array.from(document.querySelectorAll('[data-role=user], [data-up-next] li')).find(el=>el.textContent.includes(${JSON.stringify(text)}))`;
  // A message says its stage under it, unless a reply is on its way for it: then that reply's working row says it (queued
  // long enough, as "Waiting for a free slot"), and once its engine has it ("sent") neither says anything.
  const stage=async(text,value)=>{await inPageUntil(`${text}: ${value}`,(words,want)=>{
    const el=Array.from(document.querySelectorAll('[data-role=user], [data-up-next] li')).find(item=>item.textContent.includes(words));
    if(!el)return false;
    const own=el.querySelector('[data-message-delivery]');
    if(own)return own.getAttribute('data-message-delivery')===want;
    const reply=document.querySelector('[data-reply-stage]')?.getAttribute('data-reply-stage');
    return want==="sent"?!reply:want==="queued"?reply==="queued"||reply==="waiting-for-slot":reply===want;
  },text,value);check(`${text}: ${value}`,true);};
  // A message sent into a running reply says nothing under it (#650): it sits where it was sent, above the reply's
  // continuation. "Placed" is where each row holding `text` stands against that live reply, and "unlabelled" that none says a stage.
  const placed=text=>inPage(words=>{
    const reply=document.querySelector('[data-role=assistant][data-thinking], [data-role=assistant][data-streaming]');
    return Array.from(document.querySelectorAll('[data-role=user]')).filter(el=>el.textContent.includes(words)).map(el=>!reply?"no-reply":reply.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_PRECEDING?"above":"below");
  },text);
  const unlabelled=text=>inPage(words=>Array.from(document.querySelectorAll('[data-role=user]')).filter(el=>el.textContent.includes(words)).every(el=>!el.querySelector('[data-message-delivery]')),text);
  const steerOf=async runId=>(await messages()).page.find(message=>message.runId===runId)?.steer?.status;
  // The server has the message as a steer in `status`, and the page no longer says "preparing" under it.
  const steered=async(entry,status)=>{await until(async()=>await steerOf(entry.turn.runId)===status,`${entry.text}: steer ${status}`);await inPageUntil(`${entry.text}: no stage label`,words=>Array.from(document.querySelectorAll('[data-role=user]')).some(el=>el.textContent.includes(words))&&Array.from(document.querySelectorAll('[data-role=user]')).filter(el=>el.textContent.includes(words)).every(el=>!el.querySelector('[data-message-delivery]')),entry.text);check(`${entry.text}: steer ${status}, no stage label`,true);};
  const go=async id=>{await browser.send("Page.navigate",{url:`${base}/chat/${id}`});await pageUntil("document.querySelector('#composer')&&document.readyState==='complete'");};
  const shot=async name=>writeFileSync(join(output,name),Buffer.from((await browser.send("Page.captureScreenshot",{format:"png",captureBeyondViewport:false})).data,"base64"));
  await go(chat);
  const initial=await prepare("Initial message"); await stage(initial.text,"preparing");
  const beforeId=(await messages()).page.find(message=>message.runId===initial.turn.runId).id;
  const initialTurn=await enqueue(initial);await stage(initial.text,"queued");
  check("real runner claims queued message",Boolean(await call("codex:claimTurn",{token,id:initialTurn})));
  await stage(initial.text,"starting");
  await call("codex:setCodexTurn",{token,id:initialTurn,codexTurnId:"synthetic-native-turn"}); await stage(initial.text,"sent");
  check("turn stage changes retain the same server message id",(await messages()).page.find(message=>message.runId===initial.turn.runId).id===beforeId);
  const follow=await prepare("Follow-up message");await stage(follow.text,"preparing");
  const steer=await enqueue(follow);await steered(follow,"pending");
  check("a follow-up sent into the reply sits above its continuation, with no label",JSON.stringify(await placed(follow.text))==='["above"]'&&await unlabelled(follow.text));
  await shot("desktop-follow-up-in-reply.png");
  await call("codex:ackSteer",{token,id:steer,applied:true});await steered(follow,"applied");
  check("a joined follow-up stays where it was sent, with no label",JSON.stringify(await placed(follow.text))==='["above"]'&&await unlabelled(follow.text));
  const duplicate=await prepare(follow.text);const duplicateSteer=await enqueue(duplicate);
  await pageUntil(`Array.from(document.querySelectorAll('[data-role=user]')).filter(el=>el.textContent.includes(${JSON.stringify(follow.text)})).length===2`);
  // Claude Code showed it read it only after the reply it was sent into: it goes below that reply, the first stays above.
  await call("codex:ackSteer",{token,id:duplicateSteer,applied:true,late:true});
  await inPageUntil("identical follow-up read late: below the reply",words=>{const reply=document.querySelector('[data-role=assistant][data-thinking], [data-role=assistant][data-streaming]');const rows=Array.from(document.querySelectorAll('[data-role=user]')).filter(el=>el.textContent.includes(words));return Boolean(reply)&&rows.length===2&&rows.some(el=>reply.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_PRECEDING)&&rows.some(el=>reply.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING);},follow.text);
  check("identical follow-ups keep independent places: one in the reply, one read after it",JSON.stringify(await placed(follow.text))==='["above","below"]'&&await unlabelled(follow.text));
  const fallback=await prepare("Fallback message"); const fallbackId=await enqueue(fallback);await steered(fallback,"pending");
  const fallbackMessageId=(await messages()).page.find(message=>message.runId===fallback.turn.runId).id;
  // An engine that cannot take it now: the message becomes its own next turn and says so like any queued message.
  await call("codex:ackSteer",{token,id:fallbackId,applied:false,error:"Synthetic engine busy"});await stage(fallback.text,"queued");
  check("fallback keeps one message and the same identity",(await messages()).page.filter(message=>message.runId===fallback.turn.runId).length===1&&(await messages()).page.find(message=>message.runId===fallback.turn.runId).id===fallbackMessageId);
  await browser.send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await pageUntil("innerWidth===390"); await shot("phone-delivery-queue.png");
  check("phone stage fits without horizontal overflow",await browser.evaluate("document.documentElement.scrollWidth<=innerWidth"));
  check("queue stage is visible without hover",await browser.evaluate(`(()=>{const status=${row(fallback.text)}.querySelector('[data-message-delivery]');const r=status.getBoundingClientRect();return getComputedStyle(status).opacity==='1'&&r.width>0;})()`));
  await call("codex:finishTurn",{token,id:initialTurn,response:"Synthetic completed reply"});
  // The message replied to says nothing under it already, so wait for the reply itself to land.
  await inPageUntil("Initial message: reply landed",words=>{const el=Array.from(document.querySelectorAll('[data-role=user]')).find(item=>item.textContent.includes(words));
    return Boolean(el)&&!el.querySelector('[data-message-delivery]')&&Array.from(document.querySelectorAll('[data-role=assistant]')).some(item=>item.textContent.includes('Synthetic completed reply'));},initial.text);
  check("saved history clears transient delivery labels",await browser.evaluate(`!${row(follow.text)}.querySelector('[data-message-delivery]')`));
  await go(heldChat);await stage("Held message","held");
  for(const engine of ["claude","grok"]){
    const other=await call("dashboard:createChat",{key});const entry=await prepare(`${engine} message`,false,other);const turn=await enqueue(entry,engine);
    await go(other);await stage(entry.text,"queued");await call("codex:claimTurn",{token,id:turn});await stage(entry.text,"starting");
    check(`${engine} uses its own engine label`,await inPage(name=>document.querySelector('[data-reply-stage]').textContent.includes(name),engine==="claude"?"Claude Code":"Grok"));
    if(engine==="grok")await call("codex:streamTurn",{token,id:turn,text:"Actual synthetic engine output without a startup marker"});
    else await call("codex:setCodexTurn",{token,id:turn,codexTurnId:`synthetic-${engine}-turn`});
    await stage(entry.text,"sent");
    await call("codex:finishTurn",{token,id:turn,stopped:true});
  }
  // In a chat of their own, so the message Retry sends leaves the main chat as the steps after these expect it.
  const rejectChat=await call("dashboard:createChat",{key});
  await go(rejectChat);
  // The actual send handler runs; only its transport is held, then rejected (until `pass` lets sends through).
  await browser.evaluate(`(()=>{const original=window.fetch;window.__deliveryTransport={};window.fetch=(url,options)=>{if(url==='/api/backend/call'&&!window.__deliveryTransport.pass&&JSON.parse(options?.body||'{}').path==='dashboard:sendChat')return new Promise(resolve=>{window.__deliveryTransport.release=()=>resolve(new Response(JSON.stringify({error:'Synthetic send rejected'}),{status:400,headers:{'content-type':'application/json'}}));});return original(url,options);};document.querySelector('#composer').focus();return true;})()`);
  // A rejected send stays in the chat as it was written, with Retry, Edit and Discard; nothing goes back silently.
  /** The failed row holding `text`, and what it says and offers. */
  const failedState=text=>inPage(words=>{
    const row=Array.from(document.querySelectorAll('[data-pending=failed]')).find(el=>el.textContent.includes(words));
    return row?{text:row.textContent,actions:Array.from(row.querySelectorAll('[data-unsent] button')).map(button=>button.textContent.trim())}:null;
  },text);
  const unsentAction=(text,label)=>inPage((words,action)=>{
    const row=Array.from(document.querySelectorAll('[data-pending=failed]')).find(el=>el.textContent.includes(words));
    Array.from(row.querySelectorAll('[data-unsent] button')).find(button=>button.textContent.trim()===action).click();
    return true;
  },text,label);
  const shown=text=>inPage(words=>Array.from(document.querySelectorAll('[data-role=user], [data-up-next] li')).filter(el=>el.textContent.includes(words)).length,text);
  const pendingWith=text=>inPage(words=>Array.from(document.querySelectorAll('[data-pending]')).some(el=>el.textContent.includes(words)),text);
  const composerHas=text=>inPage(words=>document.querySelector('#composer').textContent.includes(words),text);
  const sendRejected=async text=>{
    await inPage(()=>{document.querySelector('#composer').focus();return true;});
    await browser.send("Input.insertText",{text});
    // With a reply still going (the retried message is queued behind it), Send adds to that reply.
    await inPageUntil(`${text}: Send enabled`,()=>document.querySelector('button[aria-label="Send message"], button[aria-label="Send into the reply"]')?.disabled===false);
    await inPage(()=>{document.querySelector('button[aria-label="Send message"], button[aria-label="Send into the reply"]').click();return true;});
    await stage(text,"sending");
    await inPage(()=>{window.__deliveryTransport.release();return true;});
    await until(async()=>(await failedState(text))?.text.includes('Synthetic send rejected'),`${text}: kept as failed`);
  };
  await sendRejected("Transport message");
  const rejected=await failedState("Transport message");
  check("a rejected send stays in the chat with Retry, Edit and Discard",["Retry","Edit","Discard"].every(label=>rejected.actions.includes(label))&&!await composerHas("Transport message"));
  await shot("desktop-rejected-send.png");
  await inPage(()=>{window.__deliveryTransport.pass=true;return true;});
  await unsentAction("Transport message","Retry");
  await until(async()=>!await failedState("Transport message")&&!await pendingWith("Transport message"),"Transport message: sent on Retry");
  await sleep(1500);
  check("Retry sends the rejected message once",await shown("Transport message")===1);
  await inPage(()=>{window.__deliveryTransport.pass=false;return true;});
  await sendRejected("Discarded message");
  await unsentAction("Discarded message","Discard");
  await until(async()=>!await failedState("Discarded message")&&await inPage(()=>document.body.innerText.includes('Message discarded.')),"Discarded message: removed, with Undo");
  check("Discard removes the rejected message and offers Undo",await shown("Discarded message")===0&&await inPage(()=>Array.from(document.querySelectorAll('[data-sonner-toast] button')).some(button=>button.textContent.trim()==='Undo')));
  await sendRejected("Edited message");
  await unsentAction("Edited message","Edit");
  await until(async()=>await composerHas("Edited message")&&!await inPage(()=>Boolean(document.querySelector('[data-pending]'))),"Edited message: back in the composer");
  check("Edit puts the rejected words back in the composer and removes the row",true);
  await browser.send("Page.navigate",{url:`${base}/chat`});await pageUntil("document.querySelector('#composer')&&document.readyState==='complete'");
  await browser.evaluate(`(()=>{const original=window.fetch;window.fetch=(url,options)=>{if(url==='/api/backend/call'&&JSON.parse(options?.body||'{}').path==='dashboard:createChat')return new Promise(resolve=>{window.__releaseCreate=()=>resolve(new Response(JSON.stringify({error:'Synthetic create rejected'}),{status:400,headers:{'content-type':'application/json'}}));});return original(url,options);};document.querySelector('#composer').focus();return true;})()`);
  await browser.send("Input.insertText",{text:"New chat message"});await pageUntil("document.querySelector('button[aria-label=\"Send message\"]')?.disabled===false");await browser.evaluate("document.querySelector('button[aria-label=\"Send message\"]').click()");
  await stage("New chat message","sending");check("new-chat creation keeps the optimistic words visible",true);
  await browser.evaluate("window.__releaseCreate();true");
  await until(async()=>(await failedState("New chat message"))?.text.includes('Synthetic create rejected'),"New chat message: kept as failed");
  check("a rejected new chat keeps its message with the reason",true);
  await unsentAction("New chat message","Edit");
  await pageUntil("document.querySelector('#composer').textContent.includes('New chat message')&&!document.querySelector('[data-pending]')","New chat message: back in the composer");
  await go(chat);
  await browser.evaluate(`(()=>{const original=window.fetch;window.fetch=(url,options)=>{if(url==='/api/media')return new Promise((resolve,reject)=>{const abort=()=>reject(new DOMException('Aborted','AbortError'));if(options.signal.aborted)abort();else options.signal.addEventListener('abort',abort,{once:true});});return original(url,options);};const files=new DataTransfer();files.items.add(new File(['synthetic bytes'],'delivery.txt',{type:'text/plain'}));const picker=document.querySelector('input[type=file]');picker.files=files.files;picker.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#composer').focus();return true;})()`);
  for(const type of ["keyDown","keyUp"])await browser.send("Input.dispatchKeyEvent",{type,key:"a",code:"KeyA",windowsVirtualKeyCode:65,modifiers:2});
  await browser.send("Input.insertText",{text:"Upload message"});await pageUntil("document.querySelector('button[aria-label=\"Send message\"]')?.disabled===false");await browser.evaluate("document.querySelector('button[aria-label=\"Send message\"]').click()");
  await stage("Upload message","uploading");
  await prepare("Upload message\n\n<!-- attachments: synthetic-other-device-message -->");
  await pageUntil("Array.from(document.querySelectorAll('[data-role=user], [data-up-next] li')).filter(el=>el.textContent.includes('Upload message')).length===2");
  check("another device's identical message cannot consume the uploading bubble",await browser.evaluate("Boolean(document.querySelector('[data-pending] [data-message-delivery=uploading]'))"));
  await browser.evaluate("document.querySelector('button[aria-label=\"Stop the reply\"]').click()");
  await pageUntil("document.querySelector('#composer').textContent.includes('Upload message')&&!document.querySelector('[data-pending]')");
  check("cancelled upload restores files and removes its delivery marker",await browser.evaluate("document.body.innerText.includes('delivery.txt')&&!document.querySelector('[data-message-delivery=uploading]')"));
  check("production dashboard has no uncaught exceptions",browser.errors.length===0);
} catch(error) {report.error=String(error.stack??error);if(browser){report.page=await browser.evaluate("document.body.innerText.slice(-4000)").catch(()=>"unavailable");try{writeFileSync(join(output,"failure.png"),Buffer.from((await browser.send("Page.captureScreenshot",{format:"png"})).data,"base64"));}catch{}}}
finally {
  browser?.close();
  if(server?.pid&&server.exitCode===null){if(process.platform==="win32")spawnSync("taskkill",["/PID",String(server.pid),"/T","/F"],{windowsHide:true,stdio:"ignore"});else{server.kill();await new Promise(done=>server.once("exit",done));}}
  await runtime?.stop();database?.close();
  assert.ok(resolve(home).startsWith(resolve(tmpdir())+sep)&&home.includes("perry-delivery-ui-"));
  try{rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:500});}catch(error){report.cleanupError=String(error);}
  report.homeRemoved=!existsSync(home);report.passed=!report.error&&report.homeRemoved&&!report.cleanupError&&Object.values(report.checks).every(Boolean);save();
  console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;
}
