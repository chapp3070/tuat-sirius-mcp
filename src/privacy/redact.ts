import { removeInvisible } from "../text.ts";
import type { InfoKind, Policy } from "./policy.ts";

export interface Identity {
  /** 氏名の表し方。 */
  readonly names: readonly string[];
  /** 学籍番号やTUAT-ID。 */
  readonly ids: readonly string[];
}

const LOCAL_PART = "[a-z0-9._%+-]{1,64}";
const DOMAIN = "(?:[a-z0-9-]{1,63}\\.){1,8}";
/** 終わりの区切りが数字のものは、ソフトウェアの版や時刻なので、メールアドレスとはみなさない。 */
const EMAIL = new RegExp(`${LOCAL_PART}@${DOMAIN}(?:xn--[a-z0-9-]{1,59}|[a-z]{2,63})`, "g");
/** 「@」の前後に空白を入れたもの。プログラムの式に当てないように、よくある終わりの語に限る。 */
const SPACED_EMAIL = new RegExp(`${LOCAL_PART}(?:[ \\t]@[ \\t]?|@[ \\t])${DOMAIN}(?:jp|com|net|org|edu)(?![a-z])`, "g");
/** これより短い数字の並びは、偶然の一致を避けるために伏せない。 */
const MIN_ID_DIGITS = 6;
/** URLの中の文字は、何度か重ねて符号化されていることがある。 */
const MAX_DECODE = 3;

interface Pattern {
  regex: RegExp;
  label: string;
  kind: InfoKind | null;
}

const ID_LABEL = "［本人のID］";
const NAME_LABEL = "［本人の氏名］";

export interface Redactor {
  /** 中にあるすべての文字列から、画面に出ない文字と、伏せる対象を除く。 */
  redact<T>(value: T): T;
  /** これまでに伏せた情報の種類。 */
  readonly hidden: ReadonlySet<InfoKind>;
  /** 人に見えない指示などに使われる文字を、これまでに除いたか。 */
  readonly hiddenTextRemoved: boolean;
}

/**
 * 本人の氏名、学籍番号、TUAT-IDと、メールアドレスの形をした文字列を伏せる（PRIV-05）。
 * 全角と半角、大文字と小文字、よくある異体字、途中の空白、姓と名の順や間の記号の違いは、同じものとして扱う。
 * 姓だけ、読みがな、ローマ字の氏名など、LMSの登録と違う書き方までは見つけられない。
 */
export function createRedactor(identity: Identity | null, policy: Policy): Redactor {
  const hidden = new Set<InfoKind>();
  let hiddenTextRemoved = false;
  const patterns: Pattern[] = [EMAIL, SPACED_EMAIL].map((regex) => ({
    regex,
    label: "［メールアドレス］",
    kind: null,
  }));
  const idDigits: string[] = [];
  if (identity && !policy.kinds.student_id) {
    for (const id of identity.ids) {
      const plain = plainText(id);
      if (plain.length >= MIN_ID_DIGITS) {
        const regex = new RegExp([...plain].map(escapeRegex).join("[\\s\\p{Pd}_.・/\u2212\u30fc]{0,2}"), "gu");
        patterns.push({ regex, label: ID_LABEL, kind: "student_id" });
      }
      const digits = plain.replace(/\D/g, "");
      if (digits.length >= MIN_ID_DIGITS) idDigits.push(digits);
    }
  }
  if (identity && !policy.kinds.own_name) {
    for (const name of new Set(identity.names.map(plainText))) {
      const words = name.split(/[\s,]+/).filter(Boolean);
      if (words.join("").length < 2) continue;
      for (const order of orders(words)) {
        patterns.push({ regex: nameRegex(order), label: NAME_LABEL, kind: "own_name" });
      }
    }
  }

  /** 見えない文字を除いた後の文字列から、伏せる対象を除く。 */
  const cover = (original: string): string => {
    const { text, at } = fold(original);
    const spans: { from: number; to: number; label: string; kind: InfoKind | null }[] = [];
    for (const { regex, label, kind } of patterns) {
      for (const match of text.matchAll(regex)) {
        spans.push({ from: match.index, to: match.index + match[0].length, label, kind });
      }
    }
    // 学籍番号は、LMSのIDの一部だけが書かれていることもある。
    if (idDigits.length > 0) {
      for (const match of text.matchAll(/\d{6,}/g)) {
        if (idDigits.some((id) => id.includes(match[0]) || match[0].includes(id))) {
          spans.push({
            from: match.index,
            to: match.index + match[0].length,
            label: ID_LABEL,
            kind: "student_id",
          });
        }
      }
    }
    if (spans.length === 0) return original;
    spans.sort((a, b) => a.from - b.from || b.to - a.to);
    let result = "";
    let done = 0;
    for (const span of spans) {
      if (span.kind) hidden.add(span.kind);
      if (span.from < done) {
        done = Math.max(done, span.to);
        continue;
      }
      result += original.slice(at[done], at[span.from]) + span.label;
      done = span.to;
    }
    return result + original.slice(at[done]);
  };

  /**
   * URLの引数のように符号化された語は、元に戻しても調べる。伏せるものがあれば、戻した形で返す。
   * 部分によって重ねた数が違うことがあるので、伏せるものを見つけた後も、最後まで戻す。
   */
  const coverEncoded = (word: string): string => {
    let decoded = word;
    let found = false;
    for (let i = 0; i < MAX_DECODE && /%[0-9a-f]{2}/i.test(decoded); i += 1) {
      decoded = removeInvisible(percentDecode(decoded)).text;
      const covered = cover(decoded);
      found ||= covered !== decoded;
      decoded = covered;
    }
    return found ? decoded : word;
  };

  const redactText = (original: string): string => {
    const { text, suspicious } = removeInvisible(original);
    if (suspicious) hiddenTextRemoved = true;
    const covered = cover(text);
    return covered.includes("%") ? covered.split(/(\s+)/).map(coverEncoded).join("") : covered;
  };

  const redact = (value: unknown): unknown => {
    if (typeof value === "string") return redactText(value);
    if (Array.isArray(value)) return value.map(redact);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
    }
    return value;
  };
  return {
    redact: <T>(value: T) => redact(value) as T,
    hidden,
    get hiddenTextRemoved() {
      return hiddenTextRemoved;
    },
  };
}

