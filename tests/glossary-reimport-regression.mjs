import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../admin.html',import.meta.url),'utf8');
const core=html.slice(html.indexOf('function norm(s){'),html.indexOf('function activeBook(){'));
const references=html.slice(html.indexOf('function preserveReferences('),html.indexOf('function updateGlossaryReferences('));
let serial=0;
const ctx={state:{entries:[]},uid:()=>`new-${++serial}`};vm.createContext(ctx);
vm.runInContext(core+references,ctx);
const plain=value=>JSON.parse(JSON.stringify(value));
const row=(id,term,definition,etymology='')=>({id,term,definition,etymology,category:'word',sources:[],references:[]});
const original=[
 {...row('stable','εκρεμίγαν','γκρεμίστηκαν','παλιά ρίζα'),references:[{bookId:'other',chapterId:'keep'}],privateNote:'keep',mergedIds:['older-id']},
 {...row('duplicate','εκρεμίγαν','γκρεμίστηκαν, έπεσαν κάτω','άλλη παλιά ρίζα'),privateNote:'other note'},
 row('untouched','κ̆ι','με ποντιακό σημείο'),row('plain','κι','χωρίς σημείο'),row('tie','τ͜σ','με υφέν'),row('no-tie','τσ','χωρίς υφέν')
];
ctx.state.entries=structuredClone(original);
const incoming=[{term:'εκρεμίγαν',definition:'νέα επιμελημένη ερμηνεία',category:'word',etymology:'νέα ρίζα',references:[{bookId:'new',chapterId:'chapter'}]}];
const input=JSON.stringify(incoming);
const result=ctx.replaceImportedEntries(incoming);
assert.equal(result.updated,1);assert.equal(result.added,0);
const current=plain(ctx.state.entries),fresh=current[0];
assert.equal(current.length,5,'All older senses of the imported exact headword must leave the active glossary');
assert.equal(fresh.id,'stable');assert.equal(fresh.definition,incoming[0].definition);assert.equal(fresh.etymology,'νέα ρίζα');
assert.equal(fresh.privateNote,'keep');assert.deepEqual(fresh.mergedIds,['older-id','duplicate']);
assert.deepEqual(fresh.references,[...original[0].references,...incoming[0].references]);
assert.deepEqual(current.slice(1),original.slice(2),'Other headwords and Pontic distinctions must remain unchanged');
assert.equal(fresh.glossaryHistory.length,2);
for(const old of original.slice(0,2))assert.ok(ctx.pdlCanRepresentReplacedEntry(fresh,old),'An intact previous version must authorize its explicit replacement');
assert.equal(ctx.pdlCanRepresentReplacedEntry(fresh,original[2]),false,'An unrelated headword must never pass the replacement guard');
for(const bad of [{...fresh,glossaryHistory:[]},{...fresh,mergedIds:[]},{...fresh,term:'άλλο'}])assert.equal(ctx.pdlCanRepresentReplacedEntry(bad,original[1]),false);
const damaged=structuredClone(fresh);damaged.glossaryHistory[1].privateNote='lost';assert.equal(ctx.pdlCanRepresentReplacedEntry(damaged,original[1]),false,'Private metadata cannot disappear through replacement');
assert.equal(JSON.stringify(incoming),input,'The TXT parse result must not be mutated');
const snapshot=JSON.stringify(ctx.state.entries);ctx.replaceImportedEntries(incoming);
assert.equal(JSON.stringify(ctx.state.entries),snapshot,'Repeated import must preserve IDs, order and history byte-for-byte');

// A newer missing root intentionally clears the active field, with the full old
// chain recoverable in the JSON backup rather than appended to the new meaning.
ctx.replaceImportedEntries([{term:'εκρεμίγαν',definition:'τελικός ορισμός',category:'word'}]);
const cleared=plain(ctx.state.entries[0]);assert.equal(cleared.etymology,'');
assert.ok(ctx.pdlCanRepresentReplacedEntry(cleared,fresh));
assert.ok(ctx.pdlHasGlossaryHistory(cleared,fresh));
assert.ok(cleared.glossaryHistory.some(v=>v.etymology==='νέα ρίζα'));
assert.equal(ctx.pdlHasGlossaryHistory({...cleared,glossaryHistory:[]},fresh),false);

