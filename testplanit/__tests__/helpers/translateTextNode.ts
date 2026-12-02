// Does to one text node what browser page translation does: swaps it for
// <font><font>translated</font></font>.
export function translateTextNode(
  container: Node,
  text: string,
  translated: string
): void {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && node.nodeValue !== text) node = walker.nextNode();
  if (!node) throw new Error(`No text node "${text}"`);
  const outer = document.createElement("font");
  const inner = document.createElement("font");
  inner.textContent = translated;
  outer.appendChild(inner);
  node.parentNode!.replaceChild(outer, node);
}
