import type { MockAssignment, StatusKind, World } from "./world.ts";

const STATUS: Record<"ja" | "en", Record<StatusKind, (at: string) => string>> = {
  ja: {
    not_started: () => "開始されていません",
    in_progress: () => "進行中",
    honor_pledge: () => "Honor Pledge Accepted",
    submitted: (at) => `提出日時 ${at}`,
    submitted_late: (at) => `提出日時 ${at} - 遅延`,
    resubmitted: (at) => `再提出済み ${at}`,
    returned: () => "返却されました",
    commented: () => "コメントされました",
    graded: () => "採点済み",
    resubmission_allowed: () => "Resubmission Allowed",
    changed_wording: () => "受領しました",
  },
  en: {
    not_started: () => "Not Started",
    in_progress: () => "In progress",
    honor_pledge: () => "Honor Pledge Accepted",
    submitted: (at) => `Submitted ${at}`,
    submitted_late: (at) => `Submitted ${at} - late`,
    resubmitted: (at) => `Re-submitted ${at}`,
    returned: () => "Returned",
    commented: () => "Commented",
    graded: () => "Graded",
    resubmission_allowed: () => "Resubmission Allowed",
    changed_wording: () => "Received",
  },
};

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function screenDate(epochMs: number, lang: "ja" | "en"): string {
  const options = { timeZone: "Asia/Tokyo", year: "numeric", day: "2-digit", minute: "2-digit" } as const;
  if (lang === "en") return new Date(epochMs).toLocaleString("en-US", { ...options, month: "short", hour: "numeric" });
  const part = Object.fromEntries(
    new Intl.DateTimeFormat("ja-JP", { ...options, month: "2-digit", hour: "numeric", hour12: false })
      .formatToParts(new Date(epochMs))
      .map((p) => [p.type, p.value]),
  );
  return `${part.year}/${part.month}/${part.day} ${part.hour}:${part.minute}`;
}

export interface ListView {
  siteId: string;
  placement: string;
  items: MockAssignment[];
  first: number;
  size: number;
}

/** 課題一覧の画面を、想定と違う形にする指定。 */
export interface ListTweak {
  total?: number;
  noHeaders?: boolean;
  /** 画面に出る日時を、日本時間からこれだけずらす。 */
  shiftMs?: number;
}

/** 課題一覧の画面。同じ表とページの表示が2回出るところまで、実物の構造に合わせる。 */
export function assignmentListPage(world: World, view: ListView, tweak: ListTweak = {}) {
  const { lang } = world;
  const date = (epochMs: number) => screenDate(epochMs + (tweak.shiftMs ?? 0), lang);
  const base = `/portal/site/${view.siteId}/tool/${view.placement}`;
  const shown = view.items.slice(view.first, view.first + view.size);
  if (view.items.length === 0) {
    const none = lang === "ja" ? "課題はありません。" : "There are none.";
    return page(lang, portlet(`<div class="sak-banner-info">${none}</div>`) + UNUSED_DIALOG);
  }
  const total = tweak.total ?? view.items.length;
  const label =
    lang === "ja"
      ? `${total} 件中 ${view.first + 1} - ${view.first + shown.length} 件を表示`
      : `Viewing ${view.first + 1} - ${view.first + shown.length} of ${total} items`;
  const last = view.first + view.size >= view.items.length;
  const headers = tweak.noHeaders ? () => "" : (name: string) => ` headers="${name}"`;
  const rows = shown.map((a) => {
    const reference = `/assignment/a/${view.siteId}/${a.id}`;
    const submission = `/assignment/s/${view.siteId}/${a.id}/${a.id.replace(/^./, "f")}`;
    const link =
      a.canSubmit || a.status === "not_started" || (a.status === "in_progress" && a.closeAt > Date.now())
        ? `${base}?assignmentReference=${encodeURIComponent(reference)}&panel=Main&sakai_action=doView_submission`
        : `${base}?submissionId=${encodeURIComponent(submission)}&panel=Main&sakai_action=doView_grade`;
    const status = STATUS[lang][a.status](a.submittedAt ? date(a.submittedAt) : "");
    return `<tr>
      <td${headers("attachments")}></td>
      <td${headers("title")} scope="row"><strong><a name="asnActionLink" href="${escapeHtml(link)}" title="${escapeHtml(a.title)}">${escapeHtml(a.title)}</a></strong></td>
      <td${headers("status")}><span class="highlight">${escapeHtml(status)}</span></td>
      <td${headers("openDate")} class="hidden-xs">${date(a.openAt)}</td>
      <td${headers("dueDate")}>${a.dueHidden ? "" : `<span class="highlight">${date(a.dueAt)}</span>`}</td>
    </tr>`;
  });
  const block = `
    <div class="sakai-table-pagerContainer"><div class="sakai-table-pagerLabel">${label}</div>
      <input type="submit" name="eventSubmit_doList_next" ${last ? "disabled" : ""} value="&gt;">
      <select name="selectPageSize"><option value="${view.size}" selected>${view.size}</option></select></div>
    <form name="listAssignmentsForm" method="post"><table class="table">
      <tr><th id="attachments"></th><th id="title">T</th><th id="status">S</th><th id="openDate">O</th><th id="dueDate">D</th></tr>
      ${rows.join("\n")}
      <tr><td class="peer-header" colspan="5">相互評価</td></tr>
    </table></form>`;
  return page(lang, portlet(block + block) + UNUSED_DIALOG);
}

