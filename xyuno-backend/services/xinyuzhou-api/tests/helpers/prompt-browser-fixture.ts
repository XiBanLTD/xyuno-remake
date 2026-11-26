import { promptFixture } from './prompt-fixture.js';
const fixture=await promptFixture(18081,18082);
console.log(JSON.stringify({url:fixture.url,auth:fixture.management,scope:'isolated business-admin only',username:'root',password:'prompt-local-only',token:'prompt-local-root'}));
let closing=false;
async function close(){if(closing)return;closing=true;await fixture.close();process.exit(0);}
process.on('SIGINT',()=>void close());process.on('SIGTERM',()=>void close());
