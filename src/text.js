/**
 * Text from outside, or on its way into an invoice, as one clean line of at
 * most `max` characters: line breaks and tabs become a space, and control,
 * format, surrogate, private-use and unassigned characters are left out. A cut
 * that would end on half of a surrogate pair drops that half too.
 */
export function cleanText(value, max) {
  let cleaned = (typeof value === "string" ? value : "")
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")
    .replace(/\p{C}/gu, "")
    .trim()
    .slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(cleaned)) cleaned = cleaned.slice(0, -1);
  return cleaned.trimEnd();
}
