/**
 * The text of an XML document from its first element on. Leading white space,
 * the XML declaration and comments are skipped. Empty when one of them is not
 * closed.
 */
export function afterXmlProlog(xml: string): string {
  let rest = xml.trimStart();
  if (rest.startsWith("<?xml")) {
    const end = rest.indexOf("?>");
    if (end === -1) return "";
    rest = rest.slice(end + 2).trimStart();
  }
  while (rest.startsWith("<!--")) {
    const end = rest.indexOf("-->", 4);
    if (end === -1) return "";
    rest = rest.slice(end + 3).trimStart();
  }
  return rest;
}
