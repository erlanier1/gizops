import { parseInvoiceCc } from '@/lib/invoice-recipients';
import { getCurrentProfile, isSuperAdmin } from '@/lib/api-auth';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { sendCustomerInvoiceEmail } from '@/lib/invoice-email';

const invoiceFields = 'id, invoice_reference, invoice_number, customer_name, customer_email, cc_emails, event_date, guest_count, event_location, service_type, description, subtotal, discount_amount, sales_tax_rate, sales_tax_amount, amount, credit_card_fee, deposit_amount, amount_paid, currency, due_date, provider, provider_reference, payment_url, status, notes, emailed_at, created_at';
const paymentMethods = ['credit_card', 'cash_app', 'zelle', 'corporate_check'];

export async function POST(req) {
  try {
    const { profile, error: authError } = await getCurrentProfile();
    if (authError || !profile) return Response.json({ error: 'Not authenticated.' }, { status: 401 });
    if (!['owner', 'manager', 'super_admin'].includes(profile.role)) {
      return Response.json({ error: 'You do not have permission to create invoices.' }, { status: 403 });
    }

    const body = await req.json();
    if (Object.prototype.hasOwnProperty.call(body, 'cc_emails')) body.cc_emails = parseInvoiceCc(body.cc_emails, body.customer_email || '');
    if (!body.account_id || (!isSuperAdmin(profile) && profile.account_id !== body.account_id)) {
      return Response.json({ error: 'You cannot create invoices for this workspace.' }, { status: 403 });
    }
    if (!body.customer_name || !body.description || !paymentMethods.includes(body.provider)) {
      return Response.json({ error: 'Customer, service details, and a valid payment method are required.' }, { status: 400 });
    }

    const { data: account } = await supabaseAdmin.from('accounts').select('id,is_active').eq('id', body.account_id).maybeSingle();
    if (!account?.is_active) return Response.json({ error: 'Select an active company workspace.' }, { status: 400 });
    // The database assigns numbering; callers cannot supply generated fields.
    const fields = ['account_id', 'customer_name', 'customer_email', 'cc_emails', 'event_date', 'guest_count', 'event_location', 'service_type', 'description', 'subtotal', 'discount_amount', 'sales_tax_rate', 'sales_tax_amount', 'amount', 'credit_card_fee', 'deposit_amount', 'currency', 'due_date', 'provider', 'provider_reference', 'payment_url', 'status', 'notes'];
    const payload = Object.fromEntries(fields.filter(field => Object.prototype.hasOwnProperty.call(body, field)).map(field => [field, body[field]]));
    const { data, error } = await supabaseAdmin
      .from('invoices')
      .insert({ ...payload, amount_paid: 0, created_by: profile.id })
      .select(invoiceFields)
      .single();

    if (error) throw error;

    if (data.status === 'draft') {
      return Response.json({ invoice: data, email: { sent: false, error: null } });
    }

    if (!data.customer_email) {
      return Response.json({ invoice: data, email: { sent: false, error: 'No customer email was provided.' } });
    }

    const { data: business } = await supabaseAdmin.from('business_profiles').select('*').eq('account_id', body.account_id).maybeSingle();
    try {
      const sent = await sendCustomerInvoiceEmail(data, business || {});
      return Response.json({ invoice: { ...data, emailed_at: sent.emailedAt }, email: { sent: true } });
    } catch (emailError) {
      console.error('Automatic invoice email error:', emailError);
      return Response.json({ invoice: data, email: { sent: false, error: emailError.message || 'Invoice email could not be sent.' } });
    }
  } catch (error) {
    console.error('Invoice save error:', error);
    return Response.json({ error: error.message || 'Invoice could not be saved.' }, { status: error.status || 500 });
  }
}
