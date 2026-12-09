#!/usr/bin/env node
// 每日抓取各平台公开数据 → data/state.json（历史）+ public/data.json（网页用）
// 用法：APIFY_TOKEN=xxx node scripts/fetch.mjs
// 没有 APIFY_TOKEN 时只用已有的 state 重新生成 data.json（方便本地测试）。

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = process.env.APIFY_TOKEN;
const cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'creators.json'), 'utf8'));
const STATE_FILE = path.join(ROOT, 'data', 'state.json');
const OUT = path.join(ROOT, 'public', 'data.json');
const IMG = path.join(ROOT, 'public', 'img');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const PFS = ['facebook', 'instagram', 'tiktok', 'douyin'];
const TOP_N = 12;          // 每个榜单保留多少条作品
const STALE_HOURS = 30;    // 超过多久没更新算“未更新”

const state = await readJson(STATE_FILE, { accounts: {}, posts: {} });
const now = new Date().toISOString();

// ---------- 小工具 ----------
async function readJson(f, d) { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return d; } }
const num = v => { const n = Number(typeof v === 'string' ? v.replace(/,/g, '') : v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; };
function pick(o, paths) {
  for (const p of paths) {
    let v = o;
    for (const k of p.split('.')) { if (v == null) break; v = v[k]; }
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
const toISO = v => {
  if (v == null) return null;
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  const d = new Date(v); return isNaN(d) ? null : d.toISOString();
};
function clean(pf, h) {
  if (!h) return '';
  h = String(h).trim().replace(/^@/, '');
  return pf === 'instagram' || pf === 'tiktok' ? h.toLowerCase() : h;
}
const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);

async function j(url, opt = {}) {
  const r = await fetch(url, opt);
  if (!r.ok) throw new Error(`${r.status} ${url.split('?')[0]} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

// 在 Apify 上跑一个 Actor，等它跑完，返回结果数组
async function apify(actor, input) {
  const h = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  let run;
  for (let i = 0; ; i++) {
    try { run = (await j(`https://api.apify.com/v2/acts/${actor.replace('/', '~')}/runs`, { method: 'POST', headers: h, body: JSON.stringify(input) })).data; break; }
    catch (e) {
      // 免费方案最多同时跑 5 个：排队等一下再试
      if (i < 20 && /concurrent|402|429/.test(e.message)) { await new Promise(r => setTimeout(r, 30e3)); continue; }
      throw e;
    }
  }
  const t0 = Date.now();
  while (!['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status)) {
    if (Date.now() - t0 > 25 * 60e3) throw new Error(`${actor} 超时`);
    run = (await j(`https://api.apify.com/v2/actor-runs/${run.id}?waitForFinish=60`, { headers: h })).data;
  }
  if (run.status !== 'SUCCEEDED') throw new Error(`${actor} ${run.status}`);
  return j(`https://api.apify.com/v2/datasets/${run.defaultDatasetId}/items?clean=true&format=json`, { headers: h });
}

// 一次跑一个账号（Facebook / 抖音用），最多同时 3 个
async function perHandle(handles, fn) {
  const out = [], q = [...handles];
  await Promise.all(Array.from({ length: Math.min(3, q.length) }, async () => {
    while (q.length) {
      const h = q.shift();
      try { const a = await fn(h); if (a) out.push(a); }
      catch (e) { console.warn(`  ✗ ${h}: ${e.message}`); }
    }
  }));
  return out;
}

// 通用作品字段识别（抖音等不同 Actor 字段名不一样）
function genericPost(i) {
  const id = pick(i, ['awemeId', 'aweme_id', 'id', 'videoId', 'postId']);
  const likes = pick(i, ['statistics.digg_count', 'stats.diggCount', 'diggCount', 'digg_count', 'likes', 'likeCount']);
  const views = pick(i, ['statistics.play_count', 'stats.playCount', 'playCount', 'play_count', 'plays', 'viewCount']);
  if (!id || (likes === undefined && views === undefined)) return null;
  return {
    id: String(id),
    url: pick(i, ['url', 'shareUrl', 'share_url', 'webVideoUrl']) || `https://www.douyin.com/video/${id}`,
    caption: pick(i, ['desc', 'text', 'description', 'caption', 'title']) || '',
    thumb: pick(i, ['videoMeta.coverUrl', 'video.cover.url_list.0', 'cover', 'coverUrl', 'thumbnail']),
    views: num(views), likes: num(likes),
    comments: num(pick(i, ['statistics.comment_count', 'stats.commentCount', 'commentCount', 'comment_count', 'comments'])),
    shares: num(pick(i, ['statistics.share_count', 'stats.shareCount', 'shareCount', 'share_count', 'shares'])),
    publishedAt: toISO(pick(i, ['createTimeISO', 'createTime', 'create_time', 'publishedAt'])),
  };
}

// ---------- 各平台 ----------
const fbUrl = h => (/^https?:/.test(h) ? h : `https://www.facebook.com/${h}`);
const dyUrl = h => (/^https?:/.test(h) ? h : `https://www.douyin.com/user/${h}`);

const P = {
  instagram: {
    profileUrl: h => `https://www.instagram.com/${h}/`,
    async fetch(hs, o) {
      // 资料页只给粉丝数（帖子赞数/播放常被隐藏），播放和赞数用 Reels 工具另外抓
      const [profiles, reels] = await Promise.all([
        apify(o.actor || 'apify/instagram-profile-scraper', { usernames: hs, resultsLimit: o.perProfile }),
        apify(o.reelsActor || 'apify/instagram-reel-scraper', { username: hs, resultsLimit: o.perProfile, skipTrialReels: true, includeSharesCount: true })
          .catch(e => { console.warn(`  ⚠ instagram reels 失败：${e.message}`); return []; }),
      ]);
      const toPost = p => ({
        id: String(p.shortCode || p.id),
        url: p.url || `https://www.instagram.com/p/${p.shortCode}/`,
        caption: p.caption || '', thumb: p.displayUrl,
        views: num(p.videoPlayCount ?? p.videoViewCount),
        likes: num(p.likesCount), comments: num(p.commentsCount), shares: num(p.sharesCount),
        publishedAt: toISO(p.timestamp),
      });
      return profiles.filter(i => i.username).map(i => {
        const h = i.username.toLowerCase();
        const posts = new Map((i.latestPosts || []).map(p => [String(p.shortCode || p.id), toPost(p)]));
        for (const r of reels) {
          if (String(r.ownerUsername || '').toLowerCase() !== h) continue;
          const p = toPost(r), old = posts.get(p.id) || {};
          posts.set(p.id, { ...old, ...p, likes: Math.max(p.likes, old.likes || 0), comments: Math.max(p.comments, old.comments || 0) });
        }
        return { handle: h, followers: num(i.followersCount), avatar: i.profilePicUrlHD || i.profilePicUrl, posts: [...posts.values()] };
      });
    },
  },
  tiktok: {
    profileUrl: h => `https://www.tiktok.com/@${h}`,
    async fetch(hs, o) {
      const items = await apify(o.actor || 'clockworks/tiktok-scraper', {
        profiles: hs, resultsPerPage: o.perProfile, profileScrapeSections: ['videos'], profileSorting: 'latest',
        excludePinnedPosts: false, shouldDownloadVideos: false, shouldDownloadCovers: false, shouldDownloadAvatars: false,
      });
      const by = {};
      for (const v of items) {
        const a = v.authorMeta || {};
        const h = String(a.name || v['authorMeta.name'] || '').toLowerCase();
        if (!h || !v.id) continue;
        const acc = (by[h] ||= { handle: h, followers: 0, avatar: a.avatar, posts: [] });
        acc.followers = Math.max(acc.followers, num(a.fans));
        acc.posts.push({
          id: String(v.id), url: v.webVideoUrl, caption: v.text || '',
          thumb: v.videoMeta?.coverUrl || v.videoMeta?.originalCoverUrl,
          views: num(v.playCount), likes: num(v.diggCount), comments: num(v.commentCount), shares: num(v.shareCount),
          publishedAt: toISO(v.createTimeISO || v.createTime),
        });
      }
      return Object.values(by);
    },
  },
  facebook: {
    profileUrl: fbUrl,
    fetch: (hs, o) => perHandle(hs, async h => {
      const startUrls = [{ url: fbUrl(h) }];
      const [pages, posts] = await Promise.all([
        apify(o.pagesActor || 'apify/facebook-pages-scraper', { startUrls }),
        apify(o.postsActor || 'apify/facebook-posts-scraper', { startUrls, resultsLimit: o.perProfile }),
      ]);
      const pg = pages[0] || {};
      return {
        handle: h,
        followers: num(pick(pg, ['followers', 'followersCount', 'likes'])),
        avatar: pick(pg, ['profilePictureUrl', 'profilePhoto', 'profilePic']),
        posts: posts.map(p => ({
          id: String(pick(p, ['postId', 'id', 'url'])),
          url: pick(p, ['url', 'topLevelUrl', 'facebookUrl']),
          caption: p.text || '',
          thumb: pick(p, ['media.0.thumbnail', 'media.0.photo_image.uri', 'thumbnail']),
          views: num(pick(p, ['viewsCount', 'videoViewCount', 'views'])),
          likes: num(pick(p, ['likes', 'reactionsCount', 'topReactionsCount'])),
          comments: num(p.comments), shares: num(p.shares),
          publishedAt: toISO(p.time || p.timestamp),
        })).filter(p => p.id && p.id !== 'undefined'),
      };
    }),
  },
  douyin: {
    // 抖音的 Actor 都是社区作者做的，字段不统一：先在 Apify 网页上试跑，再按需改 creators.json 里的 apify.douyin
    profileUrl: dyUrl,
    fetch: (hs, o) => perHandle(hs, async h => {
      const tpl = o.input || { profileUrls: ['{{url}}'], maxVideosPerProfile: '{{max}}' };
      const input = JSON.parse(JSON.stringify(tpl).replace(/"\{\{max\}\}"/g, String(o.perProfile)).replace(/\{\{url\}\}/g, dyUrl(h)));
      const items = await apify(o.actor || 'gio21/douyin-scraper', input);
      let followers = 0, avatar;
      const posts = [];
      for (const i of items) {
        followers = Math.max(followers, num(pick(i, ['authorMeta.fans', 'author.follower_count', 'authorStats.followerCount', 'followerCount', 'follower_count', 'followers', 'fans'])));
        avatar ||= pick(i, ['authorMeta.avatar', 'author.avatar_thumb.url_list.0', 'avatar', 'avatarUrl']);
        const p = genericPost(i);
        if (p) posts.push(p);
      }
      return { handle: h, followers, avatar, posts };
    }),
  },
};

// ---------- 图片（平台图片链接会过期，所以存到 public/img） ----------
await fs.mkdir(IMG, { recursive: true });
async function saveImg(src, name, force = false) {
  if (!src) return null;
  const f = path.join(IMG, name);
  if (!force) { try { await fs.access(f); return `img/${name}`; } catch {} }
  try {
    const r = await fetch(src, { headers: { 'User-Agent': UA } });
    if (!r.ok) return null;
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length < 500) return null;
    await fs.writeFile(f, b);
    return `img/${name}`;
  } catch { return null; }
}

// ---------- 抓取 ----------
if (!TOKEN) console.warn('⚠ 没有 APIFY_TOKEN：跳过抓取，只用现有数据重新生成 data.json');
else {
  for (const pf of PFS) await (async () => {
    const o = { perProfile: 20, ...(cfg.apify?.[pf] || {}) };
    if (o.enabled === false) return;
    const handles = [...new Set(cfg.creators.map(c => clean(pf, c[pf])).filter(Boolean))];
    if (!handles.length) return;
    console.log(`→ ${pf}: ${handles.length} 个账号`);
    try {
      const accounts = await P[pf].fetch(handles, o);
      for (const a of accounts) {
        if (!handles.includes(a.handle)) continue;
        const key = `${pf}:${a.handle}`;
        const prev = state.accounts[key] || {};
        const avatar = await saveImg(a.avatar, `av-${pf}-${sha(a.handle)}.jpg`, true);
        state.accounts[key] = { followers: a.followers || prev.followers || 0, avatar: avatar || prev.avatar || null, lastOk: now };
        for (const p of a.posts) {
          const pk = `${pf}:${p.id}`, old = state.posts[pk] || {};
          state.posts[pk] = {
            ...old, ...p, platform: pf, handle: a.handle,
            views: Math.max(p.views, old.views || 0), // 字段偶尔缺失时不倒退
            firstSeen: old.firstSeen || now, updatedAt: now,
          };
        }
        console.log(`  ✓ ${pf} ${a.handle}: ${a.followers} 粉丝, ${a.posts.length} 条作品`);
      }
      const missing = handles.filter(h => !accounts.some(a => a.handle === h));
      if (missing.length) console.warn(`  ⚠ ${pf} 没抓到：${missing.join(', ')}`);
    } catch (e) { console.warn(`✗ ${pf} 失败：${e.message}`); }
  })();
  for (const [k, p] of Object.entries(state.posts)) if (p.platform === 'instagram' && /^instagram:\d+$/.test(k)) delete state.posts[k];
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state));
}

