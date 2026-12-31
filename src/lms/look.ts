import { attribute, BLOCK, type Element } from "./dom.ts";

// 人に見えない文字でAIにだけ指示を読ませる文章がある。要素に直接書かれた書式から、画面で読めない文字を見分ける（COM-05）。
// 隠し方は数えきれないので、隠れると分かる書き方のほかに、隠れないと分かる書き方も決めておく。
// どちらでもなければ、読めるか分からない文字として扱う。ほかの要素を上に重ねて隠す方法は、見分けきれない。

interface Color {
  rgb: readonly [number, number, number];
  alpha: number;
}

/** 子の要素に引き継がれる、文字の見え方。 */
export interface Look {
  readonly visible: boolean;
  readonly fontPx: number;
  /** 外側の要素の分も掛け合わせた、不透明さと、拡大の割合。 */
  readonly opacity: number;
  readonly zoom: number;
  /** 外側の要素の分も足し合わせた、左や上と、右や下へのずれ（ピクセル）。 */
  readonly pulled: number;
  readonly pushed: number;
  /** 文字の色。分からなければ null。 */
  readonly color: Color | null;
  /** 文字の塗りの色。指定があれば、文字の色より優先される。 */
  readonly fill: Color | null;
  /** 背景が画像などで、色が分からなければ null。`outside` は、その背景を塗った箱の外側の色。 */
  readonly background: Color | null;
  readonly outside: Color | null;
  /** 背景を塗ったのが、行の中の要素か。 */
  readonly inline: boolean;
  /** 背景を塗った箱から、文字がはみ出すおそれがあるか。 */
  readonly loose: boolean;
  /** 外側も含めて一番小さい枠の辺（ピクセル）と、はみ出した分を切り取るか、動かして見せる枠の中か。 */
  readonly room: number;
  readonly clipped: boolean;
  /** 影や画面の側の書式で、色が違って見えるかもしれないか。 */
  readonly tinted: boolean;
  /** ほかの文字の上に重なるおそれがあるか。 */
  readonly covering: boolean;
  /** 隠れるかどうかを決められない書式があったか。 */
  readonly unsure: boolean;
}

/** 1つの指定から分かること。中身ごと隠れる、隠れるかどうかを決められない、見え方のうち変わる部分、のどれか。 */
type Effect = "hidden" | "unsure" | Partial<Look>;

const color = (hex: number, alpha = 1): Color => ({ rgb: [hex >> 16, (hex >> 8) & 255, hex & 255], alpha });
export const PAGE_LOOK: Look = {
  visible: true,
  fontPx: 16,
  opacity: 1,
  zoom: 1,
  pulled: 0,
  pushed: 0,
  color: color(0),
  fill: null,
  background: color(0xffffff),
  outside: color(0xffffff),
  inline: false,
  loose: false,
  room: Number.POSITIVE_INFINITY,
  clipped: false,
  tinted: false,
  covering: false,
  unsure: false,
};
/** リンクの文字は、周りの文字の色を引き継がない。 */
const LINK_COLOR = color(0x0000ee);

/** これより小さい文字は読めない。 */
const MIN_FONT_PX = 5;
/** 文字の大きさがこの範囲になければ、読めないおそれがある。 */
const USUAL_FONT_PX = [8, 200] as const;
/** これより薄い文字は読めない。 */
const MIN_ALPHA = 0.1;
/** 背景との差が、赤、緑、青のどれでもこの値までなら、見分けられない。 */
const SAME_COLOR = 16;
/** 背景との明るさの差がこれより小さければ、読めないおそれがある。 */
const FAINT = 40;
/** これより小さい枠や行には、文字が入らない。 */
const MIN_BOX_PX = 8;
/** 行の高さがこれより小さければ、上下の行が重なる。 */
const MIN_LINE_PX = 10;
/** 動かして見せる枠がこれより小さければ、中の文字に気づかないおそれがある。 */
const MIN_SCROLL_PX = 100;
/** これより大きい枠では、文字が画面の外に出るおそれがある。 */
const MAX_BOX_PX = 2_000;
/** ふつうの文章の字下げなどでは、これより大きくずらさない。 */
const MAX_PULLED = 50;
const MAX_PUSHED = 1_000;
/** これより長い書式の値は、調べるのに時間がかかり得るので、`TOO_LONG` に置き換えて、分からないものとして扱う。 */
const MAX_VALUE = 200;
const TOO_LONG = "?";

