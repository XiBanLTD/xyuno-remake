import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
const source=fileURLToPath(new URL('../../../src/',import.meta.url));
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(join(dir,entry.name)):entry.name.endsWith('.ts')?[join(dir,entry.name)]:[]);}
test('migrated API and business enforce framework and data boundaries',()=>{
 const violations=[];
 for(const layer of ['api','business'])for(const file of files(join(source,layer))){
  const body=readFileSync(file,'utf8'),name=relative(source,file),ast=ts.createSourceFile(file,body,ts.ScriptTarget.Latest,true);
  if(/@ts-(ignore|nocheck)/.test(body))violations.push(name+': disabled type checking');
  function visit(node){
   if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)){
    const spec=node.moduleSpecifier.text;
    const forbidden=layer==='business'?/^(express|pg|drizzle-orm)(\/|$)|(^|\/)(backend|data|runtime|api|infrastructure)(\/|$)/:/^(pg|drizzle-orm)(\/|$)|(^|\/)(data|runtime)(\/|$)/;
    if(forbidden.test(spec))violations.push(name+': '+spec);
   }
   if(node.kind===ts.SyntaxKind.AnyKeyword)violations.push(name+': explicit any');
   if(layer==='business'&&ts.isIdentifier(node)&&['URLSearchParams','IncomingMessage','ServerResponse'].includes(node.text))violations.push(name+': transport type '+node.text);
   if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='query')violations.push(name+': direct database execution');
   ts.forEachChild(node,visit);
  }
  visit(ast);
 }
 assert.deepEqual(violations,[]);
});

test('production source is typed and independent of legacy executable modules; compatibility files only re-export',()=>{
 const violations=[];
 for(const file of files(source)){
  const name=relative(source,file),body=readFileSync(file,'utf8'),ast=ts.createSourceFile(file,body,ts.ScriptTarget.Latest,true);
  if(/@ts-(ignore|nocheck)/.test(body))violations.push(name+': disabled checking');
  function visit(node){
   if(node.kind===ts.SyntaxKind.AnyKeyword)violations.push(name+': explicit any');
   const spec=(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))?node.moduleSpecifier:ts.isImportTypeNode(node)&&ts.isLiteralTypeNode(node.argument)?node.argument.literal:ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword?node.arguments[0]:undefined;
   if(spec&&ts.isStringLiteral(spec)){
    if(/(?:backend|compat)\/.*\.mjs$/.test(spec.text))violations.push(name+': executable legacy dependency '+spec.text);
    if(name.startsWith('data/')&&/(?:api|runtime|infrastructure)\//.test(spec.text))violations.push(name+': reverse layer import '+spec.text);
    if(name.startsWith('data/')&&/business\//.test(spec.text)&&!spec.text.includes('business/ports/'))violations.push(name+': concrete business dependency '+spec.text);
   }
   ts.forEachChild(node,visit);
  }
  visit(ast);
 }
 const root=fileURLToPath(new URL('../../../',import.meta.url));
 function wrappers(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){const file=join(dir,entry.name);if(entry.isDirectory())wrappers(file);else if(file.endsWith('.mjs')&&!file.endsWith('.test.mjs')){const ast=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);if(ast.statements.some(node=>!ts.isExportDeclaration(node)||!node.moduleSpecifier))violations.push(relative(root,file)+': legacy executable implementation');}}}
 wrappers(join(root,'backend'));wrappers(join(root,'compat'));
 const config=JSON.parse(readFileSync(join(root,'tsconfig.production.json'),'utf8'));
 assert.equal(config.compilerOptions.allowJs,false);
 assert.deepEqual(violations,[]);
});
