import { formatInvoiceNumber } from '@/lib/invoice-number';
import { createInvoicePdf } from '@/lib/invoice-document';
import { loadInvoiceForUser } from '@/lib/invoice-server';

export async function GET(_req, { params }) {
  try {
    const { invoice, business } = await loadInvoiceForUser(params.id);
    const pdf = await createInvoicePdf(invoice, business);
    const number = formatInvoiceNumber(invoice);
    return new Response(pdf, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${number}.pdf"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    return Response.json({ error: error.message || 'PDF could not be created.' }, { status: error.status || 500 });
  }
}