/** この見え方の文字を、人が画面で読めるか。 */
export function readability(look: Look): "readable" | "unsure" | "hidden" {
  const size = look.fontPx * look.zoom;
  if (!isShown(look) || size < MIN_FONT_PX) return "hidden";
  const contrast = contrastOn(look.background, look);
  if (contrast === "none") return look.tinted ? "unsure" : "hidden";
  const [small, large] = USUAL_FONT_PX;
  if (look.unsure || size < small || size > large) return "unsure";
  return contrast === "clear" && (!look.loose || contrastOn(look.outside, look) === "clear") ? "readable" : "unsure";
}

/** 文字の色が、背景の色からどれだけ離れているか。 */
function contrastOn(below: Color | null, { fill, color, opacity }: Look): "clear" | "faint" | "none" {
  const paint = fill ?? color;
  if (paint && paint.alpha * opacity < MIN_ALPHA) return "none";
  if (!paint || !below) return "faint";
  const text = over({ rgb: paint.rgb, alpha: paint.alpha * opacity }, below).rgb;
  if (text.every((value, i) => Math.abs(value - (below.rgb[i] ?? 0)) <= SAME_COLOR)) return "none";
  return Math.abs(brightness(text) - brightness(below.rgb)) < FAINT ? "faint" : "clear";
}

const brightness = ([r, g, b]: Color["rgb"]) => 0.299 * r + 0.587 * g + 0.114 * b;

/** 画像など、文字の大きさや色によらないものが見えるか。 */
export function isShown({ visible, opacity, zoom }: Look): boolean {
  return visible && opacity >= MIN_ALPHA && zoom >= MIN_ALPHA;
}

/** 中の文字が、読める形で画面に出ることのない要素。 */
const NEVER_SHOWN = new Set(["progress", "meter", "mphantom"]);
/** 中の文字の一部だけが画面に出たり、文字の並びが変わったりする要素。 */
const PARTLY_SHOWN = new Set(["select", "textarea", "marquee", "math", "bdo"]);
/** 文字の色や大きさを変える属性のうち、中身を調べないもの。 */
const ODD_ATTRIBUTES = ["mathcolor", "mathsize", "mathbackground", "scriptlevel"];
/** `bgcolor` で背景の色が変わり、中の文字に合わせて広がる要素。 */
const TABLE_PART = new Set(["body", "table", "thead", "tbody", "tfoot", "tr", "td", "th"]);
/** 広く使われている部品で、文字を隠したり、白くしたりするクラス。 */
const HIDING_CLASS = new RegExp(
  `^(?:${[
    "hid(?:e|den)|invisible|collapse|fade|d-(?:[a-z]+-)?none|opacity-0|text-(?:hide|white|light|transparent)",
    "sr-only.*|visually-?hidden.*|screen-reader.*|off-?screen|ui-helper-hidden.*",
    "modal|toast|tooltip|popover|dropdown-menu|offcanvas|tab-pane|carousel-item",
  ].join("|")})$`,
);

