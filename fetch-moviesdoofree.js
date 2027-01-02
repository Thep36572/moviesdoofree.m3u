const fs = require('fs');
const path = require('path');
const axios = require('axios');
const cheerio = require('cheerio');

// ===== ตั้งค่าตาม server.js =====
const BASE_URL = 'https://moviesdoofree.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

const OUTPUT_M3U = path.join(__dirname, 'moviesdoofree.m3u');
const SEEN_FILE = path.join(__dirname, '.seen_slugs.json');
const FIRST_RUN_COUNT = 100;   // ครั้งแรกดึง 100 เรื่อง
const MAX_PAGES_FIRST = 10;    // ครั้งแรกไล่ได้สูงสุด 10 หน้า
const MAX_PAGES_NEXT = 1;      // ครั้งต่อไปดึงแค่หน้าแรก

// ===== CAT_MAP ตาม server.js =====
const CAT_MAP = {
  '/': '/',
  '/category/บู๊/': '/ดู/category/บู๊/',
  '/category/drama/': '/ดู/category/drama/',
  '/category/ผจญ/': '/ดู/category/ผจญ/',
  '/category/แอนนิเมชั่น/': '/ดู/category/แอนนิเมชั่น/',
  '/category/ตลก/': '/ดู/category/ตลก/',
  '/category/ระทึกขวัญ/': '/ดู/category/ระทึกขวัญ/',
  '/category/thriller-2/': '/ดู/category/thriller-2/'
};

// ===== State: seen slugs =====
function loadSeen() {
  try {
    return JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'));
  } catch {
    return [];
  }
}
function saveSeen(list) {
  fs.writeFileSync(SEEN_FILE, JSON.stringify(list, null, 2), 'utf8');
}

// ===== HTTP =====
async function fetchHtml(url) {
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Referer': BASE_URL + '/'
  };
  try {
    const res = await axios.get(url, { headers, timeout: 20000, maxRedirects: 5, validateStatus: () => true });
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch (e) {
    console.log('[fetch err]', url, e.message);
    return '';
  }
}

// ===== ดึง catalog =====
async function fetchCatalog(catPath, page) {
  const cat = CAT_MAP[catPath] || '/';
  const url = page > 1 ? BASE_URL + cat + 'page/' + page + '/' : BASE_URL + cat;
  const html = await fetchHtml(url);
  const $ = cheerio.load(html);
  const metas = [];
  const seen = new Set();

  $('.movie-box').each((_, el) => {
    const $el = $(el);
    const a = $el.find('.movie-title a').first();
    const href = a.attr('href');
    if (!href) return;
    const slug = href.split('/').filter(Boolean).pop();
    if (!slug || seen.has(slug)) return;
    seen.add(slug);

    const imgTag = $el.find('.movie-image img').first();
    let poster = imgTag.attr('src') || '';
    if (poster.startsWith('/')) poster = BASE_URL + poster;

    const name = a.text().trim() || a.attr('title') || imgTag.attr('alt') || slug;
    metas.push({ slug, url: href, name, poster });
  });

  const hasNext = $('a.next').length > 0;
  return { metas, hasNext };
}

// ===== ดึง m3u8 =====
async function fetchStream(url) {
  try {
    const pageHtml = await fetchHtml(url);
    const $ = cheerio.load(pageHtml);
    let iframeSrc = $('.entry-content iframe, #sr-player-container iframe').first().attr('src') || '';
    if (!iframeSrc) return null;
    if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
    if (iframeSrc.startsWith('/')) iframeSrc = BASE_URL + iframeSrc;

    const playRes = await axios.get(iframeSrc, {
      headers: { 'User-Agent': UA, 'Referer': url, 'Accept': 'text/html,*/*' },
      timeout: 20000, maxRedirects: 5, validateStatus: () => true, responseType: 'text'
    });
    const playHtml = typeof playRes.data === 'string' ? playRes.data : JSON.stringify(playRes.data);
    const s = playHtml.replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"');
    const m = s.match(/(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i) || s.match(/file:\s*['"](https?:\/\/[^'"]+)['"]/i);
    return m ? m[1] : null;
  } catch (e) {
    return null;
  }
}

// ===== Main =====
async function main() {
  const seen = loadSeen();
  const isFirstRun = seen.length === 0 && !fs.existsSync(OUTPUT_M3U);
  const limit = isFirstRun ? FIRST_RUN_COUNT : Infinity;
  const maxPages = isFirstRun ? MAX_PAGES_FIRST : MAX_PAGES_NEXT;

  console.log(`=== ${isFirstRun ? 'ครั้งแรก (ดึง ' + FIRST_RUN_COUNT + ' เรื่อง)' : 'ครั้งต่อไป (ดึงหน้าแรก + merge)'} ===`);

  const newMovies = [];
  const seenSet = new Set(seen);

  for (const catPath of Object.keys(CAT_MAP)) {
    if (isFirstRun && newMovies.length >= limit) break;
    for (let page = 1; page <= maxPages; page++) {
      const { metas, hasNext } = await fetchCatalog(catPath, page);
      for (const m of metas) {
        if (seenSet.has(m.slug)) continue;   // มีอยู่แล้ว → ข้าม
        seenSet.add(m.slug);
        newMovies.push(m);
        if (isFirstRun && newMovies.length >= limit) break;
      }
      if (isFirstRun && newMovies.length >= limit) break;
      if (!hasNext) break;
    }
  }

  console.log(`พบเรื่องใหม่ ${newMovies.length} เรื่อง`);

  // ดึง m3u8 เฉพาะเรื่องใหม่
  const newLines = [];
  let ok = 0;
  for (const m of newMovies) {
    const stream = await fetchStream(m.url);
    if (stream) {
      newLines.push(`#EXTINF:-1 tvg-logo="${m.poster}" group-title=" MoviesDooFree",${m.name}`);
      newLines.push(`#EXTVLCOPT:http-referer=${BASE_URL}/`);
      newLines.push(stream);
      newLines.push('');
      ok++;
      console.log(`  ✓ ${m.name}`);
    } else {
      console.log(`  ✗ ${m.name}`);
    }
    await new Promise(r => setTimeout(r, 300));
  }

  // ===== Merge กับไฟล์เดิม =====
  let oldLines = [];
  if (fs.existsSync(OUTPUT_M3U)) {
    const old = fs.readFileSync(OUTPUT_M3U, 'utf8').trim().split('\n');
    oldLines = old.filter(l => l !== '#EXTM3U');
  }

  const merged = ['#EXTM3U', ...oldLines, ...newLines];
  fs.writeFileSync(OUTPUT_M3U, merged.join('\n') + '\n', 'utf8');
  saveSeen(Array.from(seenSet));

  console.log(`\n✅ merge สำเร็จ: เพิ่ม ${ok} เรื่องใหม่ รวมทั้งหมด ${oldLines.length / 4 + ok} เรื่อง`);
  console.log(`- M3U: ${OUTPUT_M3U}`);
  console.log(`- seen: ${SEEN_FILE} (${seenSet.size} slug)`);
}

main().catch(err => {
  console.error('เกิดข้อผิดพลาด:', err);
  process.exit(1);
});
