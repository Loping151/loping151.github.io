# intro/ 個人主頁設計說明

部署：wangkailing151.com（JP2 `wkl-web`，直接服務本倉庫的 `intro/`）與 GitHub Pages `/intro/`。

## 方向

候選過三個方向：

1. 延續原本的經典學術模板（Georgia + 左圖右文）——穩，但與舊版無差別。
2. 深色技術風——偏開發者作品集，不合學術主頁。
3. **期刊排版**（採用）——細線分隔、小型大寫 sans 區塊標題、左欄放日期/期刊、配色沿用 CV。

選 3：網頁與 CV（`resume.tex` 的 navy / accent / ink / muted / line）是同一套視覺，學術感足，也不落入漸層、毛玻璃、卡片陣列這類常見套路。

## 規格

- 配色：`global.css` 頂部 CSS 變數，數值取自 CV；`prefers-color-scheme: dark` 自動切深色，論文圖框在深色下維持淺底。
- 字體：正文/標題 serif 系統字體棧，日期、作者、標籤、連結用 sans 系統字體棧；不載入外部字體（國內可達性）。
- 版面：最大寬 940px；論文與軟體項目皆為「300px 左欄 + 右欄」，左欄對齊。
- 論文主圖：固定 5:3 白底框、`object-fit: contain` 不裁切，點擊開大圖（附論文標題）。手機改 16:9 滿寬。
- Site：`<details>` 點擊展開五個網域（.com/.net/.top/.site/.cn），點外面或 Esc 收起。
- 貓：圖片內置於 `images/cat/`（大圖，長邊 1600）與 `images/cat/thumb/`（高 420），HTML 直接列出，CSS scroll-snap 橫向滑動 + 自動輪播（hover/觸控暫停，減少動態偏好時不輪播）。
- 無外部 JS/CSS 依賴（已去掉 jQuery/slick）。

## 圖片來源

| 檔案 | 來源 |
|---|---|
| `papers/vdsim.webp` | VDSim TMI 修訂稿 Fig.1 `imgs/teaser.jpg` |
| `papers/endosd_slam.webp` | EndoSD-SLAM pipeline `d2slamplots/main.png`（透明底鋪白） |
| `papers/mm_jepa.webp` | mm-JEPA `figures/fig0_teaser.png` |
| `papers/mri_self_improving.webp` | MRI 重建稿 `figures/fig1_method.png` |
| `papers/endogslam.webp` `papers/lerplane.webp` | 舊版 `images/*.png` 轉檔 |
| `papers/forplane.webp` | ForPlane 倉庫 `forplanes/images/overview2.jpeg` |

論文圖統一：寬 >1600 縮到 1600，WebP q86。

## 維護

- **`cv.pdf` 必須是去掉電話的版本**：從 5090 `OneDrive/Workspace/CV/base/resume.tex` 刪掉 `\href{tel:...}{...}\sep` 後重編，不要直接拷原 PDF。
- 加貓圖：原圖放進 `images/cat/`（長邊 1600）與 `images/cat/thumb/`（高 420），再在 `index.html` 的 `.cat-gallery` 加一行。
- 改 `intro/` 後網站即時生效，不需重啟服務。
