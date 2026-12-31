/** 画面に出ない文字。空白として働くものは含めない。 */
const INVISIBLE = /(?![\t\n\v\f\r])[\p{Cc}\p{Cf}\p{DI}]/gu;
/** 画面に出ない文字のうち、絵文字や異体字、数式、文章の貼り付けなどで、ふつうの文章にも入るもの。 */
const COMMON = /[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]|\u034f|[\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/u;

const CHECK_ON_SCREEN = "大事な内容は、本人に画面で確かめてもらってください。";
export const HIDDEN_TEXT_WARNING = `画面で読めない文字があったため、省きました。${CHECK_ON_SCREEN}`;
export const UNSURE_TEXT_WARNING = `書式が特殊で、画面で読めるか分からない文字があります。${CHECK_ON_SCREEN}`;

export interface VisibleText {
  text: string;
  /** ふつうの文章には入らない、見えない文字があったか。人に見えない指示を紛れ込ませるのに使われることがある。 */
  suspicious: boolean;
}

/** 画面に出ない文字を除く。本人が画面で確かめられないものを、AIにだけ読ませないため（COM-05）。 */
export function removeInvisible(text: string): VisibleText {
  let suspicious = false;
  const visible = text.replace(INVISIBLE, (char) => {
    if (!COMMON.test(char)) suspicious = true;
    return "";
  });
  return { text: visible, suspicious };
}

/** 端末の1行に表示する文字に直す。端末を操作する制御文字や改行を、そのまま出さない。 */
export function oneLine(text: string): string {
  return removeInvisible(text).text.replace(/\s+/g, " ").trim();
}