/** 要素の見え方。中身ごと隠れていて、子の書式では見えるようにならなければ null。 */
export function lookOf(element: Element, parent: Look): Look | null {
  const { tagName } = element;
  const has = (name: string) => attribute(element, name) !== undefined;
  const word = (name: string) => attribute(element, name)?.trim().toLowerCase() ?? "";
  if (has("hidden") || has("popover") || NEVER_SHOWN.has(tagName)) return null;
  if (tagName === "dialog" && !has("open")) return null;
  const { style, tricky } = declarations(attribute(element, "style") ?? "");
  const given = (name: string) => style.findLast(([key]) => key === name)?.[1];
  const display = given("display") ?? (BLOCK.has(tagName) ? "block" : "inline");
  const inline = display === "inline" && /^(?:none)?$/.test(given("float") ?? "");
  // 行の中の要素に塗った背景が、その中にある段落などの後ろにも出るかは、まわりの書式で変わる。
  const start = parent.inline && !inline ? { ...parent, background: null, inline: false } : parent;
  let look: Look = tagName === "a" && has("href") ? { ...start, color: LINK_COLOR } : start;
  const apply = (effect: Exclude<Effect, "hidden">) => {
    look = { ...look, ...(effect === "unsure" ? { unsure: true } : effect) };
  };
  if (tricky || PARTLY_SHOWN.has(tagName) || ODD_ATTRIBUTES.some(has)) apply("unsure");
  if (word("dir") === "rtl" || (tagName === "table" && word("align") === "right")) apply("unsure");
  const classes = word("class").split(/\s+/).filter(Boolean);
  if (classes.length > 0) apply({ tinted: true });
  if (classes.some((name) => HIDING_CLASS.test(name))) apply("unsure");
  if (has("background")) apply({ background: null });
  if (has("bgcolor") && TABLE_PART.has(tagName)) apply(painted(attributeColor(word("bgcolor")), start.background));
  if (tagName === "font" && has("color")) apply({ color: attributeColor(word("color")) });
  if (tagName === "body" && has("text")) apply({ color: attributeColor(word("text")) });
  if (tagName === "font" && SYMBOLS.test(word("face"))) apply("unsure");

  const placed = !/^(?:static)?$/.test(given("position") ?? "");
  const values = new Map<string, string>();
  for (const [name, value] of style) {
    const effect = effectOf(name, value, look, start);
    if (effect === "hidden") {
      if (placed || !PLACED_ONLY.test(name)) return null;
      apply("unsure");
      continue;
    }
    apply(effect);
    if (effect === "unsure" || Object.keys(effect).length === 0) continue;
    // 同じ書式を違う値で重ねたものは、どれが効くかを見極めない。
    const group = /^(?:font|background)/.exec(name)?.[0] ?? name;
    if (values.has(group) && values.get(group) !== value) apply("unsure");
    values.set(group, value);
  }

  // 大きさを決めた箱は、文字に合わせて広がらない。表の欄だけは、最大の大きさを決めなければ広がる。
  const fixed = TABLE_PART.has(tagName) ? /^max-/ : BOX_SIZE;
  const sizes = style.filter(([name]) => BOX_SIZE.test(name) && fixed.test(name)).map(([, value]) => value);
  const own = Math.min(...sizes.map((value) => pixels(value) ?? Number.POSITIVE_INFINITY));
  const clips = style.some(([name, value]) => /^overflow(?:-[xy])?$/.test(name) && !value.startsWith("visible"));
  if (clips && own <= 1) return null;
  const room = Math.min(parent.room, own);
  const clipped = parent.clipped || clips;
  if (clipped && room < MIN_SCROLL_PX) apply("unsure");
  const { background } = look;
  if (background !== start.background) {
    const sized = room < MIN_SCROLL_PX || sizes.some((value) => /\d(?!.*%)/.test(value));
    const loose = sized || given("text-indent")?.startsWith("-") === true;
    apply({ outside: start.background, inline, loose });
  }
  return { ...look, room, clipped };
}

/** `style` を、名前と値の組に分ける。`tricky` は、ブラウザーと同じようには分けられないおそれのある書き方か。 */
function declarations(text: string): { style: [name: string, value: string][]; tricky: boolean } {
  const parts = text
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ")
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex) => codePoint(Number.parseInt(hex, 16)))
    .replace(/\\(.)/g, "$1")
    .toLowerCase()
    .split(";");
  const style = parts
    .map((part): [string, string] => {
      const at = part.indexOf(":");
      const value = part.slice(at + 1).trim();
      const known = value.length > MAX_VALUE ? TOO_LONG : value.replace(/\s*!\s*important$/, "");
      return [part.slice(0, Math.max(0, at)).trim(), known];
    })
    .filter(([name, value]) => name !== "" && value !== "");
  const odd = (part: string, mark: string) => part.split(mark).length % 2 === 0;
  const tricky =
    /[\\{}]|\/\*/.test(text) ||
    parts.some((part) => odd(part, '"') || odd(part, "'") || part.split("(").length !== part.split(")").length);
  return { style, tricky };
}

const codePoint = (value: number) => (value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : "");

