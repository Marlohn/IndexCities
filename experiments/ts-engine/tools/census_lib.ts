/**
 * Shared parsing/formatting for the census tools (compare_census.ts and
 * compare_reaction.ts): the official headless prints pt-BR decimals, and both
 * tools need the same tables.
 */
export const DASH = '–';

export function fmt(n: number, d = 0): string {
  if (!Number.isFinite(n)) return DASH;
  return n.toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d });
}

/** Compact ratio: plain up to 3 digits, scientific beyond (difference is the point). */
export function ratio(r: number): string {
  if (!Number.isFinite(r) || r <= 0) return DASH;
  if (r >= 1000 || r < 0.01) return r.toExponential(1).replace('.', ',').replace('e+', 'e');
  return fmt(r, 2);
}

export function pct(x: number): string {
  return Number.isFinite(x) ? `${fmt(100 * x, 1)}%` : DASH;
}

export function table(header: string[], rows: string[][], widths: number[]): void {
  const line = (cells: string[]): string =>
    cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  console.log(line(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of rows) console.log(line(r));
}

// --------------------------------------------------------------- official census

/** One `Stats(...)` line of the official headless: pop=47 alive=47 ... satisfaction=71,094768 */
export type Stats = Record<string, number>;

export interface OffCensus {
  fixture: string;
  warmup: Stats | null;
  days: Stats[];
  perDay: number;
  /** parados/andando/em veículo, as fractions of citizen-steps. */
  states: { stopped: number; walking: number; inVehicle: number } | null;
  /** vehicles in trip and the sum of the held-vehicle causes, as fractions. */
  vehicleInTrip: number;
  vehicleHeld: number;
  /** --growth: houses per simulated hour, hours advanced and population after it. */
  growth: { housesPerHour: number; hours: number; pop: number } | null;
  invariantsOk: boolean;
  saveSha: string;
}

/** pt-BR decimals use comma; every parsed value is normalized here. */
export function num(raw: string | undefined): number {
  if (raw === undefined) return NaN;
  return Number(raw.replace(',', '.'));
}

export function parseStats(line: string): Stats {
  const stats: Stats = {};
  const from = line.indexOf('pop=');
  if (from < 0) return stats;
  for (const m of line.slice(from).matchAll(/([A-Za-z]+)=([^\s]+)/g)) {
    stats[m[1]] = num(m[2]);
  }
  return stats;
}

export function parseOffCensus(text: string): OffCensus {
  const out: OffCensus = {
    fixture: '',
    warmup: null,
    days: [],
    perDay: NaN,
    states: null,
    vehicleInTrip: NaN,
    vehicleHeld: NaN,
    growth: null,
    invariantsOk: false,
    saveSha: '',
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('FIXTURE ')) out.fixture = line.slice('FIXTURE '.length);
    else if (line.startsWith('WARMUP ')) out.warmup = parseStats(line);
    else if (line.startsWith('DAY ')) out.days.push(parseStats(line));
    else if (line.includes('SIMs parados')) {
      const m = line.match(
        /parados[^:]*:\s*([\d.,]+)%\s+andando:\s*([\d.,]+)%\s+em veículo:\s*([\d.,]+)%/,
      );
      if (m) {
        out.states = {
          stopped: num(m[1]) / 100,
          walking: num(m[2]) / 100,
          inVehicle: num(m[3]) / 100,
        };
      }
    } else if (line.includes('veículos em viagem:')) {
      const m = line.match(/veículos em viagem:\s*([\d.,]+)%\s+livres:\s*([\d.,]+)%/);
      if (m) out.vehicleInTrip = num(m[1]) / 100;
    } else if (line.includes('retido "')) {
      const m = line.match(/retido "[^"]+":\s*([\d.,]+)%/);
      if (m) out.vehicleHeld = (Number.isFinite(out.vehicleHeld) ? out.vehicleHeld : 0) + num(m[1]) / 100;
    } else if (line.startsWith('GROWTH ')) {
      const m = line.match(/GROWTH (\d+) casas\/h por (\d+) h .*pop=(\d+)/);
      if (m) {
        out.growth = { housesPerHour: Number(m[1]), hours: Number(m[2]), pop: Number(m[3]) };
      }
    } else if (line.startsWith('SUMMARY ')) {
      const m = line.match(/perDay=([\d.,]+)s/);
      if (m) out.perDay = num(m[1]);
    } else if (line.trim() === 'INVARIANTS OK') out.invariantsOk = true;
    else if (line.startsWith('SAVE ')) {
      const m = line.match(/sha256=([0-9A-F]+)/);
      if (m) out.saveSha = m[1];
    }
  }
  return out;
}
