const { unzipSync } = require('fflate');
const decoder = new TextDecoder('euc-kr');
const BASE = 'https://new.real.download.dws.co.kr/common/master/';
const DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 20 * 1024 * 1024;
const sources = [
  { key: 'kospi', type: 'domestic_stock', label: '코스피', file: 'kospi_code.mst' },
  { key: 'kosdaq', type: 'domestic_stock', label: '코스닥', file: 'kosdaq_code.mst' },
  { key: 'NAS', type: 'overseas_stock', label: '나스닥', file: 'nasmst.cod' },
  { key: 'NYS', type: 'overseas_stock', label: '뉴욕', file: 'nysmst.cod' },
  { key: 'AMS', type: 'overseas_stock', label: '아멕스', file: 'amsmst.cod' },
  { key: 'upbit', type: 'crypto', label: '업비트 원화' },
];
const cache = new Map();
const text = (b) => decoder.decode(b).trim();
function parseMaster(bytes, source) {
  const data = Buffer.from(bytes);
  const rows = [];
  if (source.type === 'domestic_stock') {
    let start = 0;
    for (let i = 0; i <= data.length; i++)
      if (i === data.length || data[i] === 10) {
        const line = data.subarray(start, i);
        start = i + 1;
        if (line.length < 61) continue;
        const symbol = text(line.subarray(0, 9));
        const name = text(line.subarray(21, 61));
        if (/^[A-Z0-9]{6}$/.test(symbol) && name)
          rows.push({
            symbol,
            name,
            market: source.label,
            asset_type: source.type,
            exchange: '',
            currency: 'KRW',
          });
      }
  } else {
    for (const line of decoder.decode(data).split(/\r?\n/)) {
      const f = line.split('\t').map((x) => x.trim());
      if (
        !/^[A-Z0-9.\-]{1,24}$/.test(f[4] || '') ||
        !['2', '3'].includes(f[8]) ||
        f[9] !== 'USD' ||
        !(f[6] || f[7])
      )
        continue;
      rows.push({
        symbol: f[4],
        name: f[6] || f[7],
        english_name: f[7],
        market: source.label,
        asset_type: source.type,
        exchange: source.key,
        currency: 'USD',
      });
    }
  }
  return rows;
}
async function fetchSource(source) {
  const url = source.file
    ? BASE + source.file + '.zip'
    : 'https://api.upbit.com/v1/market/all?is_details=false';
  const res = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!res.ok) throw new Error('catalog HTTP ' + res.status);
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error('catalog too large');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error('catalog too large');
  let rows;
  if (source.file) {
    const files = unzipSync(bytes, {
      filter: (f) =>
        f.name.toLowerCase() === source.file.toLowerCase() && f.originalSize <= MAX_BYTES,
    });
    const key = Object.keys(files).find((name) => name.toLowerCase() === source.file.toLowerCase());
    if (!key) throw new Error('master file missing');
    rows = parseMaster(files[key], source);
  } else {
    rows = JSON.parse(bytes.toString('utf8'))
      .filter((r) => /^KRW-[A-Z0-9]+$/.test(r.market) && r.korean_name)
      .map((r) => ({
        symbol: r.market,
        name: r.korean_name,
        english_name: r.english_name,
        market: source.label,
        asset_type: source.type,
        exchange: '',
        currency: 'KRW',
      }));
  }
  if (!rows.length) throw new Error('empty catalog');
  return rows;
}
async function load(source) {
  let entry = cache.get(source.key) || { rows: [], updated: 0, retry: 0 };
  cache.set(source.key, entry);
  if (entry.updated + DAY > Date.now() || entry.retry > Date.now()) return entry.rows;
  if (!entry.pending)
    entry.pending = fetchSource(source)
      .then((rows) => {
        entry.rows = rows;
        entry.updated = Date.now();
        entry.retry = 0;
        return rows;
      })
      .catch(() => {
        entry.retry = Date.now() + 5 * 60 * 1000;
        return entry.rows;
      })
      .finally(() => {
        entry.pending = null;
      });
  return entry.pending;
}
const norm = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._-]/g, '');
function rank(rows, query, limit = 15) {
  const q = norm(query);
  if (!q) return [];
  const scored = [];
  for (const row of rows) {
    const code = norm(row.symbol),
      name = norm(row.name),
      en = norm(row.english_name),
      short = row.asset_type === 'crypto' ? norm(row.symbol.slice(4)) : code;
    const score = [code, short].includes(q)
      ? 0
      : [name, en].includes(q)
        ? 1
        : code.startsWith(q) || short.startsWith(q)
          ? 2
          : name.startsWith(q) || en.startsWith(q)
            ? 3
            : code.includes(q) || name.includes(q) || en.includes(q)
              ? 4
              : 99;
    if (score < 99) scored.push({ row, score });
  }
  return scored
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.row.name.length - b.row.name.length ||
        a.row.symbol.localeCompare(b.row.symbol)
    )
    .slice(0, limit)
    .map((x) => x.row);
}
async function searchSymbols(query, type = 'all') {
  const selected = sources.filter((s) => type === 'all' || s.type === type);
  const groups = await Promise.all(selected.map(load));
  return {
    items: rank(groups.flat(), query),
    partial: selected.some(
      (s) => !cache.get(s.key)?.rows.length || Date.now() - cache.get(s.key).updated > DAY
    ),
  };
}
module.exports = { searchSymbols, parseMaster, rank };
