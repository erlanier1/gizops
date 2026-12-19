// Isolated regression suite exercising the actual ES modules; no emails or
// database writes. Node 20+ supports SourceTextModule with this flag.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
if (!vm.SourceTextModule) {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', __filename], { stdio: 'inherit' });
  process.exit(child.status ?? 1);
}

const business = { business_name: 'ACIRE Innovations Inc', contact_email: 'owner@example.com', lead_notification_email: 'info@acireinnovationsinc.com' };
const accounts = {
  'acire-innovations-inc': { id: 'acire-id', is_active: true, business_profiles: [business] },
  'zigs-kitchen': { id: 'zigs-id', is_active: true, business_profiles: [{ business_name: "Zig's Kitchen", contact_email: 'zigs@example.com' }] },
};
let saved, sent, queries, emailFailure, missing, emailCount, ipCount, rateError, duplicate, duplicateError, campaignMatch, providerDuplicate, verification, verificationError;
const client = { from(table) {
  const filters = {};
  let selection, countRequest, pending;
  const query = {
    select(fields, options) { selection = fields; countRequest = options?.count === 'exact'; return query; },
    eq(key, value) { filters[key] = value; return query; },
    gte(key, value) { filters[key + ':gte'] = value; return query; },
    contains(key, value) { filters[key] = value; return query; },
    insert(lead) { pending = lead; return query; },
    async single() {
      if (table === 'accounts') return { data: missing ? null : accounts[filters.slug] };
      saved.push(pending); return { data: { id: 'lead-id', created_at: '2026-12-17' } };
    },
    async maybeSingle() { return { data: providerDuplicate ? { id: 'existing' } : null }; },
    async limit() {
      queries.push({ filters: {...filters}, selection });
      if (selection === 'id, created_at, message') return duplicateError ? { error: { message: 'offline' } } :
        { data: duplicate ? [{ id: 'existing', message: duplicate }] : [] };
      if (filters.status === 'spam') return { data: campaignMatch && filters.account_id === 'zigs-id' ? [{ id: 'prior-spam' }] : [] };
      throw new Error('Unexpected limit query');
    },
    then(resolve, reject) {
      queries.push({ filters: {...filters}, selection });
      assert.ok(countRequest, 'expected rate limit count');
      return Promise.resolve(rateError ? { error: { message: 'offline' } } : {
        count: filters.email ? emailCount : ipCount,
      }).then(resolve, reject);
    },
  };
  return query;
}};
class Resend {
  constructor() {
    this.emails = { send: async payload => { sent.push(payload); return { error: emailFailure ? { message: 'Unavailable' } : null }; }};
  }
}
const actualFetch = global.fetch;
global.fetch = async (url, options) => {
  assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(options.method, 'POST');
  assert.equal(JSON.parse(options.body).secret, 'test-secret');
  if (verificationError) throw new Error('offline');
  return new Response(JSON.stringify(verification), {headers:{'Content-Type':'application/json'}});
};

