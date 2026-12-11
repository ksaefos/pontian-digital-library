import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {repair,readImportRevisions} from '../scripts/repair-glossary-import-history.mjs';

const row=(id,term,definition,etymology)=>({id,term,definition,category:'word',etymology,sources:[],references:[]});
const base={format:'pontian-digital-library',books:[{id:'book',title:'Βιβλίο',chapters:[{id:'chapter',text:'λέξη ρίζα κ̆ι τ͜σ.'}]}],entries:[
 row('root','ρίζα','μία έννοια','παλιά ρίζα'),row('independent','ρίζα','ανεξάρτητη σημασία','ανεξάρτητη ρίζα'),
 {...row('old','λέξη','παλιός ορισμός','παλιά αλυσίδα'),privateNote:'keep',references:[{bookId:'book',chapterId:'chapter'}]},
 row('pontic','κ̆ι','ποντιακό',''),row('tie','τ͜σ','υφέν','')
]};
const first=structuredClone(base);first.entries[0].etymology+=' · νεότερη ρίζα';
first.entries.push(row('new','λέξη','νεότερος ορισμός','νεότερη αλυσίδα'));
const last=structuredClone(first);last.entries[0].etymology+=' · τελική ρίζα';
last.entries.push(row('latest','λέξη','τελικός επιμελημένος ορισμός',''));
const events=[{refs:{before:'base',after:'first'},before:base,after:first},{refs:{before:'first',after:'last'},before:first,after:last}];
const original=JSON.stringify(last),{output,report}=repair(original,events),data=JSON.parse(output);
assert.equal(report.removedDuplicateRecords,2);assert.equal(report.rootOnlyRecordsRepaired,1);
assert.equal(data.entries.find(e=>e.id==='root').etymology,'τελική ρίζα');
assert.deepEqual(data.entries.find(e=>e.id==='independent'),last.entries[1],'Root repair must preserve independent pre-existing meanings');
assert.deepEqual(data.entries.find(e=>e.id==='pontic'),last.entries[3]);assert.deepEqual(data.entries.find(e=>e.id==='tie'),last.entries[4]);
const active=data.entries.filter(e=>e.term==='λέξη');assert.equal(active.length,1);
assert.equal(active[0].id,'latest');assert.equal(active[0].definition,'τελικός επιμελημένος ορισμός');assert.equal(active[0].etymology,'');
assert.deepEqual(new Set(active[0].mergedIds),new Set(['old','new']));
assert.ok(active[0].glossaryHistory.some(e=>e.id==='old'&&e.privateNote==='keep'&&e.etymology==='παλιά αλυσίδα'));
assert.ok(active[0].glossaryHistory.some(e=>e.id==='new'&&e.etymology==='νεότερη αλυσίδα'));
assert.deepEqual(active[0].references,[{bookId:'book',chapterId:'chapter'}]);assert.deepEqual(data.books,last.books);
assert.equal(repair(output,events).output,output,'A repeated repair must preserve bytes and history');
assert.equal(JSON.stringify(last),original,'Repair must not mutate supplied historical evidence');
const changed=structuredClone(last);changed.entries[0].etymology='μεταγενέστερη άσχετη διόρθωση';
assert.throws(()=>repair(JSON.stringify(changed),events),/changed after the reviewed import/);
const ambiguous=structuredClone(first);ambiguous.entries[0].etymology='παλιά ρίζα · αλυσίδα Α · αλυσίδα Β';
assert.throws(()=>repair(JSON.stringify(ambiguous),[{refs:{},before:base,after:ambiguous}]),/Ambiguous appended chain/,'Never guess where an authored chain ends');

// Test the real reviewed corpus, without assuming the canonical file is still
// uncorrected after this one-shot migration has been committed.
const revisions=readImportRevisions(),real=JSON.stringify(revisions.at(-1).after,null,2)+'\n';
const actual=repair(real,revisions);assert.equal(actual.report.beforeEntries,6940);assert.equal(actual.report.afterEntries,6877);
assert.equal(actual.report.duplicateHeadwordsRepaired,63);assert.equal(actual.report.rootOnlyRecordsRepaired,161);
const corrected=JSON.parse(actual.output),roots=new Map(corrected.entries.map(e=>[e.term,e.etymology]));
assert.equal(roots.get('ὰμα'),'τουρκ./αραβ. ama < أَمَّا (ʾammā)');
assert.equal(roots.get('βέτρον'),'ρωσ. ведро (vedró) < πρωτοσλαβ. *vědro');
assert.equal(corrected.entries.filter(e=>e.term==='εκρεμίγαν').length,1);
assert.equal(corrected.entries.find(e=>e.term==='εκρεμίγαν').definition,'γκρεμίστηκαν, έπεσαν κάτω');
assert.equal(repair(actual.output,revisions).output,actual.output);
const folder=mkdtempSync(path.join(tmpdir(),'pdl-history-repair-'));
try{
 const input=path.join(folder,'input.json'),backup=path.join(folder,'backup.json'),audit=path.join(folder,'audit.json');writeFileSync(input,real);
 const run=(...args)=>spawnSync(process.execPath,['scripts/repair-glossary-import-history.mjs','--input',input,...args],{encoding:'utf8'});
 assert.equal(run('--report',audit).status,0);assert.equal(readFileSync(input,'utf8'),real);assert.equal(existsSync(backup),false);
 assert.notEqual(run('--apply').status,0,'Writing requires an immutable backup');
 assert.equal(run('--apply','--backup',backup).status,0);assert.equal(readFileSync(backup,'utf8'),real);assert.equal(readFileSync(input,'utf8'),actual.output);
 assert.notEqual(run('--apply','--backup',backup).status,0,'An existing backup must never be overwritten');
}finally{rmSync(folder,{recursive:true,force:true});}
console.log('PASS history-backed glossary repair: exact appended-chain recovery, latest authored definitions, independent senses, all IDs/metadata/citations archived, protected preconditions, real corpus 6940 → 6877, mandatory backup, dry run and idempotence');