const escapeRegex = (char: string) => char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const isLatin = (char: string | undefined) => char !== undefined && /\p{Script=Latin}/u.test(char);

/**
 * 姓と名の順は、書く人や言語によって違う。始まりの語を変えた順と、その逆順を並べる。
 * どの語も漢字1字の氏名は、逆にすると「森林」のようなふつうの語になりやすいので、LMSに登録された順だけにする。
 */
function orders(words: readonly string[]): (readonly string[])[] {
  if (words.every((word) => [...word].length === 1 && !isLatin(word))) return [words];
  const turned = words.map((_, i) => [...words.slice(i), ...words.slice(0, i)]);
  const all = [...turned, ...turned.map((order) => order.toReversed())];
  return [...new Map(all.map((order) => [order.join(" "), order])).values()];
}

/** 字や語のすぐ後に、かっこに入れて書かれた読みがな。ふりがなも、この形にしてAIに渡す。 */
const READING = "(?:\\s*\\([\\p{Script=Hiragana}\\p{Script=Katakana}ー\\s]{1,20}\\))?";
/** 語の間に入り得る記号。文の区切りになる「。」や「、」は、続きの文の別の語とつながらないように、含めない。 */
const BETWEEN_WORDS = "(?:\\s*[\\p{Pd}\\p{Ps}\\p{Pe}\\p{Pi}\\p{Pf}_,・·/\\\\|+.:;&='\"~〜<>*#]){0,3}\\s*";

/** ローマ字の氏名は、別の単語の一部に当たらないように、前後の区切りも確かめる。 */
function nameRegex(words: readonly string[]): RegExp {
  const word = (text: string) =>
    [...text].reduce((done, char, i, chars) => {
      const gap = i === 0 || (isLatin(chars[i - 1]) && isLatin(char)) ? "" : `${READING}\\s*`;
      return done + gap + escapeRegex(char);
    }, "");
  const before = isLatin([...(words[0] ?? "")][0]) ? "(?<!\\p{Script=Latin})" : "";
  const after = isLatin([...(words.at(-1) ?? "")].at(-1)) ? "(?!\\p{Script=Latin})" : "";
  return new RegExp(before + words.map(word).join(READING + BETWEEN_WORDS) + after + READING, "gu");
}

/** 壊れた符号があっても止まらない、URLの復号。 */
function percentDecode(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8"));
}