async function loadRoute() {
  function synthetic(values) {
    return new vm.SyntheticModule(Object.keys(values), function() {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    });
  }
  const modules = {
    resend: synthetic({ Resend }),
    '@/lib/supabase-admin': synthetic({ supabaseAdmin: client }),
    'node:crypto': synthetic(require('node:crypto')),
    'node:net': synthetic(require('node:net')),
    '@/lib/lead-screening': new vm.SourceTextModule(fs.readFileSync('lib/lead-screening.js', 'utf8')),
  };
  const route = new vm.SourceTextModule(fs.readFileSync('app/api/contact-leads/route.js', 'utf8'));
  await route.link(async specifier => {
    assert.ok(modules[specifier], 'Unexpected import: ' + specifier);
    return modules[specifier];
  });
  await route.evaluate();
  return route.namespace;
}
const base = { accountSlug: 'acire-innovations-inc', contactName: 'Test visitor', email: 'visitor@example.com', message: 'Please help with my website.', source: 'website', form_started_at: Date.now()-5000 };
const catering = { accountSlug: 'zigs-kitchen', event_type: 'Birthday Party', guest_count: '50–100', service_style: 'Full On-Site Service' };
function request(overrides = {}, options = {}) {
  return new Request('https://www.gizops.com/api/contact-leads' + (options.query || ''), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...options.headers },
    body: options.body ?? JSON.stringify({ ...base, ...overrides }),
  });
}
function reset() {
  saved=[]; sent=[]; queries=[]; emailFailure=false; missing=false;
  emailCount=0; ipCount=0; rateError=false; duplicate=null; duplicateError=false; campaignMatch=false; providerDuplicate=false;
  verification={success:true, hostname:'zigskitchen.com', action:'contact_lead'}; verificationError=false;
  for (const key of ['LEAD_WEBHOOK_SECRET','LEAD_TURNSTILE_SECRET','LEAD_TURNSTILE_HOSTS','VERCEL','LEAD_SPAM_SALT']) delete process.env[key];
  process.env.RESEND_API_KEY='test-only'; process.env.CONTACT_FROM_EMAIL='notifications@example.com';
}
async function main() {
  const route = await loadRoute();
  let count=0;
  async function test(name, fn) { reset(); await fn(); count++; console.log('PASS:',name); }
  async function post(overrides, options) { const response = await route.POST(request(overrides, options)); return { status:response.status, data:await response.json() }; }
  function active() { assert.equal(saved.length,1); assert.equal(saved[0].status,'new'); assert.equal(sent.length,1); }
  function spam(reason) { assert.equal(saved.length,1); assert.equal(saved[0].status,'spam'); assert.ok(saved[0].metadata.spam_shield.reasons.includes(reason)); assert.equal(sent.length,0); }
  function rejected(result, code) { assert.equal(result.status,code); assert.equal(saved.length,0); assert.equal(sent.length,0); }

  await test('ACIRE contact capture and no client recipient override', async()=>{
    const result=await post({lead_notification_email:'attacker@example.com'}); assert.equal(result.data.emailNotification.sent,true); active();
    assert.equal(saved[0].account_id,'acire-id'); assert.equal(saved[0].source,'website'); assert.equal(sent[0].to,business.lead_notification_email); assert.equal(sent[0].replyTo,base.email);
  });
  await test('default and business sender fallback',async()=>{
    delete process.env.CONTACT_FROM_EMAIL; await post(); assert.equal(sent[0].from,'GizOps <notifications@updates.gizops.com>');
    business.invoice_from_email='billing@example.com'; await post(); assert.equal(sent[1].from,'billing@example.com'); delete business.invoice_from_email;
  });
  await test('duplicate and email outage retain intended behavior',async()=>{
    duplicate=base.message; const r=await post(); assert.equal(r.data.duplicate,true); assert.equal(saved.length,0); assert.equal(sent.length,0);
    duplicate=null; emailFailure=true; const r2=await post(); assert.equal(r2.data.success,true); assert.equal(r2.data.emailNotification.sent,false); assert.equal(saved.length,1);
  });
  await test('business financing disguised as catering held',async()=>{
    const r=await post({...catering, guest_count:'How many guests?', message:'Are you guys still focused on smoked chicken or full-service catering? My partners and I back local businesses and yours looked like a fit.'});
    assert.equal(r.status,200); spam('unsolicited_sales_pitch'); assert.ok(saved[0].metadata.spam_shield.reasons.includes('invalid_catering_selection'));
  });
  await test('lead generation pitch with plausible catering selections held',async()=>{
    await post({...catering, guest_count:'100–200', message:'Our agency can help your business generate more leads. Would you be interested in our services?'});
    spam('unsolicited_sales_pitch');
  });
  await test('historic lead generation campaign held, with different sender',async()=>{
    await post({...catering, email:'other@example.com', message:'Would you like your website to generate more leads? Web Visitors Into Leads is a software widget that works on your site.'}); spam('unsolicited_sales_pitch');
  });
  await test('unrelated advertisement held',async()=>{await post({...catering,message:'We offer a new dog harness. Get yours today. Free shipping!'});spam('unrelated_promotion');});
  await test('random submission held',async()=>{await post({...catering,message:'gmPPbmXaGepGDgyH'});spam('suspicious_message');});
  await test('invalid provided catering placeholders held for correction',async()=>{await post({...catering,guest_count:'How many guests?', message:'Please call me about a wedding.'});spam('invalid_catering_selection');assert.equal(saved[0].metadata.spam_shield.fingerprint,undefined);});
  await test('legitimate birthday inquiry remains active',async()=>{await post({...catering,message:'I would like catering for my daughter’s birthday party, around 50 to 60 guests. Could you send your menu and prices?'});active();});
  await test('legitimate funeral repast remains active',async()=>{await post({...catering,event_type:'Other',message:'Repast for a funeral. We need catering and setup for 70 guests.'});active();});
  await test('numeric guest count and optional message accepted',async()=>{await post({...catering,guest_count:75,message:''});active();assert.match(saved[0].message,/Guest count: 75/);});
  await test('ACIRE buyer asking for lead generation and SEO stays active',async()=>{await post({message:'We offer catering and need help with lead generation and SEO services. Can you send us a quote?'});active();});
  await test('outgoing pitch with polite introduction remains quarantined',async()=>{
    await post({...catering,message:'I would like to introduce our agency. Our agency offers SEO services and can improve your Google rankings.'});spam('unsolicited_sales_pitch');
  });
  await test('quick legitimate autofill not treated as proof of spam',async()=>{
    await post({...catering,form_started_at:Date.now(),message:'Catering for our family reunion, please contact me.'});active();
  });
  await test('case/zero-width normalization and alternate direct message field',async()=>{
    await post({...catering,message:'',event_details:'Our agency can help you generate MORE L\u200bEADS for your business.'});spam('unsolicited_sales_pitch');
  });
  await test('repeat campaign only in matching tenant',async()=>{
    campaignMatch=true; const message='Hello there, I have a question about something and I would appreciate a response when you have time.';
    await post({...catering,message});spam('repeat_spam_campaign');
    saved=[];sent=[]; await post({message});active();
  });
  await test('honeypots block without writing',async()=>{
    for(const key of ['fax_number','faxNumber','_gotcha']) { const r=await post({[key]:'filled'});assert.equal(r.data.filtered,true); }
    assert.equal(saved.length,0);assert.equal(sent.length,0);
  });
  await test('invalid email, unknown account, null/malformed/oversized request',async()=>{
    rejected(await post({email:'invalid'}),400);missing=true;rejected(await post(),404);missing=false;
    rejected(await post({}, {body:'null'}),400);rejected(await post({}, {body:'{bad'}),400);
    rejected(await post({}, {body:JSON.stringify({...base,message:'a'.repeat(135000)})}),413);
  });
  await test('sender and trusted IP limits, unknown forwarded IP ignored',async()=>{
    emailCount=5;rejected(await post(),429);emailCount=0;ipCount=5;
    process.env.VERCEL='1'; process.env.LEAD_SPAM_SALT='test-salt';
    rejected(await post({}, {headers:{'x-vercel-forwarded-for':'192.0.2.1'}}),429);
    await post({}, {headers:{'x-forwarded-for':'192.0.2.1'}});active();
  });
  await test('rate and duplicate database failures fail closed with retry',async()=>{
    rateError=true;rejected(await post(),503);rateError=false;duplicateError=true;rejected(await post(),503);
  });
  await test('batch requires signed webhook in all shapes including singleton',async()=>{
    for(const body of [[base],{submissions:[base]},{items:[base]},{data:[base]}]) rejected(await post({}, {body:JSON.stringify(body)}),401);
    process.env.LEAD_WEBHOOK_SECRET='server-only';
    rejected(await post({}, {body:JSON.stringify({data:base})}),401);
    const r=await post({}, {body:JSON.stringify([base]),headers:{'x-gizops-lead-secret':'server-only'}});assert.equal(r.status,200);active();
  });
  await test('unsupported batch size and file uploads rejected',async()=>{
    process.env.LEAD_WEBHOOK_SECRET='server-only';
    rejected(await post({}, {body:JSON.stringify(Array(21).fill(base)),headers:{'x-gizops-lead-secret':'server-only'}}),400);
    const form=new FormData(); form.set('file',new Blob(['data']), 'file.txt');
    const r=await route.POST(new Request('https://gizops.com/api/contact-leads',{method:'POST',body:form})); assert.equal(r.status,400);assert.equal(saved.length,0);
  });
  await test('URL-encoded forms, trusted provider duplicate and CORS',async()=>{
    let r=await post({}, {body:new URLSearchParams(base),headers:{'Content-Type':'application/x-www-form-urlencoded'}});
    assert.equal(r.status,200);active();saved=[];sent=[];
    process.env.LEAD_WEBHOOK_SECRET='server-only';providerDuplicate=true;
    r=await post({}, {body:JSON.stringify({data:base,_id:'provider-id'}),headers:{'x-gizops-lead-secret':'server-only'}});
    assert.equal(r.data.duplicate,true);assert.equal(saved.length,0);assert.equal(sent.length,0);
    assert.equal((await route.OPTIONS()).headers.get('Access-Control-Allow-Origin'),'*');
  });
  await test('Turnstile staged by tenant; verified token not stored',async()=>{
    process.env.LEAD_TURNSTILE_HOSTS=JSON.stringify({'zigs-kitchen':['zigskitchen.com']});
    process.env.LEAD_TURNSTILE_SECRET='test-secret';
    rejected(await post(catering),400);
    await post({...catering,'cf-turnstile-response':'test-token'});active();assert.ok(!JSON.stringify(saved[0]).includes('test-token'));saved=[];sent=[];
    await post();active();
  });
  await test('Turnstile wrong hostname, action, rejected replay and service outage',async()=>{
    process.env.LEAD_TURNSTILE_HOSTS=JSON.stringify({'zigs-kitchen':['zigskitchen.com']});process.env.LEAD_TURNSTILE_SECRET='test-secret';
    const payload={...catering,turnstileToken:'test-token',source:'manual'};
    verification.hostname='other.example';rejected(await post(payload),400);
    verification.hostname='zigskitchen.com';verification.action='other';rejected(await post(payload),400);
    verification.action='contact_lead';verification.success=false;rejected(await post(payload),400);
    verificationError=true;rejected(await post(payload),503);
  });
  // Contract tests based on the actual deployed sites, not the obsolete
  // Formspree markup. All data is synthetic and the database/email are mocked.
  function zigForm(overrides = {}) {
    const data = new FormData();
    for (const [name, value] of Object.entries({
      source:'website', interests:'On-Site BBQ Smoker, Custom Menu',
      form_started_at:String(Date.now()-5000), fax_number:'',
      firstName:'Preview', lastName:'Customer', email:'preview@example.com',
      phone:'555-0100', event_type:'Backyard BBQ', guest_count:'50–100',
      event_date:'2027-01-10', service_style:'', message:'We need catering for a family cookout.',
      consentToContact:'on', ...overrides,
    })) data.set(name,value);
    return route.POST(new Request('https://www.gizops.com/api/contact-leads?accountSlug=zigs-kitchen',{
      method:'POST',headers:{Accept:'application/json',Origin:'https://zigskitchen.com'},body:data,
    }));
  }
  await test('live Zig multipart contract, query account slug, optional service style', async()=>{
    const r=await zigForm(); assert.equal(r.status,200); assert.equal((await r.json()).success,true); active();
    assert.equal(saved[0].account_id,'zigs-id'); assert.equal(saved[0].contact_name,'Preview Customer');
    assert.equal(saved[0].consent_to_contact,true); assert.match(saved[0].message,/Guest count: 50–100/);
    assert.match(saved[0].message,/Interested in: On-Site BBQ Smoker, Custom Menu/);
  });
  await test('live Zig multipart pitch with valid selections quarantines without a notification', async()=>{
    const r=await zigForm({guest_count:'100–200',service_style:'Drop-Off / Delivery',message:'Our team offers lead generation services and can help your business get more customers.'});
    assert.equal(r.status,200); assert.equal((await r.json()).success,true); spam('unsolicited_sales_pitch');
  });
  await test('live Zig multipart empty required selections are held for review', async()=>{
    for(const fields of [{event_type:''},{guest_count:''}]) {
      saved=[];sent=[];
      const r=await zigForm(fields); assert.equal(r.status,200); spam('invalid_catering_selection');
    }
  });
  await test('live ACIRE JSON contact form preserves consent and selected service', async()=>{
    const r=await post({}, {body:JSON.stringify({
      accountSlug:'acire-innovations-inc', source:'website', contactName:'Preview Customer',
      email:'preview@example.com', companyName:'Example business',phone:'',
      serviceInterest:'Website design & development',
      message:'I need help with a secure website and customer inquiry form.',
      fax_number:'', consentToContact:true, form_started_at:Date.now()-5000,
    }),headers:{Origin:'https://www.acireinnovationsinc.com'}});
    assert.equal(r.status,200);active();assert.equal(saved[0].account_id,'acire-id');
    assert.equal(saved[0].service_interest,'Website design & development');
    assert.equal(saved[0].consent_to_contact,true);
  });
  await test('configured Turnstile cannot be bypassed by source flag or unsigned wrapper',async()=>{
    process.env.LEAD_TURNSTILE_HOSTS=JSON.stringify({'zigs-kitchen':['zigskitchen.com']});process.env.LEAD_TURNSTILE_SECRET='test-secret';
    rejected(await post({...catering,source:'import'}),400);
    rejected(await post({}, {body:JSON.stringify({data:{...base,...catering}})}),400);
    process.env.LEAD_WEBHOOK_SECRET='server-only';
    await post({}, {body:JSON.stringify({data:{...base,...catering}}),headers:{'x-gizops-lead-secret':'server-only'}});active();
  });
  console.log('PASS: ' + count + ' isolated regression scenarios; no network or real records.');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{global.fetch=actualFetch;});
