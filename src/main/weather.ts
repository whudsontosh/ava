// Weather for the Home screen from Open-Meteo (open-meteo.com): free for personal use, no account or key, data
// under CC BY 4.0 (credited on the Home screen). The city comes from Settings → Daily ("Weather for").
import { app, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface WeatherNow { temp: number; feels: number; humidity: number; wind: number; windDir: number; precip: number; code: number; isDay: boolean; text: string; kind: WeatherKind }
export interface WeatherHour { time: string; temp: number; pop: number; code: number; kind: WeatherKind }
export interface WeatherDay { date: string; hi: number; lo: number; pop: number; code: number; kind: WeatherKind; text: string; sunrise: string; sunset: string; uv: number }
export interface Weather { place: string; timezone: string; fetchedAt: number; now: WeatherNow; hours: WeatherHour[]; days: WeatherDay[] }
export type WeatherKind = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';

/** WMO weather codes (what Open-Meteo reports) → words and a kind for the picture. Exported for tests. */
export function describeCode(code: number): { text: string; kind: WeatherKind } {
  const c = Math.round(code);
  if (c === 0) return { text: 'Clear', kind: 'clear' };
  if (c === 1) return { text: 'Mostly clear', kind: 'clear' };
  if (c === 2) return { text: 'Partly cloudy', kind: 'partly' };
  if (c === 3) return { text: 'Overcast', kind: 'cloudy' };
  if (c === 45 || c === 48) return { text: c === 48 ? 'Freezing fog' : 'Fog', kind: 'fog' };
  if (c >= 51 && c <= 57) return { text: c >= 56 ? 'Freezing drizzle' : 'Drizzle', kind: 'drizzle' };
  if (c >= 61 && c <= 67) return { text: c >= 66 ? 'Freezing rain' : c === 65 ? 'Heavy rain' : c === 61 ? 'Light rain' : 'Rain', kind: 'rain' };
  if (c >= 71 && c <= 77) return { text: c === 75 ? 'Heavy snow' : c === 71 ? 'Light snow' : c === 77 ? 'Snow grains' : 'Snow', kind: 'snow' };
  if (c >= 80 && c <= 82) return { text: c === 82 ? 'Violent showers' : 'Rain showers', kind: 'rain' };
  if (c === 85 || c === 86) return { text: 'Snow showers', kind: 'snow' };
  if (c >= 95) return { text: c === 95 ? 'Thunderstorm' : 'Thunderstorm with hail', kind: 'storm' };
  return { text: 'Unknown', kind: 'cloudy' };
}

type Num = number | null | undefined;
const n = (v: Num, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Open-Meteo's forecast JSON → what the Home screen shows. Exported for tests. */
export function parseForecast(j: any, place: string, nowMs = Date.now()): Weather {
  if (!j || j.error) throw new Error(j?.reason || 'The weather service sent nothing usable.');
  const cur = j.current ?? {};
  const cd = describeCode(n(cur.weather_code));
  const now: WeatherNow = {
    temp: n(cur.temperature_2m), feels: n(cur.apparent_temperature, n(cur.temperature_2m)), humidity: n(cur.relative_humidity_2m),
    wind: n(cur.wind_speed_10m), windDir: n(cur.wind_direction_10m), precip: n(cur.precipitation), code: n(cur.weather_code),
    isDay: cur.is_day !== 0, ...cd,
  };
  const h = j.hourly ?? {};
  const hours: WeatherHour[] = [];
  const times: string[] = Array.isArray(h.time) ? h.time : [];
  // From the current hour (in the place's local time), the next 24.
  const curTime = typeof cur.time === 'string' ? cur.time.slice(0, 13) : '';
  let start = Math.max(0, times.findIndex((t) => t.slice(0, 13) >= curTime));
  if (!curTime) start = 0;
  for (let i = start; i < Math.min(times.length, start + 24); i++) {
    const code = n(h.weather_code?.[i]);
    hours.push({ time: times[i], temp: n(h.temperature_2m?.[i]), pop: n(h.precipitation_probability?.[i]), code, kind: describeCode(code).kind });
  }
  const d = j.daily ?? {};
  const days: WeatherDay[] = (Array.isArray(d.time) ? d.time : []).slice(0, 7).map((date: string, i: number) => {
    const code = n(d.weather_code?.[i]);
    const dc = describeCode(code);
    return { date, hi: n(d.temperature_2m_max?.[i]), lo: n(d.temperature_2m_min?.[i]), pop: n(d.precipitation_probability_max?.[i]), code, kind: dc.kind, text: dc.text, sunrise: String(d.sunrise?.[i] ?? ''), sunset: String(d.sunset?.[i] ?? ''), uv: n(d.uv_index_max?.[i]) };
  });
  return { place, timezone: String(j.timezone ?? ''), fetchedAt: nowMs, now, hours, days };
}

const cacheFile = () => path.join(app.getPath('userData'), 'weather.json');
let mem: { city: string; w: Weather } | null = null;
let geo: { city: string; lat: number; lon: number; place: string } | null = null;
const FRESH_MS = 15 * 60_000;

async function getJson(url: string): Promise<any> {
  const r = await net.fetch(url, { headers: { accept: 'application/json' } });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.reason || `the weather service answered ${r.status}`);
  return j;
}

/** The weather for a city name, cached for 15 minutes (and the last good answer kept if the network is down). */
export async function getWeather(city: string, force = false): Promise<Weather> {
  const c = city.trim();
  if (!c) throw new Error('Set your city to see the weather.');
  if (!mem) { try { mem = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch { /* none yet */ } }
  if (!force && mem && mem.city.toLowerCase() === c.toLowerCase() && Date.now() - mem.w.fetchedAt < FRESH_MS) return mem.w;
  try {
    if (!geo || geo.city.toLowerCase() !== c.toLowerCase()) {
      const g = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(c)}&count=1&language=en&format=json`);
      const r = g?.results?.[0];
      if (!r) throw new Error(`Couldn't find a place called "${c}". Try "City, Country".`);
      geo = { city: c, lat: r.latitude, lon: r.longitude, place: [r.name, r.admin1, r.country_code].filter(Boolean).join(', ') };
    }
    const q = new URLSearchParams({
      latitude: String(geo.lat), longitude: String(geo.lon), timezone: 'auto', forecast_days: '7',
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,precipitation,is_day',
      hourly: 'temperature_2m,precipitation_probability,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max',
    });
    const w = parseForecast(await getJson(`https://api.open-meteo.com/v1/forecast?${q}`), geo.place);
    mem = { city: c, w };
    try { fs.writeFileSync(cacheFile(), JSON.stringify(mem)); } catch { /* best effort */ }
    return w;
  } catch (e) {
    if (mem && mem.city.toLowerCase() === c.toLowerCase()) return mem.w; // stale beats nothing
    throw e;
  }
}

/** Moon phase 0..1 (0 new, 0.5 full) for a date: no network needed. Exported for tests. */
export function moonPhase(d: Date): number {
  const synodic = 29.530588853;
  const ref = Date.UTC(2000, 0, 6, 18, 14); // a known new moon
  const days = (d.getTime() - ref) / 86_400_000;
  return (((days % synodic) + synodic) % synodic) / synodic;
}
export function moonName(p: number): string {
  const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
  return names[Math.round(p * 8) % 8];
}
