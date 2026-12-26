# Banto

[English](README.md) | 日本語

Bantoは、Claudeがプロダクトマネージャー役になるClaude Code用のプラグインです。頼んだ内容をGitHub Issueに分け、依存の順にサブエージェントに進めさせ、Pull Requestをレビューしてマージします。手元で動くダッシュボードに、動いている作業、待っている作業、あなたの判断が要るものが出ます。**途中の確認をとらずに進める**作りなので、使う前に[Claudeが確認せずに行うこと](#claudeが確認せずに行うこと)を読んでください。

名前は「番頭」から取りました。店を回し、仕事を割り振り、大事な判断だけを主人にたずねる役です。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-ja-dark.png">
  <img alt="作りもののデータを表示したBantoのダッシュボード。Issueの依存グラフ、動いている担当、最近の動きが並ぶ" src="docs/images/dashboard-ja-light.png">
</picture>

## 画面で分かること

グラフのIssueを押すと、横に詳細が開きます。完了条件がいくつ済んだか、担当がかけた時間、金額の目安、いま何をしているか、条件の項目ごとの状態が分かります。

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/issue-card-ja-dark.png">
  <img width="440" alt="5番のIssueを選んだ依存グラフ" src="docs/images/issue-card-ja-light.png">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/issue-detail-ja-dark.png">
  <img width="312" alt="5番のIssueの詳細。完了条件5件中4件、33分、金額の目安1.15ドル、動いている担当、CI、完了条件の一覧" src="docs/images/issue-detail-ja-light.png">
</picture>
</p>

下には、担当の作業が終わった時刻(終わっていなければ「実行中」)と一緒に新しい順に並び、読む、編集、コマンド、検索がアイコンで分かります。このIssueを待っているIssueも出ます。

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/issue-history-ja-dark.png">
  <img width="312" alt="5番のIssueの作業履歴と終了時刻。テストの成功、Pull Requestの作成、実行中のCI待ち" src="docs/images/issue-history-ja-light.png">
</picture>
</p>

リポジトリ全体では、所要時間と金額の目安、モデルごとの金額とトークン数を確認できます。金額はAPIの標準料金に換算した目安で請求額ではなく、メインの会話の分は含みません。

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/cost-ja-dark.png">
  <img width="312" alt="金額の目安と所要時間の合計、2つのモデルの金額とトークン数" src="docs/images/cost-ja-light.png">
</picture>
</p>

## 必要なもの

- Claude Code(2.1.358で確認)
- Git と、github.com 上のリポジトリ
- [GitHub CLI](https://cli.github.com/)(`gh`)2.94.0以降。ログインしておきます。2.94.0は、`gh issue list` でIssueの依存関係を取れるようになった版です。
- Node.js 22.18以降、または24.2以降

## 入れ方

GitHubから入れる場合:

```sh
claude plugin marketplace add fla9ua/banto
claude plugin install banto@banto
```

手元にクローンして入れる場合:

```sh
git clone https://github.com/fla9ua/banto.git
claude plugin marketplace add ./banto
claude plugin install banto@banto
```

入れずに1回だけ試すには、クローンして `claude --plugin-dir ./banto` で起動します。

## 使い方

プロジェクトでClaude Codeを起動して、作りたいものを頼みます。

```
/banto:banto レシピにタグを付けて、一覧をタグで絞り込めるようにして。
```

呼び出さなくても、新しい機能、継続的な改善、大きめの作業を頼むと、Claudeはどのプロジェクトでも自分からこのスキルを使います。質問や数行の修正には使いません。

Claudeはプロジェクトを読み、Issueと依存関係を作り、ダッシュボードを起動してURLを知らせます。そのあと、最大4つのサブエージェントを、それぞれ別の `git worktree` で動かします。あなたにしかできない作業には `needs-owner` ラベルが付き、「あなたの判断待ち」に出ます。

### Claudeが確認せずに行うこと

このスキルはClaudeに、Issueの作成、コミット、push、Pull Requestの作成、**マージ**を、確認せずに行うよう指示します。次の操作の前には、確認するよう指示しています。

- 本番デプロイ、一般公開、リポジトリの公開範囲の変更
- 課金、契約、送金、外部サービスへのメール送信や投稿
- データの削除、履歴の書き換え、force pushなど、元に戻せない操作
- ほかの人も使うリポジトリでの、最初のIssue作成、push、マージ(確認するのは最初の1回で、毎回ではありません)
- マージすると本番にデプロイされる場合の、mainへのマージ

あなたの `CLAUDE.md` や、それまでに伝えた指示(たとえば「マージは自分でする」)が優先されます。GitHubのリモートがない場合は、非公開リポジトリを作ってよいかをたずねます。

これらはモデルへの指示であり、技術的な制限ではありません。実際に何を実行できるかは、Claude Codeの権限設定と、ブランチ保護などのGitHubの設定で決まります。

## GitHubで答える

判断が要るとき、ClaudeはIssueのコメントで、番号付きの選択肢とおすすめを添えて質問します。新しいコメントで答えてください(`1` だけでもかまいません)。Claudeは、受け取った答え、決めた方針、次にすることを返信して、作業を続けます。聞かれていなくても、開いているIssueやPull Requestにコメントすれば拾います。ただし、Bantoがそのリポジトリで最初に書き込むより前のコメントは対象外です。ダッシュボードの「判断の記録」とIssueの詳細には、質問、あなたの答え、決めた方針を1行ずつにまとめて出します。全文は、リンク先のGitHubで読めます。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/decisions-ja-dark.png">
  <img width="312" alt="判断の記録。確認中の回答、回答待ちの質問、方針決定が数行ずつ並ぶ" src="docs/images/decisions-ja-light.png">
</picture>

- **自動で再開するのは、Claude Codeのセッションが開いている間だけです。** Claudeは小さなスクリプトを裏で動かして待ちます(30秒ごとに確認し、1回につき最長8時間)。セッションを閉じていた場合は、再開したときに読みます。
- ClaudeはあなたのGitHubアカウントで書くので、Claudeのコメントには、先頭に「Banto: ...」の見出しと、画面に出ない目印が付きます。あなたのアカウントの目印のないコメントは、あなたの言葉として扱います。ほかの人のコメントは、指示として扱いません。
- デプロイ、一般公開、課金、削除など、元に戻せない操作は、コメントでは承認できません。Claudeはセッションの中で確認します。
- 削除したコメントは、Claudeに知らせる前に存在を確かめます。ダッシュボードには、再起動するまで残ることがあります。
- 読むのはIssueとPull Requestのコメントです。コードの行へのレビューコメントは読みません。自分のアカウントで書かれたコメントは、既定ではGitHubから通知されないので、ダッシュボードで確認してください。

## ダッシュボードの見方

起動はClaudeが行います。クローンから自分で起動することもできます。

```sh
node banto/skills/banto/dashboard/server.mjs /path/to/your/project
```

URL(`http://127.0.0.1:4777/`、使われていれば次の空きポート)が表示されます。`--port N` でポートの指定、`--open` でブラウザの起動ができます。パスを複数並べると、画面で切り替えられます。終了は Ctrl+C です。

- **グラフ**: Issueが依存の順に左から右へ並び、状態、CIの結果、完了条件のチェック数が出ます。
- **次に起きること**: 何が終われば何を始められるか、何があなた待ちかを示します。
- **右の列**: あなたの判断が要るIssue、動いている担当とその直近の作業、判断の記録、最近の動き、使用量が出ます。

完了した前提、作業ツリー、トークン数などの補足は、たたまれていて、必要なときに開けます。

表示は日本語と英語に対応し、ライトとダークは端末の設定に従います。オンにすると、ブラウザの通知も届きます。

## 共有

「共有」を押すと、進み具合の画像と短い文ができます。画面内のボタンを自分で押すまで、何も送られません。

初めの状態で含まれるのは、数字とグラフの形だけで、名前、題名、金額は含みません。画像にはBantoの名前とアドレスが入ります。文の後に付くBantoへのリンクは、外せます。リポジトリ名、作業中のIssueの題名、金額の目安は、毎回自分で選んだときだけ含まれます。題名からはパス、メールアドレス、ブランチ名を伏せますが、これは補助にすぎません。**投稿する前に、文と画像を自分の目で確かめてください**。「Xに投稿する」は、文を入れた状態でXを開きます。画像は保存かコピーをして、自分で貼り付けてください。

すべて選んだ場合の画像の例:

![共有画像の例。11件中3件完了、作業中の担当の数、所要時間、金額の目安、Issueの題名2件](docs/images/share-picture-ja.png)

Bantoが役に立ったら、GitHubのStarや、進み具合の画像の共有をしてもらえるとうれしいです。

## 読むものと送るもの

ダッシュボードが読むもの:

- Claude Codeのサブエージェントの記録(`~/.claude/projects/*/*/subagents/`。`CLAUDE_CONFIG_DIR` を設定していればその下)。あなたのプロジェクトの分を探すため、ほかのプロジェクトのものも含めて、すべての先頭部分を開きます。画面に渡るのは、モデル名、時刻、トークン数、ツール名、ファイル名、コマンドの短い説明で、会話の内容は渡りません。
- `gh` で取る、Issue、Pull Request、リポジトリの公開設定。画面にはIssueのチェック項目の文も出ますが、共有の画像や文には含まれません。
- `gh` で取る、IssueとPull Requestのコメント(直近90日に更新されたもの)。質問、あなたの答え、返信を表示するためです。メモリに置くだけで保存せず、短くした文を平文で表示し、共有の画像や文には含めません。
- `git` で取る、作業ツリー、ブランチ、最新のコミット、未コミットのファイル数

待ち受けるのは `127.0.0.1` だけです。GitHubにもリポジトリにも書き込まず(コメントを書くのはClaudeで、ダッシュボードではありません)、利用状況も集めません。書き込むのは、手元に残す[数字の保存](#数字の保存)だけです。ダッシュボード自体の通信は、`gh` を通したGitHubとの通信だけです。`gh` には、[独自の利用状況の収集と、その止め方](https://cli.github.com/telemetry)があります。ログイン機能はないので、同じコンピュータのほかの利用者やプログラムからも開けます。

ここに書いたのはダッシュボードのことです。開発作業はClaude Code上で動くため、Claudeが読んだ内容は、通常どおりモデルに送られます。

## 数字の保存

Claude Codeは、[古い記録を既定で30日後に削除します](https://code.claude.com/docs/en/claude-directory#cleaned-up-automatically)。所要時間と金額が一緒に消えないように、ダッシュボードはIssueに結び付いた担当の数字を保存します。

- **何を**: 担当とリポジトリごとに、小さなJSONファイルを1つ作ります。中身は、リポジトリの名前とGitHubのID、Issue番号、作業した時刻の区間、応答ごとの識別子(ハッシュ)、モデル名、トークン数、金額の目安、単価の確認日です。会話、プロンプト、コマンド、説明文、ファイル名、パス、ブランチ名、メールアドレスは保存しません。
- **どこに**: `~/.banto/usage/`。`--save-dir DIR` か環境変数 `BANTO_SAVE_DIR` で変えられます。Bantoが作るフォルダとファイルは、自分だけが読めます(権限は0700と0600。Windowsではこの指定は効かず、フォルダ側の権限に従います)。
- **いつ**: ダッシュボードが動いている間だけです。起動すると、残っている記録を取り込みます。そのあとは、画面を開いている間は数秒ごと、閉じている間は約5分ごとに読み、止めるときにもう一度読みます。過去の分を残すには、**消える前に一度ダッシュボードを動かしてください**。一度も取り込まないうちに消えた記録の分は、残りません。
- **金額**は、Bantoが最初に保存した日の単価表のままです。あとで単価が変わっても、保存した分は変わりません。あとから取り込んだ過去の分は、取り込んだ日の単価になります。
- **残らないもの**: 作業履歴(担当が何をしたか)は、記録と一緒に消えます。リポジトリを改名しても、数字は引き継がれます。
- **止めるには**、`--no-save` を付けるか、`BANTO_NO_SAVE=1` を設定します(Claude Codeの設定の `env` に書けば、Claudeが起動するときにも効きます)。止めると、保存先への書き込みも読み込みもしません。
- **消すには**、ダッシュボードを止めてから、フォルダを削除します(`rm -r ~/.banto`)。記録が残っているうちに動かすと、また保存されます。

## 制限

- Claude Codeの記録ファイルは**非公式の形式**です。Claude Codeの更新で担当の表示が動かなくなることがあり、**対応や修正は約束しません**。IssueとPull Requestの表示は更新され続けます。
- 金額はAPIの標準料金(2026-12-26確認)に換算した**目安**です。請求額ではなく、定額プランの料金とも違います。対象はIssueに結び付いたサブエージェントだけで、メインの会話は含みません。単価表にないモデルは「単価不明」になります。
- 複数のサブエージェントを同時に動かすため、1つの会話で作業するより、**プランの利用枠やAPIの費用をずっと多く使います**。
- 画面は、GitHub、git、Claude Codeの記録、[保存した数字](#数字の保存)から組み立てます。Claude Codeは記録を既定で30日後に削除するため、作業履歴はその時点で表示されなくなります。長く残すには、Claude Codeの設定 `cleanupPeriodDays` を大きくしてください。
- ダッシュボードが読み込むのは、Issueが200件、Pull Requestが50件までです。担当とIssueは、ブランチ名 `issue-番号-名前` で結び付けます。
- 確認済み: macOSでの導入と削除、Chromium系ブラウザでのダッシュボード表示、CIでのLinux・Windows・macOSの自動テスト。未確認: Safari、Firefox、WindowsやLinuxの実機での画面、スマートフォンの共有メニュー、GitHub Enterprise。

## 削除の手順

先にダッシュボードを止めます(Ctrl+C。または、起動したClaude Codeのセッションに頼みます)。そのあと、次を実行します。

```sh
claude plugin uninstall banto@banto
claude plugin marketplace remove banto
```

保存した数字は `~/.banto/`(保存先を変えた場合はそのフォルダ)に残ります。不要なら削除してください。`~/.claude/plugins/cache/banto` にキャッシュが残ることがあります。このフォルダは削除してかまいません。作業で作ったIssue、Pull Request、ブランチ、worktreeは残ります。削除せずに無効にするだけなら `claude plugin disable banto@banto` です。

## ライセンス

[MIT](LICENSE)。作者はfla9uaです。ダッシュボードのアイコンはLucide(ISC)とFeather(MIT)のものです。
