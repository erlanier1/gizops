// Rule-based lead protection. A content match never deletes a lead: it goes to Spam
// for a human to review. Rules look at the actual message, not catering selections.
import { createHash } from 'node:crypto';

export const SPAM_SHIELD_VERSION = 1;

function normalized(value) {
  return typeof value === 'string'
    ? value.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
    : '';
}

export function messageFingerprint(value) {
  const text = normalized(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // Short common inquiries (e.g. "need a quote") must not share a spam fingerprint.
  if (text.length < 60) return null;
  return createHash('sha256').update(text).digest('hex');
}

function outgoingPitch(text) {
  const delivery = /\b(?:we (?:(?:can|could|will|would) (?:help|provide|offer|get|deliver|generate|increase|improve|boost|send|build|design)|help|offer|provide|specialize|are offering)|i (?:(?:can|could) (?:help|provide|offer|get|deliver|generate|increase|improve|boost|send|build|design)|offer|provide|specialize|help)|our (?:team|agency|service|company|software|platform)|my (?:team|agency|company|partners)|let (?:me|us) help|interested in (?:a demo|our services)|would you (?:like|be interested)|are you (?:interested|looking)|i (?:wanted|want) to (?:reach out|introduce))\b/i;
  const marketing = /\b(?:lead generation|generate (?:more |new |qualified )?leads|qualified leads|more (?:leads|customers|clients|(?:catering |event |booking )?inquiries|bookings)|sales leads|web visitors into leads|appointment setting|seo services|backlinks?|google rankings?|search engine optimization|digital marketing|website traffic|website (?:redesign|development|design services)|email marketing|business (?:funding|financing|loan|capital)|working capital|merchant cash advance|funding your business|back local businesses|business contact (?:list|database)|b2b (?:data|leads|contacts))\b/i;
  const explicitOffer = /\b(?:we|i|my partners and i) (?:can help you|can get you|back|fund|finance)\b[\s\S]{0,100}\b(?:leads|customers|rankings|seo|funding|financing|capital|local businesses|your business|marketing|websites)\b/i;
  const knownLeadCampaign = /\b(?:web visitors into leads|generate more leads)\b/i.test(text)
    && /\b(?:your (?:site|website|business)|software widget|website owner|download your data)\b/i.test(text);
  // Explicitly requesting the business's help/quote is different from offering
  // the business a service. An explicit directed pitch still wins over this cue.
  const buyer = /\b(?:(?:we|i) (?:need|would like|want) (?:your help|help with|a quote|an estimate|to hire|to book|catering|your services|to request|a website)|(?:we are|i am) looking for (?:help with|a caterer|catering|a web designer|your services)|can you (?:help|send|provide|quote)|could you (?:help|send|provide|quote)|(?:send|provide|give) (?:me|us) (?:a |your )?(?:quote|pricing|proposal)|interested in your services)\b/i;
  return explicitOffer.test(text) || knownLeadCampaign
    || (!buyer.test(text) && delivery.test(text) && marketing.test(text));
}

export function classifyLead({ directMessage, accountSlug, eventType, guestCount, serviceStyle }) {
  const text = normalized(directMessage);
  const reasons = [];
  if (outgoingPitch(text)) reasons.push('unsolicited_sales_pitch');

  // Generic scams / promotions. They remain recoverable even if a match is wrong.
  const promotionalLanguage = /\b(?:free shipping|today only|claim your prize|challenge winner|buy now|get yours|grab it today|limited time offer|% off|download your data|crypto investment|casino bonus|loan approval)\b/i;
  const unrelatedProducts = /\b(?:dog harness|backpacks?|sling bags?|posture corrector|lamborghini|casino bonus|crypto investment)\b/i;
  if ((promotionalLanguage.test(text) || /\b(?:we offer|we have|we sell|our new|check out our)\b/i.test(text))
      && (unrelatedProducts.test(text) || /\b(?:free shipping|claim your prize|challenge winner|download your data|casino bonus|crypto investment)\b/i.test(text))) {
    reasons.push('unrelated_promotion');
  }
  const links = text.match(/https?:\/\/|\bwww\./g) || [];
  if (links.length > 3 || /(.)\1{19,}/.test(text)) reasons.push('suspicious_message');
  // Only flag clearly random standalone letter strings, not short names/acronyms.
  const original = typeof directMessage === 'string' ? directMessage.trim() : '';
  if (/^[a-z]{14,}$/i.test(original)
    && (/[a-z][A-Z]/.test(original) || (!/[aeiou]{2}/i.test(original) && /[bcdfghjklmnpqrstvwxyz]{5}/i.test(original)))) {
    reasons.push('suspicious_message');
  }

  // Catering fields must not count as proof of genuine customer intent. Keep bad
  // selections reviewable instead of discarding a real person with an old form.
  if (accountSlug === 'zigs-kitchen') {
    const guest = normalized(guestCount).replace(/[–—]/g, '-');
    const event = normalized(eventType);
    const style = normalized(serviceStyle);
    const validGuest = /^(?:under\s+[1-9]\d*|[1-9]\d*(?:\s*-\s*[1-9]\d*|\s*\+)?|not sure(?: yet)?|tbd)$/i;
    const range = guest.match(/^(\d+)\s*-\s*(\d+)$/);
    const descendingRange = range && Number(range[1]) > Number(range[2]);
    const placeholder = /^(?:select(?: an?)? (?:event type|service style)|choose(?: an?)? (?:event type|service style)|full or drop service\??|how many guests\??)$/i;
    // The live catering form requires both event type and guest count. Empty
    // required values are just as invalid as literal placeholder text.
    if (!event || !guest || !validGuest.test(guest) || descendingRange
      || placeholder.test(event) || placeholder.test(style)) {
      reasons.push('invalid_catering_selection');
    }
  }
  return { reasons: [...new Set(reasons)], fingerprint: messageFingerprint(directMessage) };
}
