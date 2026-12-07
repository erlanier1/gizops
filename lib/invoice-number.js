export function formatInvoiceNumber(invoice) {
  return invoice.invoice_reference || `INV-${String(invoice.invoice_number).padStart(6, '0')}`;
}
