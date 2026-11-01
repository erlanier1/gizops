export function parseInvoiceCc(value, customerEmail = '') {
  if (value == null || value === '') return [];
  const entries = typeof value === 'string' ? value.split(/[,;]/) : value;
  if (!Array.isArray(entries) || entries.some(entry => typeof entry !== 'string')) {
    throw Object.assign(new Error('CC must contain email addresses separated by commas or semicolons.'), { status: 400 });
  }
  const addresses = [...new Set(entries.map(entry => entry.trim().toLowerCase()).filter(Boolean))];
  if (addresses.some(address => address.length > 254 || !/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(address))) {
    throw Object.assign(new Error('Enter a valid email address for each CC recipient.'), { status: 400 });
  }
  if (addresses.length > 20) {
    throw Object.assign(new Error('Add no more than 20 CC recipients.'), { status: 400 });
  }
  return addresses.filter(address => address !== customerEmail.trim().toLowerCase());
}
