/**
 * おかいものメモ のデータ保存係（Googleスプレッドシートに貼り付けて使う）  第1版
 *
 * はじめて使うとき:
 *   1. スプレッドシートの「拡張機能」→「Apps Script」を開き、このコードを全部貼り付けて保存
 *   2. 上の関数選択で「setup」を選んで「実行」→ 許可を求められたら許可する
 *   3. 実行ログに出る「合言葉」をメモする（スマホのアプリに一度だけ入力する）
 *   4. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」
 *        次のユーザーとして実行: 自分 / アクセスできるユーザー: 全員
 *      → 表示された「ウェブアプリのURL」をメモする
 *
 * コードを新しくしたとき（URLは変わりません）:
 *   1. コードを全部貼り替えて保存 → 「setup」を実行
 *   2. 「デプロイ」→「デプロイを管理」→ 鉛筆マーク → バージョン「新バージョン」→「デプロイ」
 *
 * シート:
 *   items … 定期的に買う物（日用品・調味料など）。last=最後に買った日、every=何日ごとに買うか
 *   list  … 毎日の買い物メモ。fromItem があれば定期品から入ったもの
 *   buys  … 定期品を買った記録（間隔の目安に使う）
 *   subs  … 通知を受け取る端末（アプリには返さない）
 *   settings … 共有の設定（lead=何日前から知らせるか など）
 */

const VERSION = 1;

const SHEETS = {
  items:    ["id", "name", "cat", "every", "last", "memo", "createdAt", "updatedAt"],
  list:     ["id", "name", "memo", "done", "doneAt", "by", "fromItem", "prevLast", "createdAt", "updatedAt"],
  buys:     ["id", "itemId", "date", "by", "createdAt", "updatedAt"],
  subs:     ["id", "endpoint", "p256dh", "auth", "who", "ua", "createdAt", "updatedAt"],
  settings: ["key", "value"],
};
const EDITABLE = ["items", "list", "buys"];   // アプリが直接書きかえてよいシート
const DEFAULT_LEAD = 3;                      // 何日前から「そろそろ」にするか
const REMIND_AGAIN_DAYS = 3;                 // 買っていない物を何日おきに知らせ直すか
const KEEP_DONE_DAYS = 3;                    // 買い物メモの「買った」行を何日残すか

/** 最初に1回、またはコードを新しくしたときに実行する */
function setup() {
  for (const [name, header] of Object.entries(SHEETS)) ensureColumns(sheet(name), header);
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty("TOKEN");
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, "").slice(0, 16);
    props.setProperty("TOKEN", token);
  }
  Logger.log("合言葉: " + token);
}

/** アプリと、毎朝の通知係（GitHub Actions）からの依頼を受け取る */
function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty("TOKEN");
    if (!token || req.token !== token) return reply({ ok: false, error: "bad_token" });

    switch (req.action) {
      case "load":        return reply({ ok: true, version: VERSION, ...loadAll() });
      case "upsert":      return reply(withLock(() => { checkEditable(req.sheet); return { ok: true, id: upsert(req.sheet, req.rec) }; }));
      case "remove":      return reply(withLock(() => { checkEditable(req.sheet); removeRow(req.sheet, req.id); return { ok: true }; }));
      case "setSetting":  return reply(withLock(() => setSetting(String(req.key), req.value)));
      case "subscribe":   return reply(withLock(() => ({ ok: true, id: upsert("subs", req.sub) })));
      case "unsubscribe": return reply(withLock(() => { removeRow("subs", req.id); return { ok: true }; }));
      case "daily":       return reply(withLock(() => daily()));
      case "subs":        return reply({ ok: true, subs: rows("subs") });
      default:            return reply({ ok: false, error: "unknown_action" });
    }
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  }
}

function doGet() {
  return reply({ ok: true, version: VERSION, message: "おかいものメモのデータ保存係は動いています" });
}

// ---------- 毎朝の仕事 ----------

/**
 * 1. 買う時期が近い定期品を、買い物メモに自動で入れる
 * 2. 何日も前に「買った」にした行を片付ける
 * 3. 通知の文面と、送り先の端末を返す（送るのは GitHub Actions）
 */
