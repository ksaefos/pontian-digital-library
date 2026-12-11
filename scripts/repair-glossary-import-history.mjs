import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const root=path.resolve(import.meta.dirname,'..');
const html=readFileSync(path.join(root,'admin.html'),'utf8');
const code=html.slice(html.indexOf('function norm(s){'),html.indexOf('function activeBook(){'))+
 html.slice(html.indexOf('function preserveReferences('),html.indexOf('function updateGlossaryReferences('));
const plain=value=>JSON.parse(JSON.stringify(value));
const hash=value=>createHash('sha256').update(value).digest('hex');
const authored=e=>({term:e.term,definition:e.definition,category:e.category,etymology:e.etymology||''});

// Reviewed import publications, in chronological order. Git supplies immutable
// before/after evidence; array position, UUID and definition length prove nothing.
export const IMPORT_REVISIONS=[
 {before:'cc616ed32896eafa1a1c2971f667fcb41f7f93a7',after:'643a16f98c7b2c1d4af0fcc1c1823b741417ac72'},
 {before:'83783db2b4af8004723565aa8772c721219c32f8',after:'b56749cc2572f6c1152bea73afc82c6ec6bd0727'}
];
export function readImportRevisions(){
 const read=ref=>JSON.parse(execFileSync('git',['show',ref+':library-data.json'],{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024}));
 return IMPORT_REVISIONS.map(refs=>({refs,before:read(refs.before),after:read(refs.after)}));
}
export function repair(input,events){
 const before=JSON.parse(input),after=structuredClone(before),ctx={state:{entries:[],books:[]},uid(){throw Error('Historical repair must never invent an ID');}};
 vm.createContext(ctx);vm.runInContext(code,ctx);ctx.state=after;
 const duplicateTerms=new Set(),latest=new Map(),roots=new Map(),evidence=[];
 for(const event of events){
  const previous=new Map(event.before.entries.map(e=>[String(e.id),e]));
  const knownTerms=new Set(event.before.entries.map(e=>ctx.norm(e.term))),batch=new Map();
  for(const entry of event.after.entries){
   const old=previous.get(String(entry.id)),key=ctx.norm(entry.term);
   let candidate;
   if(!old){
    if(!knownTerms.has(key))continue;
    duplicateTerms.add(key);candidate={entry,desired:authored(entry),reason:'new-definition-in-later-import',refs:event.refs};
   }else if(JSON.stringify(authored(old))!==JSON.stringify(authored(entry))){
    const left=String(old.etymology||''),right=String(entry.etymology||'');
    candidate={entry,desired:authored(entry),reason:'later-authored-update',refs:event.refs};
    if(left&&right.startsWith(left+' · ')){
     const tail=right.slice(left.length+3);
     assert.ok(tail.trim()&&!tail.includes(' · '),'Ambiguous appended chain: '+entry.term);
     assert.equal(old.term,entry.term);assert.equal(old.definition,entry.definition);
     candidate.desired.etymology=tail;candidate.reason='exact-old-prefix-and-new-chain';
     roots.set(String(entry.id),candidate);
    }else roots.delete(String(entry.id));
   }
   if(candidate){if(!batch.has(key))batch.set(key,[]);batch.get(key).push(candidate);evidence.push({id:entry.id,term:entry.term,reason:candidate.reason,revisions:event.refs});}
  }
  for(const [key,candidates] of batch)latest.set(key,candidates);
 }
 const originals=new Map(before.entries.map(e=>[String(e.id),e])),affected=new Set(),changes=[];
 const checkSource=candidate=>{
  const current=originals.get(String(candidate.entry.id));assert.ok(current,'Historical source ID is missing: '+candidate.entry.id);
  const now=authored(current),observed=authored(candidate.entry);
  assert.ok(JSON.stringify(now)===JSON.stringify(observed)||
   (JSON.stringify(now)===JSON.stringify(candidate.desired)&&(current.glossaryHistory||[]).some(version=>JSON.stringify(authored(version))===JSON.stringify(observed))),
  'Entry changed after the reviewed import: '+candidate.entry.term);
 };
 // Root-only corrections leave any independent pre-existing senses intact.
 for(const candidate of roots.values()){
  if(duplicateTerms.has(ctx.norm(candidate.entry.term)))continue;
  checkSource(candidate);const entry=after.entries.find(e=>String(e.id)===String(candidate.entry.id));
  if(entry.etymology===candidate.desired.etymology)continue;
  const history=[...(entry.glossaryHistory||[]),ctx.pdlGlossaryVersion(entry)];
  entry.glossaryHistory=[...new Map(history.map(v=>[JSON.stringify(v),v])).values()];
  changes.push({kind:'etymology',id:entry.id,term:entry.term,before:entry.etymology,after:candidate.desired.etymology,evidence:candidate.refs});
  entry.etymology=candidate.desired.etymology;affected.add(ctx.norm(entry.term));
 }
 const incoming=[];
 for(const key of duplicateTerms){
  const candidates=latest.get(key);assert.ok(candidates?.length,'Missing replacement evidence');
  for(const candidate of candidates){checkSource(candidate);incoming.push(candidate.desired);}
  const old=before.entries.filter(e=>ctx.norm(e.term)===key);
  affected.add(key);changes.push({kind:'definitions',term:candidates[0].entry.term,before:old.map(e=>({id:e.id,...authored(e)})),after:candidates.map(c=>c.desired),evidence:candidates.map(c=>c.refs)});
 }
 ctx.replaceImportedEntries(incoming);
 // Recompute citations for replaced meanings; root-only edits keep references exact.
 ctx.pdlIndexReferences(after.entries.filter(e=>duplicateTerms.has(ctx.norm(e.term))),after.books);
 after.entries=plain(after.entries);
 const represented=new Map();
 for(const entry of after.entries)for(const id of [entry.id,...(entry.mergedIds||[])]){
  assert.ok(!represented.has(String(id)),'Canonical/alias ID collision: '+id);represented.set(String(id),entry);
 }
 for(const old of before.entries){
  const fresh=represented.get(String(old.id));assert.ok(fresh,'Lost ID '+old.id);
  for(const alias of old.mergedIds||[])assert.ok(represented.has(String(alias)),'Lost old alias '+alias);
  if(!affected.has(ctx.norm(old.term)))assert.deepEqual(fresh,old,'Unrelated record changed: '+old.term);
  else if(JSON.stringify(authored(fresh))!==JSON.stringify(authored(old))||String(fresh.id)!==String(old.id))assert.ok(ctx.pdlCanRepresentReplacedEntry(fresh,old),'Lost archived editorial data: '+old.id);
  assert.ok(ctx.pdlHasGlossaryHistory(fresh,old),'Lost existing history '+old.id);
  const refs=new Set((fresh.references||[]).map(r=>r.bookId+'|'+r.chapterId));
  for(const ref of old.references||[])if(after.books.some(b=>b.id===ref.bookId&&b.chapters.some(c=>c.id===ref.chapterId)))assert.ok(refs.has(ref.bookId+'|'+ref.chapterId),'Lost valid citation '+old.id);
 }
 for(const entry of after.entries)for(const ref of entry.references||[])assert.ok(after.books.some(b=>b.id===ref.bookId&&b.chapters.some(c=>c.id===ref.chapterId)),'Orphan citation');
 const {entries:oldEntries,...oldOther}=before,{entries:newEntries,...newOther}=after;
 assert.deepEqual(newOther,oldOther,'Books, chapters or library metadata changed');
 for(const key of duplicateTerms){
  const actual=newEntries.filter(e=>ctx.norm(e.term)===key).map(authored),expected=latest.get(key).map(c=>c.desired);
  assert.deepEqual(actual,expected,'Older meanings/roots remain active');
 }
 const changed=newEntries.filter(e=>JSON.stringify(e)!==JSON.stringify(originals.get(String(e.id)))).length;
 const output=JSON.stringify(after,null,2)+'\n';
 return {output,report:{schema:1,inputSHA256:hash(input),outputSHA256:hash(output),reviewedRevisions:events.map(e=>e.refs),beforeEntries:oldEntries.length,afterEntries:newEntries.length,removedDuplicateRecords:oldEntries.length-newEntries.length,changedActiveRecords:changed,duplicateHeadwordsRepaired:duplicateTerms.size,rootOnlyRecordsRepaired:changes.filter(c=>c.kind==='etymology').length,checks:{booksAndLibraryMetadataUnchanged:true,unrelatedRecordsUnchanged:true,allIdsAndMetadataRepresented:true,oldEditorialVersionsArchived:true,validCitationsRetained:true,latestValuesMatchHistoricalEvidence:true},changes,evidence}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),get=flag=>{const at=args.indexOf(flag);return at<0?null:args[at+1];};
 const apply=args.includes('--apply'),inputPath=path.resolve(get('--input')||path.join(root,'library-data.json'));
 const backup=get('--backup')&&path.resolve(get('--backup')),reportPath=get('--report')&&path.resolve(get('--report'));
 if(apply)assert.ok(backup,'--apply requires an immutable --backup');
 assert.equal(new Set([inputPath,backup,reportPath].filter(Boolean)).size,[inputPath,backup,reportPath].filter(Boolean).length);
 const input=readFileSync(inputPath,'utf8'),events=readImportRevisions(),{output,report}=repair(input,events);
 assert.equal(repair(output,events).output,output,'Repair is not idempotent');report.checks.idempotent=true;
 if(apply){
  assert.ok(!existsSync(backup),'Backup already exists; choose a fresh path');writeFileSync(backup,input,{flag:'wx'});
  assert.equal(readFileSync(inputPath,'utf8'),input,'Input changed during repair');
  if(output!==input){const temporary=inputPath+'.import-repair.tmp';writeFileSync(temporary,output,{flag:'wx'});renameSync(temporary,inputPath);}
 }
 if(reportPath)writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
 const {changes,evidence,...summary}=report;console.log(JSON.stringify({mode:apply?'apply':'dry-run',...summary,backup:apply?backup:null,report:reportPath}));
}
