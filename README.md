# おかいものメモ

家族で同じ買い物メモを見られる、ホーム画面アプリ（PWA）。

- **買い物メモ**: 毎日の買う物を入れて、買ったらチェック。家族のスマホにも同じリストが出る
- **定期品**: 日用品・調味料などを「買った日」と「何日ごと」で管理。買う時期が近づくと買い物メモに自動で入り、毎朝8時ごろiPhoneに通知
- 買い物メモでチェックすると、定期品の「最後に買った日」も自動で今日になる

## しくみ

| ファイル | 役目 |
|---|---|
| index.html | アプリの画面（1枚） |
| sw.js | 電波がなくても開けるようにする・通知を受け取る。画面を直したら VERSION を上げる |
| apps_script/Code.gs | Googleスプレッドシートに貼るデータ保存係。毎朝の「daily」で定期品を買い物メモに入れる |
| push/remind.py | 毎朝の通知係。GitHub Actions（.github/workflows/remind.yml）から動く |

データは Googleスプレッドシート（items / list / buys / subs / settings）。このリポジトリには入らない。

## はじめの準備

1. Googleスプレッドシートを新しく作り、「拡張機能」→「Apps Script」に `apps_script/Code.gs` を貼る → `setup` を実行 → 合言葉をメモ → ウェブアプリとしてデプロイ（自分として実行 / 全員がアクセス可）→ URLをメモ
2. GitHub の Settings → Secrets and variables → Actions に3つ登録
   - `GAS_URL` … ウェブアプリのURL
   - `GAS_TOKEN` … 合言葉
   - `VAPID_PRIVATE` … 通知用の秘密鍵（PCの `.secrets/vapid_private.txt`。コミットしない）
3. iPhone の Safari でアプリを開き「ホーム画面に追加」→ ホーム画面から開いて URL・合言葉・呼び名を入れる → 設定の「通知を受け取る」
4. Actions の「毎朝の買い物通知」→ Run workflow（mode: test）でテスト通知

通知用の公開鍵は index.html の `VAPID_PUBLIC`。鍵を作り直したら、公開鍵と Secrets の秘密鍵を両方入れ替え、全端末で「登録し直す」が必要。