// Multiple senses explicitly supplied together survive; older interpretations
// do not come back during a later refresh or a repeated import.
const senses=[{term:'εκρεμίγαν',definition:'πρώτη νέα σημασία'},{term:'εκρεμίγαν',definition:'δεύτερη νέα σημασία'}];
ctx.replaceImportedEntries(senses);const several=plain(ctx.state.entries);
assert.deepEqual(several.filter(e=>e.term==='εκρεμίγαν').map(e=>e.definition),senses.map(e=>e.definition));
assert.equal(several[0].id,'stable');assert.equal(new Set(several.map(e=>e.id)).size,several.length);
const multiple=JSON.stringify(several);ctx.replaceImportedEntries(senses);assert.equal(JSON.stringify(ctx.state.entries),multiple);
ctx.state.entries=plain(ctx.pdlConsolidateEntries(ctx.state.entries));assert.equal(JSON.stringify(ctx.state.entries),multiple,'Conservative loading must preserve replacement history and active meanings');
ctx.replaceImportedEntries([{term:'εκρεμίγαν',definition:'μόνο αυτή'}]);
assert.equal(ctx.state.entries.filter(e=>e.term==='εκρεμίγαν').length,1);
assert.ok(ctx.state.entries[0].mergedIds.includes(several[1].id),'Removed sense IDs remain archived aliases');
assert.ok(ctx.pdlCanRepresentReplacedEntry(ctx.state.entries[0],several[1]));

// Repeated lines of one sense select the last supplied root; separate headwords
// are matched by exact NFC spelling, never by accent-stripped search keys.
ctx.state.entries=[row('nfc','ἄμα','παλιά'),...structuredClone(original.slice(2))];
ctx.replaceImportedEntries([{term:'ἄμα'.normalize('NFD'),definition:'καινούργια',etymology:'πρώτη'},{term:'ἄμα',definition:'καινούργια',etymology:'τελευταία'},{term:'κι',definition:'νέο απλό'},{term:'τσ',definition:'νέο χωρίς υφέν'}]);
const unicode=plain(ctx.state.entries);assert.equal(unicode.find(e=>e.id==='nfc').etymology,'τελευταία');
assert.deepEqual(unicode.find(e=>e.id==='untouched'),original[2]);assert.deepEqual(unicode.find(e=>e.id==='tie'),original[4]);
const safe=JSON.stringify(ctx.state.entries);
assert.throws(()=>ctx.replaceImportedEntries([{term:'κι',definition:'δεν θα αποθηκευτεί'},{term:'άκυρο (',definition:'σφάλμα'}]));
assert.equal(JSON.stringify(ctx.state.entries),safe,'A failed import must not partially replace the glossary');
ctx.replaceImportedEntries([{term:'',definition:'κενό'},{term:'κι',definition:''}]);assert.equal(JSON.stringify(ctx.state.entries),safe);

// Manual creation remains additive, and load-time consolidation must not guess
// which legacy sense is newer from array order, UUID, or text length.
ctx.state.entries=[row('one','λέξη','παλιά σημασία')];ctx.mergeEntries([{term:'λέξη',definition:'σκόπιμη άλλη σημασία'}]);
assert.equal(ctx.state.entries.length,2);
const manual=plain(ctx.pdlConsolidateEntries(ctx.state.entries));assert.equal(manual.length,2);
console.log('PASS latest TXT glossary snapshot: replacement, archived meanings/roots/metadata, stable IDs and aliases, protected citations, no recency guesses, atomicity, idempotence, explicit new senses and Pontic/NFC boundaries');