/** どんな値でも、文字を読めなくすることのない書式。 */
const HARMLESS = new RegExp(
  `^(?:${[
    // 値を付けるだけの名前と、Wordなどから貼り付けた文章にある書式
    "--.*|mso-.*|tab-(?:stops|interval)|layout-grid.*|punctuation-.*|page|orphans|widows|(?:page-)?break-.*",
    "font-(?:weight|style|stretch|kerning|variant.*|(?:feature|variation)-settings|optical-sizing|synthesis.*)",
    "text-(?:align.*|transform|justify.*|wrap.*|rendering|underline-position|emphasis.*|autospace|overflow)",
    "text-decoration-skip.*|white-space.*|word-(?:break|wrap)|overflow-wrap|line-break|hyphens",
    "-webkit-(?:text-decorations.*|font-smoothing|tap-highlight-color|user-.*)|user-select",
    "border-collapse|border-(?:[a-z]+-)*(?:color|style|radius)|box-sizing|list-style.*|table-layout|caption-side",
    "empty-cells|clear|object-(?:fit|position)|background-(?:attachment|origin|position.*|repeat|size)",
    "cursor|pointer-events|touch-action|resize|scroll-.*|overscroll-.*|will-change|caret-color|accent-color",
    "transition.*|outline-(?:color|style)|-webkit-text-stroke-color",
  ].join("|")})$`,
);
/** 文字を右や下へ押し出すことのある、枠や間の幅。 */
const SPACING =
  /^(?:border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-width)?|border-spacing|vertical-align|(?:row-|column-)?gap)$/;
/** 文字の始まる位置を動かす書式。 */
const SHIFT =
  /^(?:left|top|text-indent|inset(?:-(?:block|inline)(?:-start)?)?|(?:margin|padding)(?:-(?:left|top|(?:block|inline)(?:-start)?))?)$/;
/** 文字の後ろに空ける余白。 */
const AFTER = /^(?:margin|padding)-(?:right|bottom|(?:block|inline)-end)$/;
const BOX_SIZE = /^(?:max-)?(?:width|height|inline-size|block-size)$/;
/** `position` がなければ効かない書式。 */
const PLACED_ONLY = /^(?:left|top|inset.*|clip)$/;
/** 何も指定しないのと同じ値。 */
const NO_EFFECT = /^(?:none|normal|auto|initial|unset)$/;
/** 何も指定しないのと同じ値でも、外側の要素やほかの指定を打ち消すことのある書式。 */
const RESETTABLE = /^(?:all|visibility|color|-webkit-text-fill-color|font|font-size|background|background-color)$/;

