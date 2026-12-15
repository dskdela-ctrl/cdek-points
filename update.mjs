// Скачивает список ПВЗ СДЭК по России и раскладывает его на небольшие файлы в папке data.
// Запуск: node update.mjs            (нужен Node.js 20 или новее)
//         node update.mjs файл.json  (взять уже скачанный ответ СДЭК)
//
// Источник по умолчанию: открытая выгрузка СДЭК, ключ не нужен.
// Если заданы CDEK_CLIENT_ID и CDEK_CLIENT_SECRET, используется официальный API v2 по договору.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const OPEN_URL = 'https://integration.cdek.ru/pvzlist/v1/json?countryiso=RU&type=PVZ';
const API = 'https://api.cdek.ru/v2';
const MIN_POINTS = Number(process.env.MIN_POINTS || 3000); // меньше = сбой источника, старые файлы не трогаем
const OUT = new URL('./data/', import.meta.url);

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

async function getJson(url, options) {
  const r = await fetch(url, { ...options, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`${new URL(url).host} ответил ${r.status}`);
  return r.json();
}

function fromOpen(raw) {
  return (raw?.pvz ?? [])
    .filter((p) => p.type === 'PVZ' && p.countryCodeIso === 'RU' && p.status === 'ACTIVE' && p.isHandout === true)
    .map((p) => [clean(p.code), clean(p.city), clean(p.address), Number(p.coordY), Number(p.coordX), clean(p.workTime)]);
}

async function fromApi(id, secret) {
  const auth = await getJson(`${API}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
  });
  const size = 1000;
  const all = [];
  for (let page = 0; ; page++) {
    const q = new URLSearchParams({ country_code: 'RU', type: 'PVZ', is_handout: 'true', size, page });
    const part = await getJson(`${API}/deliverypoints?${q}`, { headers: { Authorization: `Bearer ${auth.access_token}` } });
    all.push(...part);
    if (part.length < size) break;
  }
  return all.map((p) => [clean(p.code), clean(p.location.city), clean(p.location.address),
    Number(p.location.latitude), Number(p.location.longitude), clean(p.work_time)]);
}

const { CDEK_CLIENT_ID: id, CDEK_CLIENT_SECRET: secret } = process.env;
const file = process.argv[2];
const rows = file ? fromOpen(JSON.parse(await readFile(file, 'utf8')))
  : id && secret ? await fromApi(id, secret)
  : fromOpen(await getJson(OPEN_URL));

const seen = new Set();
const points = rows.filter(([code, city, address, lat, lon]) => {
  const ok = code && city && address && lat > 40 && lat < 83 && Math.abs(lon) <= 180 && lon !== 0 && !seen.has(code);
  if (ok) seen.add(code);
  return ok;
});
if (points.length < MIN_POINTS) throw new Error(`Получено только ${points.length} пунктов, файлы не обновлены`);

// Проверка, что широта и долгота не перепутаны: московские ПВЗ должны быть в Москве
const moscow = points.filter((p) => p[1] === 'Москва');
const inPlace = moscow.filter((p) => Math.abs(p[3] - 55.7) < 1.5 && Math.abs(p[4] - 37.6) < 2.5);
if (moscow.length && inPlace.length < moscow.length * 0.8) throw new Error('Координаты в ответе СДЭК выглядят неверно');

const cells = new Map();
for (const p of points) {
  const name = `${Math.floor(p[3] / 2) * 2}_${Math.floor(p[4] / 4) * 4}`;
  if (!cells.has(name)) cells.set(name, []);
  cells.get(name).push(p);
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const line = (list) => `[\n${list.map((p) => JSON.stringify(p)).join(',\n')}\n]\n`;
for (const [name, list] of cells) {
  list.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  await writeFile(new URL(`${name}.json`, OUT), line(list));
}
await writeFile(new URL('index.json', OUT), JSON.stringify({
  updated: new Date().toISOString().slice(0, 10), total: points.length, cells: [...cells.keys()].sort(),
}) + '\n');
console.log(`Готово: ${points.length} пунктов, файлов: ${cells.size}`);