/** 道具の画面の本文。 */
const portlet = (body: string) => `<div class="portletBody container-fluid">${body}</div>`;
/** どの画面にも入っている、使うまで見えないダイアログ。本文の外に、エラーの帯がある。 */
const UNUSED_DIALOG = `<div class="modal fade"><div class="modal-body"><div class="sak-banner-error">失敗しました</div></div></div>`;

export function page(lang: string, body: string): string {
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>LMS</title></head><body>${body}</body></html>`;
}

/** 断られるまで見えない警告。使っていない認証の方法のフォームにも入っている。 */
const WARNING = '<div class="message warning" style="display:none">Login failed.</div>';
/** 統合認証のフォームの動き。送っている間はボタンを押せない。画面を移らずに結果を受け取り、断られたら警告を出す。 */
const IDP_FORMS = `
      const at = (id) => document.getElementById(id);
      const show = (element, shown) => { element.style.display = shown ? "" : "none"; };
      const ask = (url, init) => fetch(url, init).then((answer) => (answer.ok ? answer.text() : null), () => null);
      const enable = (form, enabled) => { form.querySelector("button").disabled = !enabled; };
      const onSubmit = (form, run) => form.addEventListener("submit", (event) => {
        event.preventDefault();
        enable(form, false);
        run();
      });
      const send = async (form, url) => {
        const next = await ask(url, { method: "POST", body: new URLSearchParams(new FormData(form)) });
        if (next !== null) return location.assign(next);
        show(form.querySelector(".warning"), true);
        enable(form, true);
      };`;

/**
 * 統合認証の画面。1回目の「次へ」は、IDを問い合わせるだけで送信しない。応答が届くと、パスワードの段階に移る。
 * パスワード欄は、それまでも画面の外にある。パスキーを登録している人には、先にパスキーのフォームが出る。
 */
export function idpLoginPage(assets: string): string {
  return page(
    "ja",
    `${assets}
    <div id="methods" style="display:none">
      <a id="fido2-form-selector" href="#">パスキー</a> <a id="password-form-selector" href="#">パスワード</a>
    </div>
    <form id="fido2-form" style="display:none">${WARNING}<button type="submit">パスキーを使う</button></form>
    <form id="login">${WARNING}
      <div id="id-step"><input id="identifier" name="identifier"></div>
      <div id="password-step" style="width:0;height:0;overflow:hidden"><input id="password" name="password" type="password"></div>
      <button type="submit">次へ</button>
    </form>
    <script>${IDP_FORMS}
      const login = at("login");
      const usePasskey = (chosen) => { show(at("fido2-form"), chosen); show(login, !chosen); };
      at("fido2-form-selector").onclick = () => usePasskey(true);
      at("password-form-selector").onclick = () => usePasskey(false);
      let known = false;
      onSubmit(login, async () => {
        if (known) return send(login, "/auth/session");
        const answer = await ask("/auth/session/first_factor?" + new URLSearchParams({ identifier: at("identifier").value }));
        if (answer === null) return location.assign("/auth/error");
        const { fido2 } = JSON.parse(answer);
        known = true;
        show(at("id-step"), false);
        at("password-step").style = "";
        show(at("methods"), fido2);
        usePasskey(fido2);
        enable(login, true);
      });
    </script>`,
  );
}

/** 二段階認証の画面。`chooser` が偽なら、方法を選ぶ部品がなく、認証コードの欄が初めから出ている。 */
export function idpSecondFactorPage(chooser: boolean): string {
  const hidden = (value: boolean) => (value ? ' style="display:none"' : "");
  return page(
    "ja",
    `<div${hidden(!chooser)}>
      <button id="emailotp-form-selector" type="button">メール認証</button>
      <button id="totp-form-selector" type="button">アプリ認証</button>
    </div>
    <form id="emailotp-form" style="display:none">${WARNING}<button type="submit">送信</button></form>
    <form id="totp-form"${hidden(chooser)}>${WARNING}<input id="totp" name="totp"><button type="submit">送信</button></form>
    <script>${IDP_FORMS}
      const code = at("totp-form");
      at("totp-form-selector").onclick = () => show(code, true);
      onSubmit(code, () => send(code, "/auth/session/second_factor"));
    </script>`,
  );
}
