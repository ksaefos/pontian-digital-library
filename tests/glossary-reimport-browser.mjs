import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {chromium,firefox,webkit} from 'playwright';

const root=path.resolve(import.meta.dirname,'..'),engine=process.env.PDL_BROWSER||'chromium';
const server=createServer(async(req,res)=>{try{
 const name=path.resolve(root,'dist','.'+new URL(req.url,'http://localhost').pathname);
 if(!name.startsWith(path.join(root,'dist')+path.sep)||!(await stat(name)).isFile()){res.writeHead(404).end();return;}
 const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
 res.writeHead(200,{'Content-Type':types[path.extname(name)]||'application/octet-stream'});res.end(await readFile(name));
}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`,canonical=await readFile(path.join(root,'library-data.json'));
const oldBook={id:'old-book',title:'Επιμελούμενο βιβλίο',author:'Συγγραφέας',chapters:[{id:'old-chapter',title:'Κεφάλαιο 1',text:'εκρεμίγαν κι κ̆ι.'}]};
const otherBook={id:'other-book',title:'Άλλο βιβλίο',author:'Συγγραφέας',chapters:[{id:'other-chapter',title:'Κεφάλαιο 1',text:'εκρεμίγαν κ̆ι.'}]};
const entry=(id,definition,etymology)=>({id,term:'εκρεμίγαν',definition,etymology,category:'word',sources:[],references:[]});
let remote={format:'pontian-digital-library',version:1,books:[oldBook,otherBook],entries:[
 {...entry('stable','γκρεμίστηκαν','παλιά ρίζα'),privateNote:'keep'},
 {...entry('superseded','γκρεμίστηκαν, έπεσαν κάτω','άλλη παλιά ρίζα'),privateNote:'also keep'},
 {id:'pontic',term:'κ̆ι',definition:'ποντιακός τύπος',category:'word',sources:[],references:[]},
 {id:'plain',term:'κι',definition:'απλός τύπος',category:'word',sources:[],references:[]}
]},sha='import-fixture';
const publications=[],errors=[],prompts=[];let browser;
try{
 browser=await {chromium,firefox,webkit}[engine].launch({headless:true});
 const page=await browser.newPage({serviceWorkers:'block'});page.on('pageerror',e=>errors.push(String(e)));
 page.on('dialog',dialog=>{
  if(dialog.type()==='prompt'){
   if(dialog.message().includes('ΔΙΑΓΡΑΦΗ'))return dialog.accept('ΔΙΑΓΡΑΦΗ');
   const answer=prompts.shift();assert.notEqual(answer,undefined,'Unexpected prompt: '+dialog.message());return dialog.accept(answer);
  }
  return dialog.accept();
 });
 // Every production Worker request is intercepted, including writes.
 await page.route('https://*.workers.dev/**',async route=>{
  const req=route.request(),headers={'Access-Control-Allow-Origin':base,'Access-Control-Allow-Headers':'authorization,content-type','Access-Control-Allow-Methods':'GET, PUT, OPTIONS'};
  assert.equal(req.url(),'https://pontian-library-sync.ksaefos.workers.dev/api/library');
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  if(req.method()==='GET')return route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify({sha,data:remote})});
  assert.equal(req.method(),'PUT');const body=req.postDataJSON();assert.equal(body.sha,sha);
  remote=body.data;publications.push(body);sha='published-'+publications.length;
  return route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify({sha})});
 });
 await page.goto(base+'/admin.html');await page.locator('#pdlLoginDialog').waitFor({state:'visible'});
 await page.locator('#pdlWorkerNick').fill('ksaefos');await page.locator('#pdlPassword').fill('ci-test-only');await page.locator('#pdlLoginSubmit').click();
 await page.waitForFunction(()=>window.pdlStudioConnected?.()===true);await page.locator('#pdlLoginDialog').waitFor({state:'hidden'});
 const read=()=>page.evaluate(()=>structuredClone(state));
 const active=state=>state.entries.filter(e=>e.term==='εκρεμίγαν');
 const baseline=await read(),untouched=baseline.entries.find(e=>e.id==='pontic');
 const upload=(selector,name,text)=>page.locator(selector).setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(text)});
 async function publish(){
  const count=publications.length;await page.locator('aside button[data-view="publish"]').click();
  await page.locator('#pdlPublish').click();await page.waitForFunction(()=>document.getElementById('pdlStatus').textContent.includes('δημοσιεύτηκαν επιτυχώς'));
  assert.equal(publications.length,count+1);
 }
 const correctedBook='=== ΤΙΤΛΟΣ ===\nΕπιμελούμενο βιβλίο\n=== ΚΕΦΑΛΑΙΟ 1 ===\nΑφήγηση: εκρεμίγαν κι κ̆ι.\n\n=== ΓΛΩΣΣΑΡΙ ===\nεκρεμίγαν (νέαρίζα): νεότερη επιμελημένη ερμηνεία';
 await upload('#fileLexImport','Corrected_book.txt',correctedBook);
 await page.waitForFunction(()=>state.entries.find(e=>e.id==='stable')?.definition==='νεότερη επιμελημένη ερμηνεία');
 let current=await read(),fresh=active(current)[0];assert.equal(active(current).length,1);
 assert.equal(fresh.id,'stable');assert.equal(fresh.etymology,'νέαρίζα');assert.deepEqual(fresh.mergedIds,['superseded']);
 assert.equal(fresh.glossaryHistory.length,2);assert.equal(fresh.privateNote,'keep');
 assert.deepEqual(current.books,baseline.books,'Glossary-only repair from a complete book TXT must not create or alter books');
 assert.ok(!current.entries.some(e=>e.term==='Αφήγηση'),'Narrative with a colon must not enter the glossary');
 assert.deepEqual(current.entries.find(e=>e.id==='pontic'),untouched);
 assert.ok((await page.locator('#lexImportReport').textContent()).includes('1 ενημερωμένα λήμματα'));
 const snapshot=JSON.stringify(current.entries);await upload('#fileLexImport','Corrected_book.txt',correctedBook);
 await page.waitForFunction(()=>document.getElementById('lexImportReport').textContent.includes('0 ενημερωμένα λήμματα'));
 assert.equal(JSON.stringify((await read()).entries),snapshot);
 await page.locator('aside button[data-view="publish"]').click();
 await page.evaluate(()=>{state.entries.find(e=>e.id==='stable').glossaryHistory=[];});
 await page.locator('#pdlPublish').click();await page.waitForFunction(()=>document.getElementById('pdlStatus').textContent.includes('μη έγκυρη συγχώνευση superseded'));
 assert.equal(publications.length,0,'A replacement alias without its old meaning/root/metadata must block publication');
 await page.evaluate(entries=>{state.entries=JSON.parse(entries);},snapshot);await publish();
 assert.equal(active(publications[0].data).length,1);

 // Reproduce delete -> import the edited book -> publish through actual controls.
 await page.locator('aside button[data-view="books"]').click();
 await page.getByRole('button',{name:'Διαγραφή '+oldBook.title,exact:true}).click();
 assert.equal((await read()).books.some(b=>b.id==='old-book'),false);
 prompts.push(oldBook.title,oldBook.author);
 await upload('#fileImport','Song_7001.txt','εκρεμίγαν κι κ̆ι.\n\n=== ΓΛΩΣΣΑΡΙ ===\nεκρεμίγαν: τελική διόρθωση από το βιβλίο\nκι: νέα απλή ερμηνεία');
 await page.waitForFunction(()=>state.entries.find(e=>e.id==='stable')?.definition==='τελική διόρθωση από το βιβλίο');
 current=await read();fresh=active(current)[0];assert.equal(active(current).length,1);assert.equal(fresh.etymology,'');
 const replacement=current.books.find(b=>b.id!=='other-book');assert.ok(replacement&&replacement.id!=='old-book');
 assert.equal(replacement.chapters[0].text,'εκρεμίγαν κι κ̆ι.');
 assert.ok(fresh.references.some(r=>r.bookId==='other-book'));assert.ok(fresh.references.some(r=>r.bookId===replacement.id));
 assert.ok(!fresh.references.some(r=>r.bookId==='old-book'));assert.ok(fresh.glossaryHistory.some(e=>e.etymology==='νέαρίζα'));
 assert.equal(current.entries.find(e=>e.id==='pontic').definition,untouched.definition);
 assert.equal(current.entries.find(e=>e.id==='plain').definition,'νέα απλή ερμηνεία');
 await publish();assert.equal(active(publications[1].data)[0].etymology,'');
 assert.ok(publications[1].data.entries.every(e=>(e.references||[]).every(r=>publications[1].data.books.some(b=>b.id===r.bookId&&b.chapters.some(c=>c.id===r.chapterId)))));

 // Appending a chapter uses exactly the same latest-snapshot import policy.
 await page.locator('aside button[data-view="editor"]').click();
 await upload('#fileChapterImport','Song_7002.txt','εκρεμίγαν.\n\n=== ΓΛΩΣΣΑΡΙ ===\nεκρεμίγαν (τελευταίαρίζα): νεότερη διόρθωση από κεφάλαιο');
 await page.waitForFunction(()=>state.entries.find(e=>e.id==='stable')?.definition==='νεότερη διόρθωση από κεφάλαιο');
 current=await read();fresh=active(current)[0];assert.equal(active(current).length,1);assert.equal(fresh.etymology,'τελευταίαρίζα');
 assert.equal(current.books.find(b=>b.id===replacement.id).chapters.length,2);
 const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#backupQuick').click()]);
 const exported=JSON.parse(await readFile(await download.path(),'utf8'));
 assert.deepEqual(exported.data.entries,current.entries,'JSON backup must retain active new text plus every archived old version');
 await publish();
 // Even after a successful publication, dropping an older archived version is
 // an accidental loss and must still fail the next publication.
 await page.evaluate(()=>{state.entries.find(e=>e.id==='stable').glossaryHistory=[];});
 await page.locator('#pdlPublish').click();await page.waitForFunction(()=>document.getElementById('pdlStatus').textContent.includes('απώλεια ιστορικού λήμματος stable'));
 assert.equal(publications.length,3);assert.deepEqual(prompts,[]);assert.deepEqual(errors,[]);
 assert.ok((await readFile(path.join(root,'library-data.json'))).equals(canonical),'Canonical data must remain byte-identical');
 console.log(JSON.stringify({result:'PASS',engine,latestDefinitionsAndRootsOnly:true,deleteReimportPublish:true,allThreeTxtRoutes:true,immutableIdsAndAliases:true,protectedHistoryAndReferences:true,realJsonBackup:true,canonicalDataUnchanged:true,mockedPublications:3,productionWrites:0}));
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