// ---------- 生成网页数据 ----------
const allPosts = Object.values(state.posts);
const used = new Set();
const creators = cfg.creators.map(c => {
  const platforms = {};
  for (const pf of PFS) {
    const h = clean(pf, c[pf]), man = c.manual?.[pf];
    if (!h && !man) continue;
    const acc = h ? state.accounts[`${pf}:${h}`] : null;
    const posts = h ? allPosts.filter(p => p.platform === pf && p.handle === h) : [];
    platforms[pf] = {
      handle: h || null, url: h ? P[pf].profileUrl(h) : null,
      followers: man?.followers ?? acc?.followers ?? 0,
      views: man?.views ?? posts.reduce((s, p) => s + p.views, 0),
      engagement: man?.engagement ?? posts.reduce((s, p) => s + p.likes + p.comments + p.shares, 0),
      posts: man?.posts ?? posts.length,
      lastOk: man ? now : acc?.lastOk ?? null,
      manual: !!man,
    };
  }
  const avatar = c.avatar || ['instagram', 'tiktok', 'facebook', 'douyin'].map(pf => state.accounts[`${pf}:${clean(pf, c[pf])}`]?.avatar).find(Boolean) || null;
  if (avatar?.startsWith('img/')) used.add(avatar);
  return { id: c.id, name: c.name, avatar, platforms };
});

