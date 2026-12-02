// Browser page translation swaps text nodes for <font> elements behind React's
// back. When React later removes or inserts before one of those nodes, the DOM
// throws NotFoundError and the page falls to the error screen. Skip those
// calls instead (facebook/react#11538).
export function installBrowserTranslationGuard(target: {
  Node?: typeof Node;
}): void {
  const proto = target.Node?.prototype;
  if (!proto || "__translationGuard" in proto.removeChild) return;

  const removeChild = proto.removeChild;
  const guardedRemoveChild = function <T extends Node>(
    this: Node,
    child: T
  ): T {
    if (child.parentNode !== this) {
      console.warn("Skipped removing a node that is no longer a child", child);
      return child;
    }
    return removeChild.call(this, child) as T;
  };
  proto.removeChild = Object.assign(guardedRemoveChild, {
    __translationGuard: true,
  });

  const insertBefore = proto.insertBefore;
  proto.insertBefore = function <T extends Node>(
    this: Node,
    node: T,
    child: Node | null
  ): T {
    if (child && child.parentNode !== this) {
      console.warn("Appended a node whose reference node was moved", child);
      return insertBefore.call(this, node, null) as T;
    }
    return insertBefore.call(this, node, child) as T;
  };
}
