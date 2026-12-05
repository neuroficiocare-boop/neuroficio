import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const compile = s => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const url = s => `data:text/javascript;base64,${Buffer.from(s).toString('base64')}`;
globalThis.__careActivityValidation = await import(url(compile(await readFile(new URL('../src/lib/portal/validation.ts', import.meta.url),'utf8'))));
const source = compile(await readFile(new URL('../src/lib/portal/care-activities.ts', import.meta.url),'utf8')).replace(/import \{([^}]+)\} from [^;]+;/g, (_, names) => `const {${names}} = globalThis.__careActivityValidation;`);
const { careActivities } = await import(url(source));
function fields(rows) { const f = new FormData(); for (const [title, instruction] of rows) { f.append('activity_title', title); f.append('activity_instruction', instruction); } return f; }
test('Care activities save as separate fields without delimiter syntax', () => {
 assert.deepEqual(careActivities(fields([[' Agreed activity ', ' Instructions entered by the clinician\nSecond line | additional detail ']])), [{ title:'Agreed activity', instruction:'Instructions entered by the clinician\nSecond line | additional detail' }]);
});
test('Each activity retains its own title and instructions after rows are removed', () => {
 assert.deepEqual(careActivities(fields([['First','First instructions'],['Third','Third instructions']])), [{title:'First',instruction:'First instructions'},{title:'Third',instruction:'Third instructions'}]);
});
test('Incomplete activities identify the field that needs attention', () => {
 assert.throws(() => careActivities(fields([['Title',''] ])), /Activity 1 instructions/);
 assert.throws(() => careActivities(fields([['','Instructions'] ])), /Activity 1 title/);
 const f=fields([['Title','Instructions']]);f.append('activity_title','Missing instructions'); assert.throws(()=>careActivities(f), /each with a title and instructions/);
});
test('Activity count and field lengths match server limits', () => {
 assert.throws(()=>careActivities(fields([])), /between 1 and 12/);
 assert.equal(careActivities(fields(Array.from({length:12},()=>['Title','Instructions']))).length,12);
 assert.throws(()=>careActivities(fields(Array.from({length:13},()=>['Title','Instructions']))), /between 1 and 12/);
 assert.throws(()=>careActivities(fields([['t'.repeat(151),'Instructions']])), /Activity 1 title/);
 assert.throws(()=>careActivities(fields([['Title','i'.repeat(1001)]])), /Activity 1 instructions/);
});