// 每个平台（和全部）按播放、按互动各取前 TOP_N 条
const owner = {};
for (const c of cfg.creators) for (const pf of PFS) { const h = clean(pf, c[pf]); if (h) owner[`${pf}:${h}`] = c.id; }
const eng = p => p.likes + p.comments + p.shares;
const pool = allPosts.filter(p => owner[`${p.platform}:${p.handle}`]);
const chosen = new Map();
for (const pf of ['all', ...PFS]) {
  const list = pf === 'all' ? pool : pool.filter(p => p.platform === pf);
  for (const by of [p => p.views, eng]) [...list].sort((a, b) => by(b) - by(a)).slice(0, TOP_N).forEach(p => chosen.set(`${p.platform}:${p.id}`, p));
}
const posts = [];
for (const [k, p] of chosen) {
  const thumb = await saveImg(p.thumb, `th-${sha(k)}.jpg`);
  if (thumb) used.add(thumb);
  posts.push({
    id: k, creator: owner[`${p.platform}:${p.handle}`], platform: p.platform, url: p.url || null,
    caption: String(p.caption || '').replace(/\s+/g, ' ').slice(0, 140), thumb,
    views: p.views, likes: p.likes, comments: p.comments, shares: p.shares, publishedAt: p.publishedAt || null,
  });
}

// 清掉不再用到的图片
for (const f of await fs.readdir(IMG)) if (/\.(jpg|png|webp)$/.test(f) && !used.has(`img/${f}`)) await fs.unlink(path.join(IMG, f)).catch(() => {});

const staleCut = Date.now() - STALE_HOURS * 3600e3;
const stale = creators.flatMap(c => Object.values(c.platforms)).filter(p => !p.manual && p.handle && (!p.lastOk || Date.parse(p.lastOk) < staleCut));
const known = stale.map(p => p.lastOk).filter(Boolean).sort();

const data = {
  site: cfg.site || { name: 'Creator Board' },
  sample: false,
  updatedAt: now,
  schedule: cfg.site?.schedule || '08:07',
  timezone: cfg.site?.timezone || 'Asia/Kuala_Lumpur',
  staleCount: stale.length,
  staleSince: known[0] || null,
  creators, posts,
};
await fs.writeFile(OUT, JSON.stringify(data));
console.log(`✓ 已生成 public/data.json：${creators.length} 位创作者，${posts.length} 条精选作品，${stale.length} 个账号未更新`);
