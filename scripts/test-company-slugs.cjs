// Isolated component-handler integration test. No network or live records.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
let slots, cursor, writes, duplicate, checkError, insertError;
const modules = [{key:'contacts',label:'Contacts'}];
const client = { from(table) {
  return {
    select() { return { eq: () => ({ maybeSingle: async () => ({data: duplicate, error: checkError}) }), order: async () => ({data:[]}) }; },
    insert(payload) { writes.push({table,payload}); return table === 'accounts' ? {select:()=>({single:async()=>({data:insertError ? null : {id:'new-company'},error:insertError})})} : Promise.resolve({}); },
    upsert(payload) { writes.push({table,payload}); return Promise.resolve({}); },
  };
}};
const hooks = {...React, useState(initial) {const i=cursor++; if (!(i in slots)) slots[i]=initial; return [slots[i], value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];}, useRef(initial) {const i=cursor++; if (!(i in slots)) slots[i]={current:initial}; return slots[i];}, useMemo:fn=>fn(), useCallback:fn=>fn, useEffect() {}};
const mocks = {
  react:hooks, '@supabase/auth-helpers-nextjs':{createClientComponentClient:()=>client},
  'next/navigation':{useRouter:()=>({push(){}})},
  '@/lib/auth-context':{useUser:()=>({isSuperAdmin:true,loading:false})},
  '@/lib/account-scope':{useAccountScope:()=>({refreshAccounts(){},setSelectedAccountId(){}})},
  '@/lib/modules':{APP_MODULES:modules,labelsForIndustry:()=>({contacts:'Contacts'})},
  '@/components/page-header':{PageHeader:()=>null}, '@/components/ui/toast':{Toast:()=>null},
};
const source=ts.transpileModule(fs.readFileSync('app/platform/companies/page.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const mod={exports:{}};
new Function('require','module','exports',source)(name=>mocks[name]||require(name),mod,mod.exports);
function render(){cursor=0;return mod.exports.default();}
function find(predicate,node=render()){if(!node||typeof node!=='object')return; if(predicate(node))return node; for(const child of React.Children.toArray(node.props?.children)){const found=find(predicate,child);if(found)return found;}}
const input=id=>find(n=>n.props?.id===id);
const change=(id,value)=>input(id).props.onChange({target:{value}});
const submit=()=>find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
function reset(){slots=[];writes=[];duplicate=null;checkError=null;insertError=null;render();}
const name='ACIRE Innovations Inc. LLC';
async function main(){
  reset(); for(let i=1;i<=name.length;i++)change('company_name',name.slice(0,i));
  assert.equal(input('company_slug').props.value,'acire-innovations-inc-llc');
  reset(); change('company_name',name); assert.equal(input('company_slug').props.value,'acire-innovations-inc-llc');
  change('company_slug','acire-'); change('company_slug','acire-custom'); change('company_name',name+' Updated');
  assert.equal(input('company_slug').props.value,'acire-custom');
  change('company_slug',' ACIRE Custom! '); input('company_slug').props.onBlur();
  assert.equal(input('company_slug').props.value,'acire-custom');
  change('company_industry','general_service'); await submit();
  assert.equal(writes[0].payload.industry,'general_service'); assert.equal(writes[0].payload.slug,'acire-custom');
  assert.equal(writes[1].payload.account_id,'new-company'); assert.equal(writes[1].payload.legal_name,name+' Updated');
  assert.equal(input('company_name').props.value,''); change('company_name','Second Company'); assert.equal(input('company_slug').props.value,'second-company');
  reset(); change('company_name',name); duplicate={id:'existing'}; await submit(); assert.equal(writes.length,0);
  reset(); change('company_name',name); checkError={message:'offline'}; await submit(); assert.equal(writes.length,0);
  reset(); change('company_name',name); insertError={code:'23505'}; await submit(); assert.equal(writes.length,1);
  assert.match(find(n=>n.props?.message)?.props.message || slots.find(v=>v?.message)?.message,/already in use/);
  reset(); change('company_name',name); change('company_slug','---'); await submit(); assert.equal(writes.length,0);
  reset(); change('company_name','A'.repeat(59)+' ! More'); assert.equal(input('company_slug').props.value,'a'.repeat(59));
  console.log('PASS: full-name typing, paste, manual edits, separator entry, normalization, reset, General service account/profile creation, duplicates, lookup failure, concurrent uniqueness rejection, empty slug and truncation. No live writes.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
