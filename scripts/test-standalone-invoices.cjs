// Runs without external services: node scripts/test-standalone-invoices.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
function load(file, mocks = {}) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', source)(name => mocks[name] || require(name), module, module.exports);
  return module.exports;
}
const numbering = load('lib/invoice-number.js');
const recipients = load('lib/invoice-recipients.js');
const { POST } = load('app/api/invoices/route.js', {
  '@/lib/invoice-recipients': recipients,
  '@/lib/api-auth': { getCurrentProfile: async () => ({ profile }), isSuperAdmin: p => p.role === 'super_admin' },
  '@/lib/supabase-admin': { supabaseAdmin: { from(table) {
    if (table === 'accounts') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { is_active: active } }) }) }) };
    assert.equal(table, 'invoices');
    return { insert(payload) { inserted = payload; return { select: () => ({ single: async () => ({ data: { ...payload, invoice_number: 42, invoice_reference: 'ACIRE-000001' } }) }) }; } };
  } } },
  '@/lib/invoice-email': { sendCustomerInvoiceEmail: async () => { throw Error('Unexpected email'); } },
});
let profile = { id: 'owner-id', account_id: 'acire', role: 'owner' };
let active = true;
let inserted;
const request = overrides => ({ json: async () => ({ account_id: 'acire', customer_name: 'Example customer', description: 'Consulting: 2.5 hours at $100', amount: 250, provider: 'zelle', status: 'draft', ...overrides }) });
async function main() {
  assert.equal(numbering.formatInvoiceNumber({ invoice_number: 42 }), 'INV-000042');
  assert.equal(numbering.formatInvoiceNumber({ invoice_number: 42, invoice_reference: 'ACIRE-000001' }), 'ACIRE-000001');
  let response = await POST(request({ invoice_number: 999, invoice_reference: 'FORGED', amount_paid: 250, created_by: 'forged' }));
  assert.equal(response.status, 200);
  assert.equal(inserted.event_date, undefined);
  assert.equal(inserted.invoice_number, undefined);
  assert.equal(inserted.invoice_reference, undefined);
  assert.equal(inserted.amount_paid, 0);
  assert.equal(inserted.created_by, 'owner-id');
  assert.equal((await POST(request({ account_id: 'zigs' }))).status, 403);
  profile.role = 'staff';
  assert.equal((await POST(request())).status, 403);
  profile.role = 'super_admin';
  assert.equal((await POST(request({ account_id: 'zigs' }))).status, 200);
  active = false;
  assert.equal((await POST(request())).status, 400);
  profile = null;
  assert.equal((await POST(request())).status, 401);

  const { loadInvoiceForUser } = load('lib/invoice-server.js', {
    '@/lib/api-auth': { getCurrentProfile: async () => ({ profile }), isSuperAdmin: p => p.role === 'super_admin' },
    '@/lib/supabase-admin': { supabaseAdmin: { from: table => ({ select: () => ({ eq: () => ({
      single: async () => ({ data: { id: 'invoice-id', account_id: 'acire' } }),
      maybeSingle: async () => ({ data: { business_name: 'ACIRE Innovations Inc.' } }),
    }) }) }) } },
  });
  profile = { role: 'staff', account_id: 'acire' };
  await assert.rejects(loadInvoiceForUser('invoice-id'), error => error.status === 403);
  profile = { role: 'owner', account_id: 'zigs' };
  await assert.rejects(loadInvoiceForUser('invoice-id'), error => error.status === 403);
  profile = { role: 'owner', account_id: 'acire' };
  assert.equal((await loadInvoiceForUser('invoice-id')).business.business_name, 'ACIRE Innovations Inc.');

  const { RateQuantityCalculator } = load('components/rate-quantity-calculator.tsx');
  let subtotal;
  // Capture initial state and exercise the actual component's change handlers.
  const calculator = load('components/rate-quantity-calculator.tsx', {
    react: { ...React, useState: value => [value === '' ? '100' : value, () => {}] },
  }).RateQuantityCalculator;
  const tree = calculator({ generalService: true, onSubtotalChange: value => { subtotal = value; } });
  const quantityInput = tree.props.children[1].props.children[0].props.children[1];
  quantityInput.props.onChange({ target: { value: '2.5' } });
  assert.equal(subtotal, '250.00');
  assert.match(renderToStaticMarkup(React.createElement(RateQuantityCalculator, { generalService: true, onSubtotalChange() {} })), /Hours \/ quantity/);
  assert.match(renderToStaticMarkup(React.createElement(RateQuantityCalculator, { onSubtotalChange() {} })), /Rate per person/);

  const document = load('lib/invoice-document.js', { './invoice-number.js': numbering });
  const pdf = await document.createInvoicePdf({ invoice_number: 42, invoice_reference: 'ACIRE-000001', customer_name: 'Example customer', description: 'Consulting: 2.5 hours at $100', subtotal: 250, amount: 250, provider: 'zelle' }, { business_name: 'ACIRE Innovations Inc.' });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const { PDFDocument } = require('pdf-lib');
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
  console.log('PASS: standalone creation, generated-field protection, tenant and role boundaries, inactive company, fractional hours, catering calculator, numbering display, ACIRE PDF generation.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
