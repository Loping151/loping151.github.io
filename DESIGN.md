# intro/ 個人主頁設計說明

部署：wangkailing151.com（JP2 `wkl-web`，直接服務本倉庫的 `intro/`）與 GitHub Pages `/intro/`。

## 方向

第一版（期刊排版 + CV 藏青配色 + 全大寫無襯線小標）被評「太 AI」，暗色也不好看。對照常見的 AI 生成頁特徵（大寫字距小標、彩色側條、徽章標籤、放大統計數字、藏青暗色）逐項去掉後，候選：

1. 瑞士風無襯線單色——系統無襯線（Windows 上是 Arial）撐不起來，偏冷。
2. 襯線正文 + 等寬標籤——等寬大寫標籤本身也是 AI 頁常見特徵。
3. **單一襯線 + 暖色單色 + 懸掛標籤**（採用）——全站只用 Source Serif 4（自託管，有真小型大寫與舊式數字），區塊名掛在左欄，靠字重與顏色層次而非框線區分。

## 規格

- 字體：`fonts/SourceSerif4-{Roman,Italic}.woff2`（Latin 子集，可變字重/光學尺寸，OFL 見 `fonts/OFL.txt`）。區塊名用 `all-small-caps`，日期用舊式數字。
- 版面：最大寬 1040px；每個區塊是「168px 標籤欄 + 內容欄」；論文是「232px 圖 + 文字」。手機改單欄。
- 顏色層次（亮 / 暗）：底 `#fbfaf7` / `#161514`；強調字 ink `#151412` / `#f4f0e9`；正文 `#36322d` / `#c6c0b5`；次要 `#7b756c` / `#8a8479`。暗色是暖炭黑，不用藏青。
- **唯一強調色** accent：亮 `#b03a1e`（朱紅），暗 `#e3866a`。只用在兩處：
  1. 需要突出的句子（Open to cooperation / internship）；
  2. 互動回饋（連結、標題、圖框、Site、箭頭、頁腳在 hover 時）。
  其餘突出靠字重：本人姓名 700、論文標題 650、期刊名 500 斜體。
- 亮暗：預設跟隨系統；頁腳 Auto / Light / Dark 可手動切換，存在 `localStorage.theme`，`<head>` 內聯腳本先套用避免閃爍。
- Site：滑鼠 hover 展開五個網域（.com/.net/.top/.site/.cn）；觸控裝置點擊展開、點外面收起。
- 論文主圖：5:3 白框、不裁切，點擊開大圖附標題；暗色下整框 `brightness(0.86)`。
- 貓：`images/cat/`（長邊 1600）+ `thumb/`（高 420）內置；左右兩側箭頭（到頭循環）、滑鼠拖曳、觸控滑動、scroll-snap 對齊、自動輪播（hover/觸控/拖曳時暫停）、點擊開大圖。
- 無外部 JS/CSS/字體依賴。

## 圖片來源

| 檔案 | 來源 |
|---|---|
| `papers/vdsim.webp` | VDSim TMI 修訂稿 Fig.1 `imgs/teaser.jpg` |
| `papers/endosd_slam.webp` | EndoSD-SLAM pipeline `d2slamplots/main.png`（透明底鋪白） |
| `papers/millispan.webp` | MilliSpan（原 mm-JEPA）TMI 投稿 `figures/fig0_teaser.pdf`，450 dpi 轉圖 |
| `papers/mri_self_improving.webp` | MRI 重建稿 `figures/fig1_method.png` |
| `papers/endogslam.webp` `papers/lerplane.webp` | 舊版 `images/*.png` 轉檔 |
| `papers/forplane.webp` | ForPlane 倉庫 `forplanes/images/overview2.jpeg` |
| `favicon-hku-64.png` `apple-touch-icon-hku.png` | HKU 官網 www.hku.hk 的校徽圖示（192 縮到 64；180 鋪白底） |

論文圖統一：寬 >1600 縮到 1600，WebP q86。

## 維護

- **`cv.pdf` 必須是去掉電話的版本**：從 5090 `OneDrive/Workspace/CV/base/resume.tex` 刪掉 `\href{tel:...}{...}\sep` 後重編，不要直接拷原 PDF。
- 加貓圖：原圖放進 `images/cat/`（長邊 1600）與 `images/cat/thumb/`（高 420），再在 `index.html` 的 `.cat-gallery` 加一行。
- 改 `intro/` 後網站即時生效，不需重啟服務。
- 換字體子集：`pyftsubset` 保留 `kern,liga,smcp,c2sc,onum,lnum,tnum,pnum,case` 與 Latin-1、常用標點、箭頭。
