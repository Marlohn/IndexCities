/**
 * Append-only city chronicle.
 *
 * Every socially meaningful fact (a birth, a death, a marriage, a move, a hire,
 * a bankruptcy) is written here with its exact simulated minute. Individual Sim
 * state is authoritative for the present; the chronicle is authoritative for
 * what happened and why, so the city keeps a real history instead of being a
 * stateless snapshot.
 *
 * Storage is columnar and grows by doubling; values are read through cursors so
 * that historians can scan millions of records without materialising objects.
 */
export class History {
  cap: number;
  n = 0;
  minute: Int32Array;
  code: Uint8Array;
  a: Int32Array;
  b: Int32Array;
  c: Float32Array;

  constructor(cap = 1 << 14) {
    this.cap = cap;
    this.minute = new Int32Array(cap);
    this.code = new Uint8Array(cap);
    this.a = new Int32Array(cap);
    this.b = new Int32Array(cap);
    this.c = new Float32Array(cap);
  }

  private grow(): void {
    const cap = this.cap * 2;
    const minute = new Int32Array(cap);
    const code = new Uint8Array(cap);
    const a = new Int32Array(cap);
    const b = new Int32Array(cap);
    const c = new Float32Array(cap);
    minute.set(this.minute);
    code.set(this.code);
    a.set(this.a);
    b.set(this.b);
    c.set(this.c);
    this.minute = minute;
    this.code = code;
    this.a = a;
    this.b = b;
    this.c = c;
    this.cap = cap;
  }

  add(minute: number, code: number, a: number, b = 0, c = 0): void {
    if (this.n === this.cap) this.grow();
    const i = this.n++;
    this.minute[i] = minute;
    this.code[i] = code;
    this.a[i] = a;
    this.b[i] = b;
    this.c[i] = c;
  }

  /** Number of records of a given code (linear scan, fine for reports). */
  count(code: number): number {
    const c = this.code;
    let n = 0;
    for (let i = 0; i < this.n; i++) if (c[i] === code) n++;
    return n;
  }

  /** Visits records in [from, to) matching an optional code mask. */
  scan(from: number, to: number, code: number, visit: (i: number) => void): void {
    const hi = Math.min(to, this.n);
    const c = this.code;
    for (let i = from; i < hi; i++) if (code < 0 || c[i] === code) visit(i);
  }
}

export const EV = {
  BIRTH: 1,
  DEATH: 2,
  MARRIAGE: 3,
  DIVORCE: 4,
  MOVE_IN: 5,
  MOVE_OUT: 6,
  HIRED: 7,
  FIRED: 8,
  GRADUATE: 9,
  RETIRE: 10,
  FIRM_FOUNDED: 11,
  FIRM_BANKRUPT: 12,
  LEFT_HOME: 13,
  ORPHANED: 14,
  WIDOWED: 15,
  PROMOTED: 16,
  MIGRATE_IN: 17,
  MIGRATE_OUT: 18,
  BOUGHT_HOME: 19,
  EVICTED: 20,
} as const;

export type EventCode = (typeof EV)[keyof typeof EV];

export const EV_NAMES: Record<number, string> = {
  [EV.BIRTH]: 'nascimento',
  [EV.DEATH]: 'morte',
  [EV.MARRIAGE]: 'casamento',
  [EV.DIVORCE]: 'divorcio',
  [EV.MOVE_IN]: 'mudanca',
  [EV.MOVE_OUT]: 'saida-de-casa',
  [EV.HIRED]: 'contratacao',
  [EV.FIRED]: 'demissao',
  [EV.GRADUATE]: 'formatura',
  [EV.RETIRE]: 'aposentadoria',
  [EV.FIRM_FOUNDED]: 'empresa-fundada',
  [EV.FIRM_BANKRUPT]: 'falencia',
  [EV.LEFT_HOME]: 'saiu-da-casa-dos-pais',
  [EV.ORPHANED]: 'orfao',
  [EV.WIDOWED]: 'viuvez',
  [EV.PROMOTED]: 'promocao',
  [EV.MIGRATE_IN]: 'imigracao',
  [EV.MIGRATE_OUT]: 'emigracao',
  [EV.BOUGHT_HOME]: 'compra-de-imovel',
  [EV.EVICTED]: 'despejo',
};
