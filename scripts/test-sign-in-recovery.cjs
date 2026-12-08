const fs=require('node:fs'),assert=require('node:assert/strict'),ts=require('typescript'),React=require('react');
function load(file,mocks={},transform=s=>s){const m={exports:{}};const s=ts.transpileModule(transform(fs.readFileSync(file,'utf8')),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;new Function('require','module','exports',s)(n=>mocks[n]||require(n),m,m.exports);return m.exports;}
const timeout=load('lib/sign-in-timeout.ts');
async function scenario(result,{storageFailure=false,lateResolve}={}){
 let slots=[],cursor=0,navigation=[],calls=0;
 global.window={localStorage:{setItem(){if(storageFailure)throw Error('Storage unavailable');},removeItem(){}},location:{assign:path=>navigation.push(path),reload(){}}};
 const hooks={...React,useEffect(){},useMemo:fn=>fn(),useState:init=>{const i=cursor++;if(!(i in slots))slots[i]=init;return[slots[i],next=>slots[i]=typeof next==='function'?next(slots[i]):next];}};
 const page=load('app/login/page.tsx',{
   react:hooks,'next/navigation':{useSearchParams:()=>({get:()=>null})},
   '@supabase/auth-helpers-nextjs':{createClientComponentClient:()=>({auth:{signInWithPassword:()=>{calls++;return result();}}})},
   '@/components/install-app-button':{InstallAppButton:()=>null},
   '@/lib/sign-in-timeout':{...timeout,withSignInTimeout:promise=>timeout.withSignInTimeout(promise,5)},
 },s=>s.replace('function LoginContent()','export function LoginContent()')).LoginContent;
 function render(){cursor=0;return page();}
 function find(predicate,node=render()){if(!node||typeof node!=='object')return;if(predicate(node))return node;for(const child of React.Children.toArray(node.props?.children)){const found=find(predicate,child);if(found)return found;}}
 await find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(calls,1);const submit=find(n=>n.type==='button'&&n.props.type==='submit');assert.equal(submit.props.disabled,false);
 if(lateResolve){lateResolve();await Promise.resolve();await Promise.resolve();assert.equal(navigation.length,0);}
 return {navigation,alert:find(n=>n.props?.role==='alert')};
}
(async()=>{
 let s=await scenario(async()=>({error:null}));assert.deepEqual(s.navigation,['/dashboard']);
 s=await scenario(async()=>({error:null}),{storageFailure:true});assert.deepEqual(s.navigation,['/dashboard']);
 s=await scenario(async()=>({error:{message:'Invalid login'}}));assert.equal(s.navigation.length,0);assert.ok(s.alert);
 s=await scenario(async()=>{throw Error('network failed');});assert.ok(s.alert);
 let finish;const hung=new Promise(resolve=>finish=resolve);s=await scenario(()=>hung,{lateResolve:()=>finish({error:null})});assert.match(JSON.stringify(s.alert),/took too long/);
 console.log('PASS: successful full-page navigation, storage failure resilience, invalid credentials, network rejection, bounded stalled sign-in, retry enabled and late result ignored. No credentials or live sign-in used.');
})().catch(e=>{console.error(e);process.exitCode=1;});