function effectOf(name: string, value: string, look: Look, parent: Look): Effect {
  if (HARMLESS.test(name)) return {};
  if (value === TOO_LONG) return "unsure";
  if (NO_EFFECT.test(value) && !RESETTABLE.test(name)) return name === "display" && value === "none" ? "hidden" : {};
  if (SPACING.test(name)) return moved(lengthsIn(value), look);
  if (SHIFT.test(name)) return moved(value.split(/\s+/), look, PLACED_ONLY.test(name));
  if (AFTER.test(name)) {
    if (!isWithin(value, -MAX_PULLED, MAX_PUSHED)) return "unsure";
    return value.startsWith("-") ? { loose: true } : {};
  }
  if (BOX_SIZE.test(name)) {
    return /^(?:min|max|fit)-content$/.test(value) || isWithin(value, MIN_BOX_PX, MAX_BOX_PX) ? {} : "unsure";
  }
  const inherits = value === "inherit" || value === "unset";
  switch (name) {
    case "display":
      if (/^table-column/.test(value)) return "hidden";
      return DISPLAY.test(value) ? {} : "unsure";
    case "visibility":
      if (inherits) return { visible: parent.visible };
      if (/^(?:hidden|collapse)$/.test(value)) return { visible: false };
      return /^(?:visible|initial)$/.test(value) ? { visible: true } : "unsure";
    case "content-visibility":
      return value === "hidden" ? "hidden" : value === "visible" ? {} : "unsure";
    case "position":
      return /^(?:static|relative|inherit)$/.test(value) ? {} : { unsure: true, covering: true };
    case "float":
      return value === "left" ? { loose: true } : "unsure";
    case "direction":
      return /^(?:ltr|inherit)$/.test(value) ? {} : "unsure";
    case "opacity": {
      const by = ratio(value);
      return by === null ? "unsure" : { opacity: look.opacity * Math.min(1, Math.max(0, by)) };
    }
    case "filter":
      // 透明にするほかに、色を変えて読めなくする書き方もある。
      return (ratio(/opacity\(\s*([^()\s]*)\s*\)/.exec(value)?.[1] ?? "") ?? 1) < MIN_ALPHA ? { opacity: 0 } : "unsure";
    case "zoom":
      return scaled([value], look, 3);
    case "scale":
      return scaled(value.split(/\s+/), look);
    case "transform":
      return transformed(value, look);
    case "translate":
      return shifted(value.split(/\s+/), look);
    case "right":
    case "bottom":
      return isWithin(value, -MAX_PULLED, MAX_PULLED) ? { loose: true } : "unsure";
    case "min-width":
    case "min-height":
      return isWithin(value, 0, MAX_BOX_PX) ? {} : "unsure";
    case "overflow":
    case "overflow-x":
    case "overflow-y":
      // 切り取らずに、動かして読める指定なら、枠の大きさだけを確かめる。
      return /^(?:(?:visible|auto|scroll|inherit)\s*)+$/.test(value) ? {} : "unsure";
    case "line-height":
      return isWithin(
        value.replace(/^([\d.]+)(%?)$/, (_, n, percent) => `${percent ? n / 100 : n}em`),
        MIN_LINE_PX,
        200,
      )
        ? {}
        : "unsure";
    case "letter-spacing":
    case "word-spacing":
      return isWithin(value, -2, MAX_PULLED) ? {} : "unsure";
    case "tab-size":
      return /^\d$/.test(value) ? {} : "unsure";
    case "clip": {
      const [top, right, bottom, left] = (/^rect\(([^)]*)\)/.exec(value)?.[1] ?? "")
        .split(/[\s,]+/)
        .map((part) => pixels(part) ?? Number.NaN);
      return Number(right) - Number(left) <= 1 || Number(bottom) - Number(top) <= 1 ? "hidden" : "unsure";
    }
    case "clip-path":
      return Number(/^inset\(\s*([\d.]+)%/.exec(value)?.[1] ?? 0) >= 50 ||
        /^(?:circle|ellipse)\(\s*0(?![\d.])/.test(value) ||
        /^polygon\((?:[\s,]|0(?![\d.])(?:px|%)?)*\)/.test(value)
        ? "hidden"
        : "unsure";
    case "z-index":
      return /^(?:inherit|\d+)$/.test(value) ? {} : "unsure";
    case "text-shadow":
      return { tinted: true };
    case "color":
      return { color: inherits || value === "currentcolor" ? parent.color : styleColor(value) };
    case "-webkit-text-fill-color": {
      if (inherits) return { fill: parent.fill };
      if (/^(?:currentcolor|initial)$/.test(value)) return { fill: null };
      const fill = styleColor(value);
      return fill ? { fill } : "unsure";
    }
    case "font-size":
    case "font": {
      if (inherits) return { fontPx: parent.fontPx };
      const size = name === "font" ? /(?:^|\s)(0|[\d.]+(?:[a-z]+|%))(?=[\s/]|$)/.exec(value)?.[1] : value;
      const fontPx = fontSize(size ?? "", parent.fontPx);
      return fontPx === null || fontPx < 0 || SYMBOLS.test(value) ? "unsure" : { fontPx };
    }
    case "font-family":
      return SYMBOLS.test(value) ? "unsure" : {};
    case "background":
    case "background-color":
    case "background-image":
      return inherits || /^(?:none|initial|transparent)$/.test(value)
        ? { background: parent.background }
        : behind(value, parent.background);
    case "background-clip":
      return value.includes("text") ? "unsure" : {};
    case "text-decoration":
    case "text-decoration-line":
    case "text-decoration-style":
    case "text-decoration-color":
    case "text-decoration-thickness":
    case "-webkit-text-stroke":
    case "-webkit-text-stroke-width":
    case "outline":
    case "outline-width":
      // 太い線は、文字の上に重なる。
      return /(?:^|[\s,])(?!0(?![\d.]))[\d.]+[a-z%]|thick|calc|var/.test(value) ? "unsure" : {};
    case "box-shadow":
    case "border-image":
    case "border-image-source":
      // 枠の内側に広がる影や画像は、背景の色を変える。
      return /inset|url|gradient|image|var/.test(value) ? "unsure" : {};
    default:
      return "unsure";
  }
}

/** 中の文字を画面に出す `display` の値。 */
const DISPLAY = /^(?:inherit|inline|flow-root|list-item|table-[a-z-]+|(?:inline-)?(?:block|flex|grid|table))$/;

/** 拡大や縮小の割合を、外側の分に掛ける。負の値は文字を裏返し、大きすぎる値は文字を画面の外へ出す。 */
function scaled(parts: readonly string[], look: Look, max = 1): Effect {
  const by = parts.map((part) => ratio(part) ?? -1);
  return by.every((value) => value >= 0 && value <= max) ? { zoom: look.zoom * Math.min(...by) } : "unsure";
}

/** 位置のずれを、外側の分に足す。左や上に外れた文字は、動かしても読めない。 */
function moved(parts: readonly string[], look: Look, box = false): Effect {
  let { pulled, pushed } = look;
  for (const part of parts) {
    const px = NO_EFFECT.test(part) || part === "inherit" ? 0 : pixels(part);
    if (px === null) return "unsure";
    if (px < 0) pulled -= px;
    else pushed += px;
  }
  if (pulled === look.pulled && pushed === look.pushed) return {};
  if (pulled - pushed >= 200 || pushed >= 5_000) return "hidden";
  const far = pulled > MAX_PULLED;
  // 押し出すだけの余白なら、外側の箱も一緒に広がる。
  const loose = look.loose || box || pulled > look.pulled;
  return {
    pulled,
    pushed,
    loose,
    ...(far ? { covering: true } : {}),
    ...(far || pushed >= MAX_PUSHED ? { unsure: true } : {}),
  };
}

/** 自分の大きさに対する割合で動かすときは、どれだけずれるかが分からない。 */
const shifted = (parts: readonly string[], look: Look): Effect =>
  parts.some((part) => part.endsWith("%") && pixels(part) !== 0) ? "unsure" : moved(parts, look, true);

function transformed(value: string, look: Look): Effect {
  const rest = value.replace(/[a-z0-9]+\([^()]*\)/g, "").trim();
  let result: Partial<Look> = rest ? { unsure: true } : {};
  for (const [, kind = "", args = ""] of value.matchAll(/([a-z0-9]+)\(([^()]*)\)/g)) {
    const parts = args.split(",").map((part) => part.trim());
    let effect: Effect = "unsure";
    if (/^scale(?:3d|x|y|z)?$/.test(kind)) effect = scaled(parts, { ...look, ...result });
    else if (/^translate(?:3d|x|y|z)?$/.test(kind)) effect = shifted(parts, { ...look, ...result });
    if (effect === "hidden") return effect;
    result = { ...result, ...(effect === "unsure" ? { unsure: true } : effect) };
  }
  return result;
}

const UNITS: Record<string, number> = {
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 37.8,
  mm: 3.78,
  q: 0.945,
  em: 16,
  rem: 16,
  ex: 8,
  ch: 8,
  vw: 12.8,
  vh: 7.2,
  vmin: 7.2,
  vmax: 12.8,
  // 100%は、文章の幅にあたる。
  "%": 10,
};

/** 長さをおよそのピクセル数に直す。読めない値は null。 */
function pixels(value: string): number | null {
  const [, number, unit = ""] = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z]*|%)$/.exec(value) ?? [];
  if (number === undefined) return null;
  if (Number(number) === 0) return 0;
  const scale = UNITS[unit];
  return scale === undefined ? null : Number(number) * scale;
}

