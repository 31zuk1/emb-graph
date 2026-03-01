# Troubleshooting

## Electron context is not available. Start with npm run dev.

原因:

- Vite のブラウザプレビューを直接開いている
- Electron プロセスが起動していない

対処:

```bash
npm run dev
```

Electron ウィンドウ側で操作してください。

## Electron failed to install correctly

原因:

- Electron binary のダウンロード失敗/中断

対処:

```bash
npm run postinstall:electron
```

または:

```bash
node scripts/ensure-electron.cjs
```

ネットワークが不安定なら再実行してください。

## Build Graph が遅い

原因:

- `Max Files` が大きい
- OpenAI API レイテンシ
- 全ペア類似度計算

対処:

- `Max Files` を下げる（まず 80〜160）
- threshold を上げてエッジ削減
- API key 未設定なら OpenAI 利用を検討

## OpenAI 401 / 429 / 403

- 401: API key 不正
- 429: レート制限
- 403: 権限不足

対処:

- key の再設定
- 一時的に待って再実行
- 利用可能モデル/プロジェクト権限を確認

## ローカルグラフが空になる

原因:

- 元ファイルが移動/削除され `sourcePaths` が無効
- クラスタ内ファイルが読み込み不可

対処:

- グローバルグラフを再構築
- vault のパスとアクセス権を確認

## キャッシュをクリアしたい

対象ファイル:

- `<selected-folder>/.embedding_cache.json`

削除後に再度 `Build Graph` すれば再計算されます。
