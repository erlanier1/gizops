import { supabaseAdmin } from '@/lib/supabase-admin';
import { sendCustomerInvoiceEmail } from '@/lib/invoice-email';
import { nextOccurrenceAfter } from '@/lib/recurring-calendar.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Configure a server-side scheduler to POST this route once daily.
// Never call this endpoint from the browser or expose CRON_SECRET.
export async function POST(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const results = [];
  try {
    // One claim at a time. The SQL function uses FOR UPDATE SKIP LOCKED.
    for (let i = 0; i < 50; i++) {
      const { data: claims, error: claimError } = await supabaseAdmin.rpc('claim_due_recurring_invoice');
      if (claimError) throw claimError;
      const claim = claims?.[0];
      if (!claim) break;
      const { data: schedule, error: scheduleError } = await supabaseAdmin
        .from('recurring_invoice_schedules').select('*').eq('id', claim.schedule_id).single();
      if (scheduleError || !schedule) throw scheduleError || new Error('Missing schedule');

      let invoiceId = null;
      try {
        const { data: invoice, error: insertError } = await supabaseAdmin
          .from('invoices')
          .insert({
            account_id: schedule.account_id,
            customer_name: schedule.customer_name,
            customer_email: schedule.customer_email,
            cc_emails: schedule.cc_emails,
            description: schedule.description,
            subtotal: schedule.amount,
            amount: schedule.amount,
            currency: schedule.currency,
            due_date: addDays(claim.scheduled_date, schedule.due_days),
            provider: schedule.provider,
            payment_url: schedule.payment_url || null,
            status: 'draft',
            notes: schedule.notes || null,
            created_by: schedule.created_by,
          })
          .select('*').single();
        if (insertError) throw insertError;
        invoiceId = invoice.id;
        const { error: linkError } = await supabaseAdmin.from('recurring_invoice_runs')
          .update({ invoice_id: invoiceId, updated_at: new Date().toISOString() }).eq('id', claim.run_id);
        if (linkError) throw linkError;
        const { data: business, error: businessError } = await supabaseAdmin
          .from('business_profiles').select('*').eq('account_id', schedule.account_id).maybeSingle();
        if (businessError) throw businessError;
        await sendCustomerInvoiceEmail(invoice, business || {});
        const now = new Date().toISOString();
        const { error: invoiceError } = await supabaseAdmin.from('invoices')
          .update({ status: 'sent', updated_at: now }).eq('id', invoiceId);
        if (invoiceError) throw invoiceError;
        const { error: runError } = await supabaseAdmin.from('recurring_invoice_runs')
          .update({ status: 'sent', emailed_at: now, updated_at: now }).eq('id', claim.run_id);
        if (runError) throw runError;
        const nextDate = nextOccurrenceAfter(schedule.start_date, schedule.cadence, claim.scheduled_date);
        const { error: advanceError } = await supabaseAdmin.from('recurring_invoice_schedules')
          .update({ next_run_date: nextDate, status: 'active', updated_at: now })
          .eq('id', schedule.id).eq('status', 'paused');
        if (advanceError) throw advanceError;
        results.push({ run: claim.run_id, status: 'sent' });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown failure';
        // Fail closed: never resend automatically when delivery outcome is uncertain.
        await supabaseAdmin.from('recurring_invoice_runs')
          .update({ status: 'failed', last_error: message.slice(0, 1000), updated_at: new Date().toISOString() })
          .eq('id', claim.run_id);
        results.push({ run: claim.run_id, invoice_id: invoiceId, status: 'needs_review' });
      }
    }
    return Response.json({ processed: results.length, results });
  } catch (error) {
    console.error('Recurring invoice scheduler failed:', error);
    return Response.json({ error: 'Recurring invoice scheduler failed.' }, { status: 500 });
  }
}
function addDays(date, count) {
  const d = new Date(date + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}