function isWithin(value: string, min: number, max: number): boolean {
  const px = pixels(value);
  return value === "inherit" || (px !== null && px >= min && px <= max);
}

/** 線の種類や色などと並べて書かれた長さ。 */
function lengthsIn(value: string): string[] {
  const rest = value.replace(/(?:rgb|hsl)a?\([^()]*\)|#[0-9a-f]+/g, "");
  return rest.split(/\s+/).filter((part) => !/^[a-z-]*$/.test(part));
}

/** 数か割合。読めない値は null。 */
function ratio(value: string): number | null {
  const [, number, percent] = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%?)$/.exec(value) ?? [];
  return number === undefined ? null : Number(number) / (percent ? 100 : 1);
}

function fontSize(value: string, parentPx: number): number | null {
  if (/^(?:xx?-|xxx-)?(?:small|large)$|^medium$|^initial$/.test(value)) return PAGE_LOOK.fontPx;
  if (value === "smaller" || value === "larger") return parentPx * (value === "smaller" ? 0.83 : 1.2);
  const [, number, unit] = /^([\d.]+)(em|%)$/.exec(value) ?? [];
  if (number !== undefined) return (Number(number) * parentPx) / (unit === "%" ? 100 : 1);
  return pixels(value);
}

/** 英字が記号の形で出る書体。Segoe UI Symbolは、英字もふつうに読めるので除く。 */
const SYMBOLS = /wingdings|webdings|marlett|dingbats|(?<!segoe ui )symbol/;

