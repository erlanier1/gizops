const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
let saved, sent, duplicate = false, emailFailure = false, missing = false;
const business = {business_name:'ACIRE Innovations Inc',contact_email:'owner@example.com',lead_notification_email:'info@acireinnovationsinc.com'};
const client = {from(table){
  const query = {select(){return query;},eq(){return query;},gte(){return query;},limit(){return Promise.resolve({data:duplicate?[{id:'existing',message:'Please help with my website.'}]:[]});},
    insert(lead){saved=lead;return query;},single:async()=> table==='accounts'?{data:missing?null:{id:'acire-id',is_active:true,business_profiles:[business]}}:{data:{id:'lead-id',created_at:'2026-12-07'}},
    then(resolve,reject){return Promise.resolve({count:0}).then(resolve,reject);}};
  return query;
}};
class Resend { constructor(){this.emails={send:async payload=>{sent=payload;return {error:emailFailure?{message:'Unavailable'}:null};}};} }
const mod={exports:{}};
const source=ts.transpileModule(fs.readFileSync('app/api/contact-leads/route.js','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
new Function('require','module','exports',source)(name=>name==='resend'?{Resend}:name==='@/lib/supabase-admin'?{supabaseAdmin:client}:require(name),mod,mod.exports);
process.env.RESEND_API_KEY='test-only'; process.env.CONTACT_FROM_EMAIL='notifications@example.com';
function request(overrides={}) {return new Request('https://www.gizops.com/api/contact-leads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({accountSlug:'acire-innovations-inc',contactName:'Test visitor',email:'visitor@example.com',message:'Please help with my website.',source:'website',form_started_at:Date.now()-5000,...overrides})});}
async function main(){
 let response=await mod.exports.POST(request({lead_notification_email:'attacker@example.com'})); let result=await response.json();
 assert.equal(response.status,200);assert.equal(result.emailNotification.sent,true);assert.equal(saved.account_id,'acire-id');assert.equal(saved.source,'website');assert.equal(sent.to,'info@acireinnovationsinc.com');assert.equal(sent.replyTo,'visitor@example.com');
 delete process.env.CONTACT_FROM_EMAIL;await mod.exports.POST(request());assert.equal(sent.from,'GizOps <notifications@updates.gizops.com>');
 business.invoice_from_email='billing@example.com';await mod.exports.POST(request());assert.equal(sent.from,'billing@example.com');delete business.invoice_from_email;
 saved=null;sent=null;duplicate=true;response=await mod.exports.POST(request());assert.equal((await response.json()).duplicate,true);assert.equal(saved,null);assert.equal(sent,null);
 duplicate=false;emailFailure=true;result=await(await mod.exports.POST(request())).json();assert.equal(result.success,true);assert.equal(result.emailNotification.sent,false);assert.ok(saved);
 saved=null;emailFailure=false;response=await mod.exports.POST(request({email:'invalid'}));assert.equal(response.status,400);assert.equal(saved,null);
 response=await mod.exports.POST(request({fax_number:'spam'}));assert.equal((await response.json()).filtered,true);assert.equal(saved,null);
 missing=true;response=await mod.exports.POST(request());assert.equal(response.status,404);assert.equal(saved,null);
 assert.equal((await mod.exports.OPTIONS()).headers.get('Access-Control-Allow-Origin'),'*');
 console.log('PASS: ACIRE contact capture, dedicated recipient, visitor reply-to, no client recipient override, duplicate suppression, retained lead on email failure, validation, honeypot, unknown account and CORS. No network or real email.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
