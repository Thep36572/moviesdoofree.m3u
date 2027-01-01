const fs = require('fs');
const path = require('path');
const axios = require('axios');
const cheerio = require('cheerio');

// ===== ตั้งค่าตาม server.js =====
const BASE_URL = 'https://moviesdoofree.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

const OUTPUT_FILE = path.join(__dirname, 'moviesdoofree.m3u');
const LAST_RUN_FILE = path.join(__dirname, '.last_run_date');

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

// ===== กันรันซ้ำสัปดาห์ละ 1 ครั้ง =====
function getWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7; // จันทร์=1 ... อาทิตย์=7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum); // ย้ายไปวันพฤหัสของสัปดาห์นั้น
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

const currentWeek = getWeekKey();
if (process.env.FORCE_RUN !== 'true' && fs.existsSync(LAST_RUN_FILE)) {
  const lastRun = fs.readFileSync(LAST_RUN_FILE, 'utf8').trim();
  if (lastRun === currentWeek) {
    console.log(`ข้ามการรัน: สัปดาห์นี้ (${currentWeek}) รันไปแล้ว`);
    process.exit(0);
  }
}

// ===== fetchHtml (ตาม server.js) =====
async function fetchHtml(url) {
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Referer': BASE_URL + '/'
  };
  try {
    const res = await axios.get(url, {
      headers,
      timeout: 20000,
      maxRedirects: 5,
      validateStatus: () => true
    });
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch (e) {
    console.log('[fetch err]', url, e.message);
    return '';
  }
}

// ===== ดึง catalog (ตาม logic /api/catalog) =====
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
    const imdb = $el.find('.movie-imdb span').text().trim();
    const quality = $el.find('.movie-corner').text().trim();

    metas.push({ slug, url: href, name, poster, imdb, quality });
  });

  const hasNext = $('a.next').length > 0;
  return { metas, hasNext };
}

// ===== ดึง m3u8 (ตาม logic /api/stream) =====
async function fetchStream(url) {
  try {
    // 1. fetch หน้า Detail
    const pageHtml = await fetchHtml(url);
    const $ = cheerio.load(pageHtml);
    let iframeSrc = $('.entry-content iframe, #sr-player-container iframe').first().attr('src') || '';
    if (!iframeSrc) return null;
    if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
    if (iframeSrc.startsWith('/')) iframeSrc = BASE_URL + iframeSrc;

    // 2. fetch play.php
    const playRes = await axios.get(iframeSrc, {
      headers: {
        'User-Agent': UA,
        'Referer': url,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      timeout: 20000,
      maxRedirects: 5,
      validateStatus: () => true,
      responseType: 'text'
    });
    const playHtml = typeof playRes.data === 'string' ? playRes.data : JSON.stringify(playRes.data);

    // 3. หา m3u8
    const s = playHtml.replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"');
    const pats = [
      /(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
      /file:\s*['"](https?:\/\/[^'"]+)['"]/i
    ];
    let m3u8 = '';
    for (const p of pats) {
      const m = s.match(p);
      if (m && m[1]) { m3u8 = m[1]; break; }
    }
    return m3u8 || null;
  } catch (e) {
    console.log('[stream err]', url, e.message);
    return null;
  }
}

// ===== Main =====
async function main() {
  console.log('เริ่มดึงข้อมูล MoviesDooFree...');

  const MAX_PAGES = 3;
  const allMovies = [];
  const seenSlugs = new Set();

  for (const catPath of Object.keys(CAT_MAP)) {
    console.log(`\n=== หมวด: ${catPath} ===`);
    for (let page = 1; page <= MAX_PAGES; page++) {
      console.log(`  หน้า ${page}...`);
      const { metas, hasNext } = await fetchCatalog(catPath, page);
      for (const m of metas) {
        if (!seenSlugs.has(m.slug)) {
          seenSlugs.add(m.slug);
          allMovies.push({ ...m, category: catPath });
        }
      }
      if (!hasNext) break;
    }
  }

  console.log(`\nพบรายการทั้งหมด ${allMovies.length} รายการ`);

  const lines = ['#EXTM3U'];
  let count = 0;

  for (let i = 0; i < allMovies.length; i++) {
    const m = allMovies[i];
    const stream = await fetchStream(m.url);
    if (stream) {
      lines.push(`#EXTINF:-1 tvg-name="${m.name}" tvg-logo="${m.poster}" group-title="${m.category}",${m.name}`);
      lines.push(stream);
      count++;
      if (count % 10 === 0) console.log(`ดึงสำเร็จ ${count}/${allMovies.length}...`);
    } else {
      console.log(`ข้าม: ${m.name} (ไม่พบ m3u8)`);
    }
    await new Promise(r => setTimeout(r, 300));
  }

  fs.writeFileSync(OUTPUT_FILE, lines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(LAST_RUN_FILE, currentWeek, 'utf8');

  console.log(`\nบันทึก ${count} ช่องลง ${OUTPUT_FILE}`);
  console.log(`บันทึกสัปดาห์ที่รัน: ${currentWeek}`);
}

main().catch((err) => {
  console.error('เกิดข้อผิดพลาด:', err);
  process.exit(1);
});