function daily() {
  const today = fmtDate(new Date());
  const settings = loadSettings();
  const lead = Number(settings.lead ?? DEFAULT_LEAD);
  const items = rows("items");
  const list = rows("list");

  const added = [], waiting = [];
  items.forEach(it => {
    const left = daysLeft(it, today);
    if (left === null || left > lead) return;
    const open = list.find(r => String(r.fromItem) === String(it.id) && !isTrue(r.done));
    if (!open) {
      upsert("list", { name: it.name, memo: "", done: false, by: "自動", fromItem: it.id });
      added.push({ name: it.name, left });
    } else if (left < 0 && (-left) % REMIND_AGAIN_DAYS === 0) {
      waiting.push({ name: it.name, left });
    }
  });

  // 「買った」にしてから KEEP_DONE_DAYS 日たった行を消す
  list.forEach(r => {
    if (isTrue(r.done) && r.doneAt && diffDays(today, String(r.doneAt).slice(0, 10)) >= KEEP_DONE_DAYS) removeRow("list", r.id);
  });

  const word = x => x.left < 0 ? `${x.name}（${-x.left}日過ぎ）` : x.left === 0 ? `${x.name}（今日）` : `${x.name}（あと${x.left}日）`;
  const open = rows("list").filter(r => !isTrue(r.done)).length;
  let notify = null;
  if (added.length) {
    notify = { title: "🛒 そろそろ買う時期です", body: added.map(word).join("、") + " を買い物メモに入れました", tag: "daily", badge: open };
  } else if (waiting.length) {
    notify = { title: "🛒 まだ買っていない物があります", body: waiting.map(word).join("、"), tag: "daily", badge: open };
  }
  return { ok: true, today, added, waiting, notify, subs: rows("subs") };
}

function daysLeft(it, today) {
  const every = Number(it.every);
  if (!it.last || !(every > 0)) return null;
  return every - diffDays(today, String(it.last).slice(0, 10));
}
function diffDays(a, b) { return Math.round((Date.parse(a) - Date.parse(b)) / 86400000); }
function isTrue(v) { return v === true || v === "TRUE" || v === "true" || v === 1; }

// ---------- シートと列 ----------

function sheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    ensureColumns(sh, SHEETS[name] || ["id"]);
  }
  return sh;
}

function headerOf(sh) {
  return sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String) : [];
}

/** 足りない列を右に追加して、列の並びを返す */
function ensureColumns(sh, keys) {
  const header = headerOf(sh);
  const missing = keys.filter(k => k && !header.includes(k));
  if (missing.length) {
    sh.getRange(1, header.length + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
    sh.setFrozenRows(1);
    header.push(...missing);
  }
  return header;
}

function checkEditable(name) {
  if (!EDITABLE.includes(name)) throw new Error("bad_sheet");
}

function fmtDate(d) { return Utilities.formatDate(d, "Asia/Tokyo", "yyyy-MM-dd"); }

/** 文字はそのまま文字として保存する（日付や数字に勝手に変わらないように先頭に ' を付ける） */
function cell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v === "" ? "" : "'" + v;
  if (typeof v === "object") return "'" + JSON.stringify(v);
  return v;
}

function rowsOf(sh) {
  const values = sh.getDataRange().getValues();
  const header = values.shift().map(String);
  return values.filter(r => r.some(v => v !== "")).map(r => {
    const o = {};
    header.forEach((h, i) => { if (h) o[h] = r[i] instanceof Date ? fmtDate(r[i]) : r[i]; });
    return o;
  });
}
function rows(name) { return rowsOf(sheet(name)); }

// ---------- 読み書き ----------

function loadSettings() {
  const settings = {};
  rows("settings").forEach(r => { try { settings[r.key] = JSON.parse(r.value); } catch (e) { settings[r.key] = r.value; } });
  return settings;
}

function loadAll() {
  return { items: rows("items"), list: rows("list"), buys: rows("buys"), settings: loadSettings(), subsCount: rows("subs").length };
}

/** id が同じ行があれば書きかえ、なければ追加する。知らない項目は列を増やして保存する */
function upsert(name, rec) {
  const sh = sheet(name);
  const id = String(rec.id || Utilities.getUuid());
  const now = new Date().toISOString();
  const data = { ...rec, id, updatedAt: now };
  const header = ensureColumns(sh, ["id", ...Object.keys(data), "createdAt"]);

  const ids = sh.getLastRow() > 1 ? sh.getRange(2, header.indexOf("id") + 1, sh.getLastRow() - 1, 1).getValues().map(r => String(r[0])) : [];
  const at = ids.indexOf(id);
  if (at >= 0) {
    const current = sh.getRange(at + 2, 1, 1, header.length).getValues()[0];
    const row = header.map((h, i) => h in data ? cell(data[h]) : current[i]);
    sh.getRange(at + 2, 1, 1, header.length).setValues([row]);
  } else {
    data.createdAt = data.createdAt || now;
    const row = header.map(h => cell(data[h]));
    sh.getRange(sh.getLastRow() + 1, 1, 1, header.length).setValues([row]);
  }
  return id;
}

function removeRow(name, id) {
  const sh = sheet(name);
  if (sh.getLastRow() < 2) return;
  const col = headerOf(sh).indexOf("id") + 1;
  if (!col) return;
  const ids = sh.getRange(1, col, sh.getLastRow(), 1).getValues();
  for (let i = ids.length - 1; i >= 1; i--) if (String(ids[i][0]) === String(id)) sh.deleteRow(i + 1);
}

function setSetting(key, value) {
  const sh = sheet("settings");
  const text = "'" + JSON.stringify(value);
  const keys = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(r => String(r[0])) : [];
  const at = keys.indexOf(key);
  if (at >= 0) sh.getRange(at + 2, 2).setValue(text);
  else sh.appendRow([cell(key), text]);
  return { ok: true };
}

function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
