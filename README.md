# 创作者排行榜（每日自动更新）

一个类似 D3 Creator 的公开排行榜网页：总粉丝、总播放、总互动，创作者排名，热门作品。
每天早上 08:07（马来西亚时间）自动从 Facebook / Instagram / TikTok / 抖音 抓公开数据，更新网页。

**全部免费托管在 GitHub**，只有抓数据的 Apify 按用量收费。

---

## 文件说明

| 文件 | 作用 |
|---|---|
| `creators.json` | **你唯一需要改的文件**：网站名字 + 创作者名单和各平台账号 |
| `public/index.html` | 网页本身（中英文切换、平台切换、排名、热门作品） |
| `public/data.json` | 网页读取的数据（自动生成，一开始是示例数据） |
| `scripts/fetch.mjs` | 抓数据的程序 |
| `.github/workflows/update.yml` | 每天自动运行 + 发布网页 |
| `data/state.json` | 所有追踪过的作品历史（自动生成，播放量靠它累计） |

---

## 上线步骤（需要用电脑，大约 20 分钟）

### 1. 注册 Apify，拿 Token
1. 去 https://apify.com 注册（有免费额度可以先试）。
2. 右上角头像 → **Settings → API & Integrations**，复制 **Personal API token**。

### 2. 建 GitHub 仓库
1. 去 https://github.com 注册 → 右上角 **+ → New repository**。
2. 名字随便（例如 `creator-board`），选 **Public**，按 Create。
3. 在仓库页面按 **uploading an existing file**，把这个文件夹里的**所有东西**拖进去（包括 `.github` 文件夹），按 Commit。
   - Mac 默认看不到 `.github`：在 Finder 按 `Cmd + Shift + .` 显示隐藏文件。

### 3. 放入 Token
仓库 **Settings → Secrets and variables → Actions → New repository secret**
- Name：`APIFY_TOKEN`
- Secret：贴上第 1 步复制的 token

### 4. 开启网页
仓库 **Settings → Pages → Build and deployment → Source** 选 **GitHub Actions**。

### 5. 填创作者名单
在 GitHub 上打开 `creators.json` → 右上角铅笔图标编辑：

```json
{
  "id": "ahyan",              ← 英文短名，不能重复
  "name": "阿衍",              ← 网页上显示的名字
  "instagram": "ahyan2223",   ← 用户名，不要 @
  "tiktok": "ahyan",          ← 用户名，不要 @
  "facebook": "ahyanpage",    ← 专页网址最后那段，或整条网址
  "douyin": "https://www.douyin.com/user/MS4wLjABAAAA..."   ← 抖音要用主页完整网址
}
```
没有的平台留空 `""` 就好。每多一个创作者，就复制一组 `{ ... }`，用逗号隔开。

想放自己的头像：把图片放进 `public/img/`，然后加 `"avatar": "img/阿衍.jpg"`。

### 6. 第一次运行
仓库 **Actions → Update leaderboard → Run workflow**。跑完（几分钟）后网址是：

```
https://你的GitHub用户名.github.io/仓库名/
```

之后每天 08:07 自动更新（GitHub 的定时有时会晚 10–30 分钟，正常）。

---

## 数字是怎么算的

- **粉丝**：每天抓到的最新粉丝数。
- **播放 / 互动**：系统追踪到的所有作品加起来。第一次只抓每个账号最近 20 条，之后每天继续抓新作品并更新旧作品的数字，所以**越跑越完整**。
- 想一开始就算更多作品：把 `creators.json` 里的 `perProfile` 调大（越大越贵）。
- 某个账号抓失败会保留旧数字，网页顶部会显示“X 个账号自某日起未更新”。

## 抓不到的平台：手动填

某个平台抓不到（比如抖音），可以在那位创作者下面加：

```json
"manual": { "douyin": { "followers": 52000, "views": 3100000, "engagement": 180000 } }
```

## 各平台注意事项

- **Instagram**：只能拿到公开账号的数据；IG 的播放数偶尔和 App 显示的有差距。
- **TikTok**：最稳定。
- **Facebook**：只有 Reels / 视频有播放数，图文帖子播放数是 0。
- **抖音**：Apify 上的抖音工具都是社区作者做的，稳定性和字段都不一定。建议先在 Apify 网站上搜 “Douyin”，挑一个能用的，试跑成功后把它的名字填到 `creators.json` 的 `apify.douyin.actor`；如果它要的输入格式不同，可以加 `"input": { ... }`，里面用 `{{url}}` 代表主页网址、`{{max}}` 代表数量。

## 费用

Apify 按抓到的结果数收费，在 Apify 后台 **Billing** 可以看实际用量。账号少、每天抓 20 条的话费用很低；创作者多了以后，把 `perProfile` 调小可以省钱。

## 合规提醒

这个做法是抓取**公开**数据。各平台条款一般不鼓励自动抓取，账号多、规模大以后，更稳妥的做法是让创作者授权官方 API（Instagram Graph API、TikTok Display API 等）。程序结构已经分好平台，以后可以只换 `scripts/fetch.mjs` 里对应平台那一段。

## 本地测试（可选）

```bash
APIFY_TOKEN=你的token node scripts/fetch.mjs
cd public && python3 -m http.server 8000   # 打开 http://localhost:8000
```