/** 氏名によく出て、LMSの登録と書き方が違うことの多い漢字。組の初めの字にそろえる。 */
const VARIANTS = new Map(
  `高髙 崎﨑碕嵜 浜濱濵 辺邊邉 斎斉齋齊 沢澤 広廣 国國 島嶋嶌㠀 桜櫻 竜龍 滝瀧 真眞 条條 来來 恵惠 徳德 鉄鐵 栄榮
  実實 寿壽 塩鹽 円圓 黒黑 曽曾 関關 渓溪 静靜 万萬 豊豐 槙槇 遥遙 凜凛 弥彌 礼禮 芦蘆 蔵藏 吉𠮷 土圡 柳栁 巌巖 亀龜
  鶴靏靍 富冨 峰峯 館舘 船舩 増增 頼賴 蒋蔣 薮藪籔 桧檜 篭籠 鴎鷗 郎郞 瑶瑤 尭堯 亘亙 穂穗 奥奧 壮壯 応應 伝傳 楽樂
  歩步 戸戶 教敎 清淸 青靑 強强 緑綠 録錄 鎮鎭 団團 彦彥 薫薰 勲勳 黄黃 横橫 与與 誉譽 涼凉 柏栢 桑桒 桝枡 顕顯 顔顏
  総總 聡聰 覚覺 学學 覧覽 稲稻 荘莊 蛍螢 晃晄 昇曻 秋穐秌 梅楳 杉椙 松枩 野埜 淵渕渊 坂阪 兎兔 児兒 藤籐 絵繪 経經
  継繼 縄繩 権權 検檢 桟棧 橋𣘺槗 毎每 氷冰 沖冲 浅淺 亜亞 悪惡 圧壓 囲圍 医醫 為爲 壱壹 隠隱 営營 衛衞 駅驛 縁緣
  艶艷 欧歐 殴毆 温溫 穏穩 仮假 価價 画畫 会會 壊壞 懐懷 概槪 拡擴 殻殼 岳嶽 渇渴 缶罐 巻卷 陥陷 勧勸 寛寬 歓歡 観觀
  気氣 帰歸 偽僞 戯戲 犠犧 旧舊 拠據 挙擧 虚虛 峡峽 挟挾 狭狹 郷鄕 暁曉 区區 駆驅 径徑 茎莖 掲揭 軽輕 鶏鷄 芸藝 撃擊
  研硏 県縣 倹儉 剣劍劔 険險 圏圈 献獻 験驗 厳嚴 効效 恒恆 鉱鑛 号號 砕碎 済濟 剤劑 雑雜 参參 蚕蠶 惨慘 賛贊 残殘
  糸絲 歯齒 辞辭 湿濕 写寫 釈釋 収收 従從 渋澁 獣獸 縦縱 粛肅 処處 緒緖 叙敍 将將 称稱 渉涉 焼燒 証證 奨奬 状狀 乗乘
  浄淨 剰剩 畳疊 壌壤 嬢孃 譲讓 醸釀 触觸 嘱囑 寝寢 慎愼 尽盡 図圖 粋粹 酔醉 随隨 髄髓 枢樞 数數 瀬瀨 声聲 窃竊 摂攝
  専專 戦戰 践踐 銭錢 潜潛 繊纖 禅禪 双雙 争爭 捜搜 挿插 巣巢 痩瘦 装裝 騒騷 臓臟 即卽 属屬 続續 堕墮 対對 体體 帯帶
  滞滯 台臺 択擇 担擔 単單 胆膽 断斷 弾彈 遅遲 痴癡 虫蟲 昼晝 鋳鑄 庁廳 徴徵 聴聽 勅敕 逓遞 点點 転轉 灯燈 当當 党黨
  盗盜 闘鬪 独獨 読讀 届屆 弐貳 悩惱 脳腦 覇霸 拝拜 廃廢 売賣 麦麥 発發 髪髮 抜拔 蛮蠻 秘祕 瓶甁 払拂 仏佛 併倂 並竝
  変變 弁辨瓣辯 宝寶寳 褒襃 翻飜 満滿 麺麵 黙默 訳譯 薬藥 予豫 余餘 揺搖 様樣 謡謠 乱亂 両兩 猟獵 涙淚 塁壘 励勵
  戻戾 霊靈 齢齡 暦曆 歴歷 恋戀 錬鍊 炉爐 労勞 楼樓 湾灣 晋晉 穣穰 祷禱 祢禰 繋繫 頬頰 填塡 蝋蠟 醤醬 掴摑 焔焰 莱萊
  蝉蟬 騨驒 迩邇 潅灌 麹麴 并幷 涛濤 砺礪 蛎蠣 壷壺 諌諫 侠俠 鴬鶯 鯵鰺 姫姬 昂昻 園薗 悦悅 尚尙 頴穎 栃杤 釜釡 角⻆
  圭珪 裕𥙿 喜㐂 晩晚 盃杯 皐皋 熙煕熈凞`
    .split(/\s+/)
    .flatMap((group) => {
      const [first = "", ...others] = [...group];
      return others.map((char) => [char, first] as const);
    }),
);

/** 文字と、それに付く濁点などの記号。記号だけが長く続く文章でも、短く区切って扱う。 */
const CLUSTER = /[^\p{M}\uff9e\uff9f][\p{M}\uff9e\uff9f]{0,8}|[\p{M}\uff9e\uff9f]{1,8}/gu;

/** 登録されている氏名と番号も、調べる文章と同じ形にそろえる。 */
const plainText = (registered: string) => fold(removeInvisible(registered).text).text.trim();

/** 表し方の違いをそろえた文字列と、元の文字列での位置の対応を返す。 */
function fold(original: string): { text: string; at: number[] } {
  const units: string[] = [];
  const at: number[] = [];
  for (const { 0: cluster, index } of original.matchAll(CLUSTER)) {
    for (const char of cluster.normalize("NFKC").toLowerCase()) {
      const unit = VARIANTS.get(char) ?? char;
      units.push(unit);
      for (let i = 0; i < unit.length; i += 1) at.push(index);
    }
  }
  at.push(original.length);
  return { text: units.join(""), at };
}
