// node scripts/test-invoice-numbering.cjs <path-to-isolated-pglite-package>
const { PGlite } = require(process.argv[2] || '@electric-sql/pglite');
const fs = require('node:fs');
const assert = require('node:assert/strict');
async function main() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.jwt() returns jsonb language sql as $f$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $f$;
    create function auth.uid() returns uuid language sql as $f$ select (auth.jwt()->>'sub')::uuid $f$;
    create table public.accounts(id uuid primary key);
    create table public.profiles(id uuid primary key, account_id uuid, role text, is_active boolean);
    create table public.invoices(id bigint generated always as identity primary key, invoice_number bigint generated always as identity unique, account_id uuid references public.accounts, description text, amount numeric, event_date date);
    insert into accounts values ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002');
    insert into invoices(account_id,description,amount) values ('00000000-0000-0000-0000-000000000002','Existing catering',100);
  `);
  const migration = fs.readFileSync('supabase/standalone_invoice_numbering.sql', 'utf8');
  await db.exec(migration);
  await db.exec(migration); // Safe to apply again without resetting counters.
  await db.exec(`insert into invoice_sequences(account_id,prefix) values ('00000000-0000-0000-0000-000000000001','ACIRE')`);
  const insert = async (account, reference = null) => (await db.query(`insert into invoices(account_id,description,amount,invoice_reference) values ($1,'Standalone consulting',250,$2) returning *`, [account, reference])).rows[0];
  const acire = '00000000-0000-0000-0000-000000000001';
  const zigs = '00000000-0000-0000-0000-000000000002';
  const first = await insert(acire, 'FORGED');
  assert.equal(first.invoice_reference, 'ACIRE-000001');
  assert.equal(first.event_date, null);
  const legacy = await insert(zigs);
  assert.equal(legacy.invoice_reference, null);
  assert.equal((await insert(acire)).invoice_reference, 'ACIRE-000002');
  await db.exec('begin'); await insert(acire); await db.exec('rollback');
  assert.equal((await insert(acire)).invoice_reference, 'ACIRE-000003');
  await assert.rejects(db.query('update invoices set invoice_reference=$1 where id=$2', ['FORGED', first.id]), /cannot be changed/);
  await assert.rejects(db.query('update invoices set account_id=$1 where id=$2', [zigs, first.id]), /cannot be changed/);
  assert.equal((await db.query('select invoice_number from invoices where id=1')).rows[0].invoice_number, 1);
  await db.exec(`set session authorization authenticated; select set_config('request.jwt.claims','{"role":"authenticated"}',false)`);
  await assert.rejects(db.query('select * from public.invoice_sequences'), /permission denied/);
  await assert.rejects(db.query('select private.assign_invoice_reference()'), /permission denied/);
  await db.exec('reset session authorization');
  await db.close();
  console.log('PASS: migration rerun, standalone insert, per-company sequence, forged reference ignored, rollback, immutable ownership/number, Zig numbering preserved, counter/function access denied.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