/** 背景に色を塗った後の見え方。`below` は、塗る前に見えていた色。 */
function painted(found: Color | null, below: Color | null): Partial<Look> {
  if (!found || found.alpha === 1) return { background: found };
  return { background: below && (found.alpha === 0 ? below : over(found, below)) };
}

/** 背景の指定のうち、色や画像のほかに書ける語。 */
const BACKGROUND_WORD =
  /^(?:none|no-repeat|repeat(?:-[xy])?|scroll|fixed|local|left|right|top|bottom|center|cover|contain|(?:border|padding|content)-box|\/|[\d.]+(?:px|pt|em|%)?)$/;

function behind(value: string, below: Color | null): Effect {
  if (/url\(|gradient\(|image/.test(value)) return { background: null };
  const words = value.split(/\s+(?![^(]*\))/).filter((word) => !BACKGROUND_WORD.test(word));
  const [word] = words;
  return words.length === 1 && word !== undefined ? painted(styleColor(word), below) : "unsure";
}

/** 色の名前と値。 */
const NAMED = new Map(
  `aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000
  blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00
  chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b
  darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b
  darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a
  darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1
  darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff
  firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700
  goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4
  indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00
  lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3
  lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa
  lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32
  linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3
  mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc
  mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead
  navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6
  palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9
  peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f
  royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d
  silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f
  steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3
  white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32
  window ffffff canvas ffffff windowtext 000000 canvastext 000000 initial 000000`
    .trim()
    .split(/\n\s*/)
    .flatMap((line) => [...line.matchAll(/(\w+) ([0-9a-f]{6})/g)])
    .map(([, name = "", hex = ""]) => [name, color(Number.parseInt(hex, 16))] as const),
);

/** 属性に書かれた色。`#` は省ける。 */
const attributeColor = (value: string): Color | null =>
  NAMED.get(value) ?? hexColor(value.replace(/^#?(?=(?:[0-9a-f]{3}){1,2}$)/, "#"));

/** 書式に書かれた色。 */
function styleColor(value: string): Color | null {
  if (value === "transparent") return color(0, 0);
  const named = NAMED.get(value) ?? hexColor(value);
  if (named) return named;
  const [, kind, args = ""] = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(value) ?? [];
  const parts = args.split(/[\s,/]+/).filter(Boolean);
  const [a = null, b = null, c = null, alpha = 1] = parts.map((part) => ratio(part.replace(/deg$/, "")));
  if (!kind || parts.length > 4 || a === null || b === null || c === null || alpha === null) return null;
  if (kind === "rgb") {
    const level = (value: number, i: number) =>
      Math.min(255, Math.max(0, parts[i]?.endsWith("%") ? value * 255 : value));
    return { rgb: [level(a, 0), level(b, 1), level(c, 2)], alpha };
  }
  if (!parts[1]?.endsWith("%") || !parts[2]?.endsWith("%")) return null;
  const level = (n: number) => {
    const k = (((n + a / 30) % 12) + 12) % 12;
    return 255 * (c - b * Math.min(c, 1 - c) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return { rgb: [level(0), level(8), level(4)], alpha };
}

function hexColor(value: string): Color | null {
  const [, hex] = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value) ?? [];
  if (!hex) return null;
  const full = hex.length <= 4 ? hex.replace(/./g, "$&$&") : hex;
  return color(Number.parseInt(full.slice(0, 6), 16), Number.parseInt(full.slice(6) || "ff", 16) / 255);
}

/** 透けた色を、背景に重ねたときの見え方。 */
function over(top: Color, below: Color): Color {
  const alpha = Math.min(1, Math.max(0, top.alpha));
  const [r, g, b] = top.rgb.map((value, i) => value * alpha + (below.rgb[i] ?? 0) * (1 - alpha));
  return { rgb: [r ?? 0, g ?? 0, b ?? 0], alpha: 1 };
}
