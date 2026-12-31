import { type DefaultTreeAdapterTypes, defaultTreeAdapter, parse } from "parse5";
import { AppError } from "../errors.ts";

export type Element = DefaultTreeAdapterTypes.Element;
export type Node = DefaultTreeAdapterTypes.ChildNode;
type Parent = DefaultTreeAdapterTypes.Document | Element;

/** 前後で行が変わる要素と、表の部品。 */
export const BLOCK = new Set(
  "address article aside blockquote body caption center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html legend li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul".split(
    " ",
  ),
);

/** 1つの文章で作る要素の上限。閉じていないタグを並べると、直すときに要素が際限なく増えることがある。 */
const MAX_ELEMENTS = 100_000;

export function parseHtml(html: string): Parent {
  let count = 0;
  const createElement: typeof defaultTreeAdapter.createElement = (...args) => {
    count += 1;
    if (count > MAX_ELEMENTS) throw new AppError("unexpected_format");
    return defaultTreeAdapter.createElement(...args);
  };
  // 宣言がないと、`<p>` の中の `<table>` などの扱いが、LMSの画面と違うものになる。
  return parse(`<!doctype html>${html}`, { treeAdapter: { ...defaultTreeAdapter, createElement } });
}

export function isElement(node: Node): node is Element {
  return "tagName" in node;
}

export function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

export function hasClass(element: Element, name: string): boolean {
  return (attribute(element, "class") ?? "").split(/\s+/).includes(name);
}

/** 中にあるものを、文書の順に返す。入れ子がどれだけ深くても動くように、再帰を使わない。 */
function* descendants(root: Parent): Generator<Node> {
  const stack: { nodes: Node[]; next: number }[] = [{ nodes: root.childNodes, next: 0 }];
  for (let top = stack.at(-1); top; top = stack.at(-1)) {
    const node = top.nodes[top.next++];
    if (!node) {
      stack.pop();
      continue;
    }
    yield node;
    if (isElement(node)) stack.push({ nodes: node.childNodes, next: 0 });
  }
}

/** 中にある、指定した名前の要素。`*` はすべての要素を表す。 */
export function findAll(root: Parent, tagName: string): Element[] {
  return [...descendants(root)].filter(isElement).filter((node) => tagName === "*" || node.tagName === tagName);
}

/** 直下にある、指定した名前の要素。 */
export function children(parent: Element, tagName: string): Element[] {
  return parent.childNodes.filter(isElement).filter((node) => node.tagName === tagName);
}

export function textOf(root: Element): string {
  return [...descendants(root)].map((node) => ("value" in node ? node.value : "")).join("");
}
