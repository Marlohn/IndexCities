import { Rng } from '../core/rng.ts';
import { EventHeap } from '../core/heap.ts';
import { History } from '../core/hist.ts';
import { DAYS_PER_YEAR, MIN_PER_DAY, MIN_PER_YEAR, SEV, SECTOR } from './constants.ts';
import { genesis } from './genesis.ts';
import { initRoads, rebuildRoutes } from './traffic.ts';
import { EntityTraffic } from './entities.ts';
import { planDay } from './plan.ts';
import { routineEvent } from './routine.ts';
import { finishDay } from './daily.ts';
import { clamp } from '../core/math.ts';
import { B } from './balance.ts';

/** Default fertility scale, mirrored from the balance table. */
const B_FERTILITY = B.FERTILITY_SCALE;

export interface Config {
  seed: number;
  /** Target initial population. The city may grow well beyond this. */
  pop: number;
  /** Road/district grid is grid x grid. */
  grid: number;
  simCapacity: number;
  householdCapacity: number;
  homeCapacity: number;
  firmCapacity: number;
  startYear: number;
  taxRate: number;
  /** Calibration knob for realised fertility (see B.FERTILITY_SCALE). */
  fertilityScale: number;
  /** Entity-level traffic (cars, pedestrians) instead of edge flow. */
  physicalTraffic: boolean;
  /** Stress load: every adult 18-64 travels twice a day, employed or not. */
  stress: boolean;
  /** Diagnostic: suppresses shopping trips to isolate their traffic. */
  noShop?: boolean;
  /** Annual property-tax rates, the six municipal controls of the SPEC:
   * residential, commercial and industrial, each low/high density. */
  taxResLow: number;
  taxResHigh: number;
  taxComLow: number;
  taxComHigh: number;
  taxIndLow: number;
  taxIndHigh: number;
  verbose: boolean;
}

/**
 * Road grid that grows with the city.
 *
 * A fixed 10x10 lattice was the measured bottleneck at scale: 20k residents
 * already showed 100-minute commutes and 4.6x congestion, 50k showed 121
 * minutes and 5.6x. Road capacity scales with the number of edges, i.e. with
 * grid^2, so a sub-linear law keeps vehicles per edge bounded while the
 * O(grid^4) route cache stays small. Calibrated so 10k keeps the original
 * 10x10 grid (the benchmark is unchanged), 20k uses 12x12, 50k 16x16 and
 * 100k the cap of 20x20 (~50 MB of route cache).
 */
export function gridForPopulation(pop: number): number {
  if (!(pop > 0)) return 10;
  const g = Math.round(10 * Math.pow(pop / 10_000, 0.3));
  return Math.max(8, Math.min(20, g));
}

export function defaultConfig(partial: Partial<Config> = {}): Config {
  const pop = partial.pop ?? 10_000;
  return {
    seed: 1,
    pop: 10_000,
    grid: gridForPopulation(pop),
    simCapacity: 131_072,
    householdCapacity: 65_536,
    homeCapacity: 32_768,
    firmCapacity: 8_192,
    startYear: 2026,
    taxRate: 0.12,
    fertilityScale: B_FERTILITY,
    physicalTraffic: false,
    stress: false,
    taxResLow: 0.004,
    taxResHigh: 0.005,
    taxComLow: 0.006,
    taxComHigh: 0.008,
    taxIndLow: 0.005,
    taxIndHigh: 0.007,
    verbose: false,
    ...partial,
  };
}

/** Number of entries used for aging/partner-search buckets. */
const AGE_MAX = 110;

export class World {
  cfg: Config;
  rng: Rng;
  heap: EventHeap;
  hist: History;

  /** Current simulated day (0 = Jan 1st of cfg.startYear). */
  day = 0;
  /** Number of living Sims. */
  population = 0;
  /** Next stable Sim id (ids are never reused). */
  nextSimId = 1;
  /** High-water mark of Sim slots ever used. */
  simHigh = 0;
  freeSimHead = -1;

  // ---------------------------------------------------------------- Sims (SoA)
  alive: Uint8Array;
  sId: Int32Array;
  sSex: Uint8Array;
  /** Stable id -> sex. Survives slot reuse, so dead Sims keep their identity. */
  sexById: Uint8Array;
  sBirth: Int32Array;
  sDeath: Int32Array;
  sMother: Int32Array;
  sFather: Int32Array;
  sHousehold: Int32Array;
  sPartner: Int32Array;
  sHome: Int32Array;
  /** Street node where the Sim physically is right now (home, work, shop). */
  sPos: Int32Array;
  /** Today's itinerary, for analytical position queries (no per-second work):
   * destination node, departure, arrival and the time the return starts.
   * -1 in sTripDest means the Sim stayed home all day. */
  sTripDest: Int32Array;
  sTripDepart: Int32Array;
  sTripArrive: Int32Array;
  sTripBack: Int32Array;
  /** Mode used on the outbound leg, reused on the return. */
  sTripMode: Int32Array;
  /** Today's shift window (minutes of the day) and minutes late on arrival. */
  sShiftStart: Int32Array;
  sShiftEnd: Int32Array;
  sLateMin: Int32Array;
  /** When the next daily event should fire, so the chain can end correctly. */
  sNextWake: Int32Array;
  /** School days attended and missed this month: education only progresses
   * with real attendance (SPEC: enrolment alone does not teach). */
  sSchoolDays: Int32Array;
  sSchoolMissed: Int32Array;
  /** Days this Sim ended hungry (food need below 30): the robust metric,
   * instead of a single end-of-run snapshot. */
  sHungryDays: Int32Array;
  sJob: Int32Array;
  sJobSince: Int32Array;
  sSalary: Float32Array;
  sPension: Float32Array;
  sEducation: Float32Array;
  sSkill: Float32Array;
  sTalent: Float32Array;
  sAmbition: Float32Array;
  sSociability: Float32Array;
  sVitality: Float32Array;
  sPrudence: Float32Array;
  sHealth: Float32Array;
  sHappiness: Float32Array;
  sCash: Float32Array;
  sFood: Float32Array;
  sEnergy: Float32Array;
  sHygiene: Float32Array;
  sSocial: Float32Array;
  sFun: Float32Array;
  sNeedUpd: Int32Array;
  sMetabolism: Float32Array;
  sFertility: Float32Array;
  sEvMin: Int32Array;
  sEvCode: Uint8Array;
  sEvVer: Int32Array;
  sMemNext: Int32Array;
  sCat: Uint8Array;
  sStudentUntil: Int32Array;
  sJobPrev: Int32Array;
  sJobNext: Int32Array;
  sLastSalary: Float32Array;
  sFreeNext: Int32Array;
  sAgeAtDeath: Float32Array;
  sChildren: Int32Array;
  sCommute: Float32Array;
  /** Car-only commute sum and count (criterion <45 min). */
  carCommuteSum = 0;
  carCommuteN = 0;
  /** Car trips attempted and how many fell back to bus/walk (diagnostic). */
  carAttempts = 0;
  carFallbacks = 0;
  sDaysUnemployed: Int32Array;

  // ---------------------------------------------------------- Households (SoA)
  hAlive: Uint8Array;
  hHead: Int32Array;
  hMembers: Int32Array;
  hHome: Int32Array;
  hCash: Float32Array;
  hRent: Float32Array;
  hFounded: Int32Array;
  hFreeNext: Int32Array;
  hHigh = 0;
  hFreeHead = -1;
  hEvMin: Int32Array;
  hEvCode: Uint8Array;
  hEvVer: Int32Array;
  hDebtMonths: Int32Array;
  hIncome: Float32Array;
  hMovedAt: Int32Array;
  /** Head of the homes owned by this household (intrusive list). */
  hOwnedHead: Int32Array;
  /** Cars owned by the household (one per driving-age adult, capped). */
  hCars: Int32Array;
  /** Meals stored at home, bought on real shopping trips. */
  hPantry: Float32Array;
  /** Unpaid water/energy bills: real debt to the city, never revenue. */
  hDebt: Float32Array;
  /** Unpaid rent and utilities: real arrears to the home's owner or the city. */
  hArrears: Float32Array;
  householdCount = 0;

  // ---------------------------------------------------------------- Homes (SoA)
  oAlive: Uint8Array;
  oKind: Uint8Array;
  oCap: Int32Array;
  oOcc: Int32Array;
  oHouseholds: Int32Array;
  oQuality: Float32Array;
  oRent: Float32Array;
  oDistrict: Int32Array;
  oPrice: Float32Array;
  /** Owning household, or -1 when the home is municipal. */
  oOwner: Int32Array;
  /** Private garage of each unit: 1 occupied, 0 free (ownership, not shared). */
  oGarage: Int32Array;
  /** Next home owned by the same household (intrusive list). */
  oOwnerNext: Int32Array;
  oBuilt: Int32Array;
  oFreeNext: Int32Array;
  oHigh = 0;
  oFreeHead = -1;
  homeCount = 0;
  /** Construction sites: a home ordered, paid and in progress. It only
   * becomes a home when its days are over (SPEC: real works with time). */
  siteCount = 0;
  siteKind = new Uint8Array(512);
  siteDistrict = new Int32Array(512);
  siteDaysLeft = new Int32Array(512);
  siteCost = new Float32Array(512);

  // ---------------------------------------------------------------- Firms (SoA)
  fAlive: Uint8Array;
  fSector: Uint8Array;
  fDistrict: Int32Array;
  fWorkers: Int32Array;
  fPositions: Int32Array;
  fWage: Float32Array;
  fCash: Float32Array;
  /** Food warehouse of a firm (industry produces, retail sells). */
  fFood: Float32Array;
  /** Recent sales (deliveries out), decayed monthly: drives adaptive production. */
  fSold: Float32Array;
  /** Goods already on a truck to this shop: not on the shelf yet, but ordered. */
  fIncoming: Float32Array;
  /** Monetary value of the shelf: the weighted average cost is the basis of
   * the shop's price (standard inventory accounting). */
  fStockValue: Float32Array;
  /** This shop's own sale price per meal and meals sold this month. */
  fPrice: Float32Array;
  fMealsSold: Float32Array;
  /** Purchases paid this month (wholesale, imports): real outflow that must
   * count against profit, not only against cash. */
  fPurchases: Float32Array;
  fRevenue: Float32Array;
  fCost: Float32Array;
  fProfit: Float32Array;
  fProductivity: Float32Array;
  fFounded: Int32Array;
  fQuality: Float32Array;
  fFounder: Int32Array;
  fLossMonths: Int32Array;
  fFreeNext: Int32Array;
  fWorkerHead: Int32Array;
  fHigh = 0;
  fFreeHead = -1;
  firmCount = 0;

  // ------------------------------------------------------------------ Economy
  treasury = 0;
  sectorWorkers: Int32Array;
  sectorSpend: Float32Array; // consumer spending accumulated today, by sector
  sectorRevenue: Float32Array; // revenue distributed today, by sector
  priceLevel = 1;
  employed = 0;
  unemployedAdults = 0;
  gdpToday = 0;
  gdpYear = 0;
  lastSpend = 0;
  peakMaxRatio = 1;
  loadedEdges = 0;
  lastTrips = 0;

  // ------------------------------------------------------------------ Traffic
  nodeCount = 0;
  edgeCount = 0;
  adjStart: Int32Array;
  adjEdge: Int32Array;
  adjTo: Int32Array;
  edgeA: Int32Array;
  edgeB: Int32Array;
  /** 1 = the street is closed (works, blockade, test). Rebuild routes after. */
  edgeClosed: Uint8Array;
  edgeCap: Float32Array;
  edgeFree: Float32Array;
  /** Per direction, per peak: [edge*4 + peak*2 + dir], dir 0 = A→B, 1 = B→A.
   * A 1+1 street has one lane per direction, so each direction queues alone. */
  edgeTime: Float32Array;
  edgeCong: Float32Array; // slowly-smoothed volume/capacity ratio, used for routing
  routeLen: Uint8Array;
  routeEdges: Int32Array;
  routeStride = 0;
  odTime: Float32Array;
  odStamp: Int32Array;
  odEpoch = 1;
  routeEpoch = 0;
  flow: Float32Array; // same layout as edgeTime
  flowPrev: Float32Array;
  tripsToday = 0;
  totalCommuteMin = 0;
  commuteSamples = 0;
  congestionIndex = 1;
  yearCongestionSum = 0;
  yearCongestionDays = 0;
  minPopulationSeen = 0;
  maxPopulationSeen = 0;
  /** How many times the road network was expanded during the run. */
  roadsGrown = 0;
  /** Optional per-hour hook for diagnostics and invariant bisection. */
  hourHook: (() => void) | null = null;
  /** Absolute second of the last stepped traffic step (for entity stamps). */
  stepClockAbs = 0;
  /** Current second of the day loop (absolute minutes * 60 + sec). */
  loopSecAbs = 0;
  /** Diagnostic event guard: aborts a day that processes too many events and
   * dumps the most repeated (Sim, code, minute). 0 disables it. */
  eventGuard = 0;
  eventsToday = 0;
  /** Departures by type (trabalho, tarefa, volta, compras) and 15-min bin. */
  diagDepart = new Float32Array(4 * 96);
  evCodeCount = new Int32Array(32);
  evRingEnt = new Int32Array(64);
  evRingCode = new Int32Array(64);
  evRingMinute = new Int32Array(64);
  evRingPos = 0;
  /** Every player intervention, in order: replaying them on the same seed
   * reproduces the session exactly (the deterministic save format). */
  interventions: Array<{ day: number; kind: string; a: number; b: number }> = [];

  // Food supply chain: a physical stock of meals, produced by industry
  // workers, consumed by meals and priced by scarcity. The money side is
  // unchanged (households pay for meals as before); the stock only decides
  // whether a meal exists and how expensive it is. A city that outgrows its
  // food production gets real hunger, not a silent number.
  foodStock = 0;
  foodPrice = 1;
  foodConsumedToday = 0;
  foodProducedToday = 0;
  /** Number of staffed shops open today: without one, food is inaccessible. */
  retailOpen = 0;
  /** Deliveries in transit: goods leave the producer at dispatch and reach the
   * shop only when the truck trip has completed. Fixed capacity, swapped on
   * delivery (no allocation in the hot path). */
  shipUnits = new Float32Array(256);
  shipArrive = new Int32Array(256);
  /** Shop that receives each shipment (the goods belong to a specific store). */
  shipShop = new Int32Array(256);
  /** Unit price paid for each shipment (wholesale or import). */
  shipPrice = new Float32Array(256);
  shipCount = 0;
  /** Staffed shops of the day, for O(1) choices by Sims. */
  shopList = new Int32Array(512);
  shopListCount = 0;
  /** The retail firm Sims visit to buy food; -1 when none is staffed. */
  shopFirm = -1;
  /** Money households spent on meals today. It belongs to the shops that sold
   * the food, not to the generic sector pool: a shop pays its supplier and
   * must receive the sale. */
  foodSpendToday = 0;
  /** Trips by mode, cumulative: car, bus, bike, walk, truck. */
  modeTrips = [0, 0, 0, 0, 0];

  // External money flows, accumulated for the conservation audit. Every unit
  // that appears or disappears must be attributable to one of these.
  exportsTotal = 0;
  importsTotal = 0;
  capitalImportsTotal = 0;
  /** Savings brought by immigrants from outside the city. */
  migrationCapital = 0;
  /** Money held outside the city (SPEC: Reserva Global). Every external flow
   * moves money between it and the agents, so the total supply is fixed. */
  globalReserve = 100_000_000;
  /** Debt of the city to the Global Reserve (municipal loans, SPEC). */
  municipalDebt = 0;

  // ------------------------------------------------------------------- Stats
  yearBirths = 0;
  yearDeaths = 0;
  yearMarriages = 0;
  yearDivorces = 0;
  yearHires = 0;
  yearFires = 0;
  yearMoves = 0;
  yearBankrupt = 0;
  yearFounded = 0;
  yearMigrations = 0;
  yearGrad = 0;
  yearSpend = 0;
  /** Homes bought by households from the municipal stock. */
  homesSold = 0;
  /** Establishments opened by existing firms (branch expansion). */
  branchesOpened = 0;
  dayBirths = 0;
  dayDeaths = 0;
  dayMarriages = 0;
  dayDivorces = 0;
  dayHires = 0;
  dayFires = 0;
  dayMoves = 0;
  dayBankrupt = 0;
  dayFounded = 0;

  // Work-cycle counters for the current day (read by tests and the report).
  wagesPaidToday = 0;
  shiftsWorkedToday = 0;
  missedWorkToday = 0;
  mealsBoughtToday = 0;
  mealsEatenToday = 0;
  /** Entity-level traffic when physicalTraffic is on. */
  traffic: EntityTraffic | null = null;
  /** Destination for a stress-mode trip when the Sim has no job. */
  sStressDest: Int32Array;
  /** Pending entity of each Sim (-1 when none). */
  sEntity: Int32Array;
  /** Departure retries after waiting in the garage. */
  sDepartTries: Int32Array;
  /** Retries of the return leg when the street in front is full. */
  sReturnTries: Int32Array;
  /** Street parking node occupied by this Sim's car (-1 if none). */
  sParkedAt: Int32Array;
  /** Absolute minute when the entity physically arrived (diagnostic). */
  sArriveMinute: Int32Array;
  arriveDelaySum = 0;
  arriveDelayN = 0;
  /** Fuel held by the shops/posts: a car trip consumes one unit. */
  fuelStock = 0;
  fuelPrice = 1;
  /** Money households spent on fuel today (retail revenue). */
  fuelSpendToday = 0;
  /** Import cost by item, for diagnosis: where the money leaves the city. */
  foodImportCost = 0;
  fuelImportCost = 0;
  marketImportCost = 0;
  /** Demand in each sector that no local firm could serve (diagnostic). */
  importBySector = new Float32Array(4);
  /** Failed shopping attempts by cause (diagnostic). */
  shopFailNoMoney = 0;
  shopFailNoStock = 0;
  shopFailNoRoute = 0;
  /** Truck deliveries dispatched today (fleet budget, reset each day). */
  deliveriesToday = 0;
  /** Meals on trucks, not yet in any shop. */
  foodInTransit = 0;

  // ------------------------------------------------------------ infrastructure
  /** Installed municipal capacity (units per day). */
  waterCapacity = 0;
  energyCapacity = 0;
  sewageCapacity = 0;
  /** Demand and effective supply of the last daily pass. */
  waterDemand = 0;
  energyDemand = 0;
  sewageDemand = 0;
  waterSupply = 0;
  energySupply = 0;
  /** Share of demand actually served (0..1): a deficit is partial, never a
   * silent full service. */
  waterServed = 1;
  energyServed = 1;
  sewageServed = 1;
  /** Production/household factor from the worst served service. */
  serviceFactor = 1;
  /** Smooth daily wind factor for the wind farm. */
  windFactor = 1;
  /** Pollution of the natural water source from untreated sewage. */
  pollution = 0;
  /** Multiplier on treatment cost caused by pollution. */
  waterTreatmentCost = 1;
  infraUpkeepMonth = 0;
  infraBuiltMonth = 0;
  infraBilledMonth = 0;
  infraReceivedMonth = 0;
  /** Property tax collected in the current month, for diagnostics. */
  propertyTaxMonth = 0;

  /** Yearly aggregates, one row per simulated year. */
  yearly: YearStats[] = [];

  // Age/sex buckets for O(1) partner and hiring searches.
  singlesM: number[][];
  singlesF: number[][];
  singlePos: Int32Array;
  singleBucket: Int8Array; // 0 = not single, 1 = male, 2 = female
  singleAge: Int32Array; // age bucket used when the Sim entered the market

  // Compact lists of live entities, rebuilt monthly so daily passes never scan
  // the full (mostly empty) capacity.
  aliveFirms: Int32Array;
  aliveFirmCount = 0;
  aliveHouseholds: Int32Array;
  aliveHouseholdCount = 0;
  aliveHomes: Int32Array;
  aliveHomeCount = 0;
  aliveSims: Int32Array;
  aliveSimCount = 0;

  // Scratch buffers reused every day (avoid per-day allocation).
  vacancyList: Int32Array;
  vacancyCount = 0;

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.rng = new Rng(cfg.seed);
    this.heap = new EventHeap(1 << 19);
    this.hist = new History(1 << 18);

    const C = cfg.simCapacity;
    const i32 = (fill = 0): Int32Array => {
      const a = new Int32Array(C);
      if (fill !== 0) a.fill(fill);
      return a;
    };
    const f32 = (v = 0): Float32Array => {
      const a = new Float32Array(C);
      if (v !== 0) a.fill(v);
      return a;
    };

    this.alive = new Uint8Array(C);
    this.sId = i32();
    this.sSex = new Uint8Array(C);
    this.sexById = new Uint8Array(1 << 20);
    this.sBirth = i32();
    this.sDeath = i32(-1);
    this.sMother = i32(-1);
    this.sFather = i32(-1);
    this.sHousehold = i32(-1);
    this.sPartner = i32(-1);
    this.sHome = i32(-1);
    this.sPos = i32(-1);
    this.sTripDest = i32(-1);
    this.sTripDepart = i32(-1);
    this.sTripArrive = i32(-1);
    this.sTripBack = i32(-1);
    this.sTripMode = i32();
    this.sShiftStart = i32(-1);
    this.sShiftEnd = i32(-1);
    this.sLateMin = i32();
    this.sNextWake = i32();
    this.sSchoolDays = i32();
    this.sSchoolMissed = i32();
    this.sHungryDays = i32();
    this.sStressDest = i32(-1);
    this.sEntity = i32(-1);
    this.sDepartTries = i32();
    this.sReturnTries = i32();
    this.sParkedAt = i32(-1);
    this.sArriveMinute = i32(-1);
    this.sJob = i32(-1);
    this.sJobSince = i32();
    this.sSalary = f32();
    this.sPension = f32();
    this.sEducation = f32();
    this.sSkill = f32();
    this.sTalent = f32();
    this.sAmbition = f32();
    this.sSociability = f32();
    this.sVitality = f32();
    this.sPrudence = f32();
    this.sHealth = f32(100);
    this.sHappiness = f32(50);
    this.sCash = f32();
    this.sFood = f32(80);
    this.sEnergy = f32(80);
    this.sHygiene = f32(80);
    this.sSocial = f32(70);
    this.sFun = f32(70);
    this.sNeedUpd = i32();
    this.sMetabolism = f32(1);
    this.sFertility = f32(1);
    this.sEvMin = i32();
    this.sEvCode = new Uint8Array(C);
    this.sEvVer = i32();
    this.sMemNext = i32(-1);
    this.sCat = new Uint8Array(C);
    this.sStudentUntil = i32();
    this.sJobPrev = i32(-1);
    this.sJobNext = i32(-1);
    this.sLastSalary = f32();
    this.sFreeNext = i32(-1);
    this.sAgeAtDeath = f32();
    this.sChildren = i32();
    this.sCommute = f32();
    this.sDaysUnemployed = i32();

    const H = cfg.householdCapacity;
    const h32 = (fill = 0): Int32Array => {
      const a = new Int32Array(H);
      if (fill !== 0) a.fill(fill);
      return a;
    };
    const hf = (): Float32Array => new Float32Array(H);
    this.hAlive = new Uint8Array(H);
    this.hHead = h32(-1);
    this.hMembers = h32();
    this.hHome = h32(-1);
    this.hCash = hf();
    this.hRent = hf();
    this.hFounded = h32();
    this.hFreeNext = h32(-1);
    this.hEvMin = h32();
    this.hEvCode = new Uint8Array(H);
    this.hEvVer = h32();
    this.hDebtMonths = h32();
    this.hIncome = hf();
    this.hMovedAt = h32(-1);
    this.hOwnedHead = h32(-1);
    this.hCars = h32();
    this.hPantry = hf();
    this.hDebt = hf();
    this.hArrears = hf();

    const O = cfg.homeCapacity;
    const o32 = (fill = 0): Int32Array => {
      const a = new Int32Array(O);
      if (fill !== 0) a.fill(fill);
      return a;
    };
    this.oAlive = new Uint8Array(O);
    this.oKind = new Uint8Array(O);
    this.oCap = o32();
    this.oOcc = o32();
    this.oHouseholds = o32();
    this.oQuality = new Float32Array(O);
    this.oRent = new Float32Array(O);
    this.oDistrict = o32();
    this.oPrice = new Float32Array(O);
    this.oOwner = o32(-1);
    this.oGarage = o32();
    this.oOwnerNext = o32(-1);
    this.oBuilt = o32();
    this.oFreeNext = o32(-1);

    const F = cfg.firmCapacity;
    const f32a = (): Float32Array => new Float32Array(F);
    this.fAlive = new Uint8Array(F);
    this.fSector = new Uint8Array(F);
    this.fDistrict = new Int32Array(F);
    this.fWorkers = new Int32Array(F);
    this.fPositions = new Int32Array(F);
    this.fWage = f32a();
    this.fCash = f32a();
    this.fFood = f32a();
    this.fSold = f32a();
    this.fIncoming = f32a();
    this.fPrice = f32a();
    this.fStockValue = f32a();
    this.fMealsSold = f32a();
    this.fPurchases = f32a();
    this.fRevenue = f32a();
    this.fCost = f32a();
    this.fProfit = f32a();
    this.fProductivity = f32a();
    this.fFounded = new Int32Array(F);
    this.fQuality = f32a();
    this.fFounder = new Int32Array(F);
    this.fLossMonths = new Int32Array(F);
    this.fFreeNext = new Int32Array(F);
    this.fWorkerHead = new Int32Array(F);

    this.sectorWorkers = new Int32Array(4);
    this.sectorSpend = new Float32Array(4);
    this.sectorRevenue = new Float32Array(4);

    const nodes = cfg.grid * cfg.grid;
    this.nodeCount = nodes;
    this.adjStart = new Int32Array(nodes + 1);
    this.adjEdge = new Int32Array(nodes * 8);
    this.adjTo = new Int32Array(nodes * 8);
    this.edgeA = new Int32Array(0);
    this.edgeB = new Int32Array(0);
    this.edgeClosed = new Uint8Array(0);
    this.edgeCap = new Float32Array(0);
    this.edgeFree = new Float32Array(0);
    this.edgeTime = new Float32Array(0);
    this.flow = new Float32Array(0);
    this.flowPrev = new Float32Array(0);
    this.allocRoutes();

    this.singlesM = new Array(AGE_MAX);
    this.singlesF = new Array(AGE_MAX);
    for (let a = 0; a < AGE_MAX; a++) {
      this.singlesM[a] = [];
      this.singlesF[a] = [];
    }
    this.singlePos = new Int32Array(C);
    this.singleBucket = new Int8Array(C);
    this.singleAge = new Int32Array(C);

    this.vacancyList = new Int32Array(cfg.firmCapacity);

    this.aliveFirms = new Int32Array(cfg.firmCapacity);
    this.aliveHouseholds = new Int32Array(cfg.householdCapacity);
    this.aliveHomes = new Int32Array(cfg.homeCapacity);
    this.aliveSims = new Int32Array(cfg.simCapacity);

    initRoads(this);
    genesis(this);
    // Entity traffic needs the final road graph, so it is created after genesis.
    if (cfg.physicalTraffic) this.traffic = new EntityTraffic(this);
    // Population tracking starts after genesis: the requirement is about the
    // simulated city, not the temporary state while the initial stock is built.
    this.minPopulationSeen = this.population;
    this.maxPopulationSeen = this.population;
  }

  now(): number {
    return this.day * MIN_PER_DAY;
  }

  /** Sets sex in both the slot and the stable-id registry. */
  setSex(i: number, sex: number): void {
    this.sSex[i] = sex;
    const id = this.sId[i];
    if (id >= 0 && id < this.sexById.length) this.sexById[id] = sex;
  }

  sexOfId(id: number): number {
    return id >= 0 && id < this.sexById.length ? this.sexById[id] : 0;
  }

  dayEnd(): number {
    return (this.day + 1) * MIN_PER_DAY;
  }

  // ------------------------------------------------------------- allocation

  allocSim(): number {
    let i: number;
    if (this.freeSimHead >= 0) {
      i = this.freeSimHead;
      this.freeSimHead = this.sFreeNext[i];
    } else {
      i = this.simHigh++;
      if (i >= this.cfg.simCapacity) {
        throw new Error(
          `Sim capacity exhausted (${this.cfg.simCapacity}). Increase cfg.simCapacity.`,
        );
      }
    }
    const w = this;
    w.alive[i] = 1;
    w.sId[i] = w.nextSimId++;
    w.sSex[i] = 0;
    w.sBirth[i] = w.now();
    w.sDeath[i] = -1;
    w.sMother[i] = -1;
    w.sFather[i] = -1;
    w.sHousehold[i] = -1;
    w.sPartner[i] = -1;
    w.sHome[i] = -1;
    w.sJob[i] = -1;
    w.sJobSince[i] = w.now();
    w.sSalary[i] = 0;
    w.sPension[i] = 0;
    w.sEducation[i] = 0;
    w.sSkill[i] = 0;
    w.sTalent[i] = 0.5;
    w.sAmbition[i] = 0.5;
    w.sSociability[i] = 0.5;
    w.sVitality[i] = 0.5;
    w.sPrudence[i] = 0.5;
    w.sHealth[i] = 100;
    w.sHappiness[i] = 60;
    w.sCash[i] = 0;
    w.sFood[i] = 75;
    w.sEnergy[i] = 80;
    w.sHygiene[i] = 80;
    w.sSocial[i] = 70;
    w.sFun[i] = 70;
    w.sNeedUpd[i] = w.now();
    w.sMetabolism[i] = 1;
    w.sFertility[i] = 1;
    w.sEvMin[i] = 0;
    w.sEvCode[i] = 0;
    w.sEvVer[i]++;
    w.sMemNext[i] = -1;
    w.sCat[i] = 0;
    w.sStudentUntil[i] = 0;
    w.sJobPrev[i] = -1;
    w.sJobNext[i] = -1;
    w.sLastSalary[i] = 0;
    w.sFreeNext[i] = -1;
    w.sAgeAtDeath[i] = 0;
    w.sChildren[i] = 0;
    w.sCommute[i] = 0;
    w.sDaysUnemployed[i] = 0;
    w.singleBucket[i] = 0;
    w.population++;
    return i;
  }

  freeSim(i: number): void {
    const w = this;
    if (w.alive[i] === 0) return;
    // Pocket money cannot vanish with the slot: unclaimed cash reverts to the
    // treasury as an estate. This also keeps the money audit exact.
    if (w.sCash[i] !== 0) {
      w.treasury += w.sCash[i];
      w.sCash[i] = 0;
    }
    w.alive[i] = 0;
    w.population--;
    w.sEvVer[i]++;
    w.sFreeNext[i] = w.freeSimHead;
    w.freeSimHead = i;
  }

  createHousehold(): number {
    let h: number;
    if (this.hFreeHead >= 0) {
      h = this.hFreeHead;
      this.hFreeHead = this.hFreeNext[h];
    } else {
      h = this.hHigh++;
      if (h >= this.cfg.householdCapacity) throw new Error('Household capacity exhausted');
    }
    const w = this;
    w.hAlive[h] = 1;
    w.hHead[h] = -1;
    w.hMembers[h] = 0;
    w.hHome[h] = -1;
    w.hCash[h] = 0;
    w.hRent[h] = 0;
    w.hFounded[h] = w.now();
    w.hDebtMonths[h] = 0;
    w.hIncome[h] = 0;
    w.hMovedAt[h] = -1;
    w.hOwnedHead[h] = -1;
    w.hPantry[h] = 0;
    w.hEvVer[h]++;
    w.hEvMin[h] = 0;
    w.hEvCode[h] = 0;
    w.householdCount++;
    return h;
  }

  freeHousehold(h: number): void {
    if (this.hAlive[h] === 0) return;
    // Residual household cash is transferred before reuse. Normally the
    // caller has already moved it to a surviving household; whatever remains
    // (last member died, family emigrated) goes to the treasury.
    if (this.hCash[h] !== 0) {
      this.treasury += this.hCash[h];
      this.hCash[h] = 0;
    }
    // Homes owned by this household lose their owner before the slot is
    // reused: otherwise the next household in the same slot inherits them.
    for (let o = this.hOwnedHead[h]; o >= 0; ) {
      const next = this.oOwnerNext[o];
      this.oOwner[o] = -1;
      this.oOwnerNext[o] = -1;
      o = next;
    }
    this.hOwnedHead[h] = -1;
    this.hAlive[h] = 0;
    this.householdCount--;
    this.hEvVer[h]++;
    this.hFreeNext[h] = this.hFreeHead;
    this.hFreeHead = h;
  }

  allocHome(kind: number, cap: number, quality: number, rent: number, district: number, price: number): number {
    let o: number;
    if (this.oFreeHead >= 0) {
      o = this.oFreeHead;
      this.oFreeHead = this.oFreeNext[o];
    } else {
      o = this.oHigh++;
      if (o >= this.cfg.homeCapacity) throw new Error('Home capacity exhausted');
    }
    const w = this;
    w.oAlive[o] = 1;
    w.oKind[o] = kind;
    w.oCap[o] = cap;
    w.oOcc[o] = 0;
    w.oHouseholds[o] = 0;
    w.oQuality[o] = quality;
    w.oRent[o] = rent;
    w.oDistrict[o] = district;
    w.oPrice[o] = price;
    w.oOwner[o] = -1;
    w.oBuilt[o] = w.day;
    w.homeCount++;
    return o;
  }

  allocFirm(sector: number, district: number, positions: number, capital: number, founderId: number): number {
    let f: number;
    if (this.fFreeHead >= 0) {
      f = this.fFreeHead;
      this.fFreeHead = this.fFreeNext[f];
    } else {
      f = this.fHigh++;
      if (f >= this.cfg.firmCapacity) throw new Error('Firm capacity exhausted');
    }
    const w = this;
    w.fAlive[f] = 1;
    w.fSector[f] = sector;
    w.fDistrict[f] = district;
    w.fWorkers[f] = 0;
    w.fPositions[f] = positions;
    w.fWage[f] = 0;
    w.fCash[f] = capital;
    w.fFood[f] = 0;
    w.fSold[f] = 0;
    w.fIncoming[f] = 0;
    w.fPrice[f] = 6;
    w.fStockValue[f] = 0;
    w.fMealsSold[f] = 0;
    w.fPurchases[f] = 0;
    w.fRevenue[f] = 0;
    w.fCost[f] = 0;
    w.fProfit[f] = 0;
    w.fProductivity[f] = 0.8 + w.rng.float() * 0.5;
    w.fFounded[f] = w.now();
    w.fQuality[f] = 0.5;
    w.fFounder[f] = founderId;
    w.fLossMonths[f] = 0;
    w.fWorkerHead[f] = -1;
    w.firmCount++;
    return f;
  }

  freeFirm(f: number): void {
    if (this.fAlive[f] === 0) return;
    // A bankrupt firm's residual balance is absorbed by the treasury. Without
    // this, freeing a negative balance would silently create money.
    if (this.fCash[f] !== 0) {
      this.treasury += this.fCash[f];
      this.fCash[f] = 0;
    }
    // Goods held by a closed firm leave the shop aggregate on its shelf: they
    // do not teleport to another shop.
    if (this.fSector[f] === SECTOR.RETAIL) this.foodStock -= this.fFood[f];
    this.fFood[f] = 0;
    if (this.shopFirm === f) this.shopFirm = -1;
    this.fAlive[f] = 0;
    this.firmCount--;
    this.fFreeNext[f] = this.fFreeHead;
    this.fFreeHead = f;
  }

  linkMember(i: number, h: number): void {
    const w = this;
    w.sHousehold[i] = h;
    w.sMemNext[i] = w.hHead[h];
    w.hHead[h] = i;
    w.hMembers[h]++;
    const home = w.hHome[h];
    if (home >= 0) {
      w.sHome[i] = home;
      w.oOcc[home]++;
    }
  }

  unlinkMember(i: number): void {
    const w = this;
    const h = w.sHousehold[i];
    if (h < 0) return;
    let cur = w.hHead[h];
    let prev = -1;
    while (cur >= 0) {
      if (cur === i) {
        if (prev < 0) w.hHead[h] = w.sMemNext[cur];
        else w.sMemNext[prev] = w.sMemNext[cur];
        w.sMemNext[cur] = -1;
        w.hMembers[h]--;
        break;
      }
      prev = cur;
      cur = w.sMemNext[cur];
    }
    const home = w.sHome[i];
    if (home >= 0) {
      w.oOcc[home]--;
      w.sHome[i] = -1;
    }
    w.sHousehold[i] = -1;
  }

  scheduleSim(i: number, minute: number, code: number): void {
    const w = this;
    w.sEvMin[i] = minute;
    w.sEvCode[i] = code;
    w.sEvVer[i]++;
    // The heap carries the event code so stepDay can dispatch it: one Sim has
    // one pending event at a time, and the day is a chain of them.
    w.heap.push(minute, i, code, w.sEvVer[i]);
  }

  /** Adds a Sim to a firm's worker list in O(1). */
  attachWorker(i: number, f: number): void {
    const w = this;
    w.sJob[i] = f;
    w.sJobPrev[i] = -1;
    w.sJobNext[i] = w.fWorkerHead[f];
    const head = w.fWorkerHead[f];
    if (head >= 0) w.sJobPrev[head] = i;
    w.fWorkerHead[f] = i;
    w.fWorkers[f]++;
  }

  /** Removes a Sim from its firm in O(1). */
  detachWorker(i: number): number {
    const w = this;
    const f = w.sJob[i];
    if (f < 0) return -1;
    const prev = w.sJobPrev[i];
    const next = w.sJobNext[i];
    if (prev >= 0) w.sJobNext[prev] = next;
    else w.fWorkerHead[f] = next;
    if (next >= 0) w.sJobPrev[next] = prev;
    w.sJobPrev[i] = -1;
    w.sJobNext[i] = -1;
    w.fWorkers[f]--;
    w.sJob[i] = -1;
    return f;
  }

  // --------------------------------------------------------------- buckets

  addSingle(i: number): void {
    if (this.singleBucket[i] !== 0) this.removeSingle(i);
    const age = Math.floor((this.now() - this.sBirth[i]) / MIN_PER_YEAR);
    if (age < 18 || age >= AGE_MAX) return;
    const b = this.sSex[i] === 1 ? 2 : 1;
    this.singleBucket[i] = b as number;
    this.singleAge[i] = age;
    const list = this.sSex[i] === 1 ? this.singlesF[age] : this.singlesM[age];
    this.singlePos[i] = list.length;
    list.push(i);
  }

  removeSingle(i: number): void {
    const b = this.singleBucket[i];
    if (b === 0) return;
    // Use the bucket recorded at insertion: a Sim may have aged since then.
    const age = this.singleAge[i];
    if (age >= 0 && age < AGE_MAX) {
      const list = b === 2 ? this.singlesF[age] : this.singlesM[age];
      const pos = this.singlePos[i];
      if (pos >= 0 && pos < list.length && list[pos] === i) {
        const last = list.pop() as number;
        if (last !== i) {
          list[pos] = last;
          this.singlePos[last] = pos;
        }
      } else {
        const k = list.indexOf(i);
        if (k >= 0) {
          const last = list.pop() as number;
          if (last !== i) {
            list[k] = last;
            this.singlePos[last] = k;
          }
        }
      }
    }
    this.singleBucket[i] = 0;
    this.singleAge[i] = 0;
  }

  /**
   * Rebuilds the singles market from scratch. Called monthly (and after
   * genesis) so that people who came of age, aged into a different bucket or
   * were widowed while the buckets were stale are all correctly listed.
   */
  rebuildSingles(): void {
    const w = this;
    for (let a = 0; a < AGE_MAX; a++) {
      w.singlesM[a].length = 0;
      w.singlesF[a].length = 0;
    }
    w.singleBucket.fill(0);
    w.singlePos.fill(-1);
    const n = w.aliveSimCount;
    const list = w.aliveSims;
    for (let k = 0; k < n; k++) {
      const i = list[k];
      if (w.sPartner[i] >= 0) continue;
      w.addSingle(i);
    }
  }

  // ---------------------------------------------------------------- road time

  /**
   * Where a Sim is at a given **absolute** minute, derived analytically from
   * today's itinerary - no per-second processing. At home, at work/school, or
   * on the road: while travelling, the street node is found by walking the
   * cached route up to the elapsed fraction of the trip.
   */
  positionAt(i: number, minute: number): { status: 'home' | 'work' | 'commuting'; node: number } {
    const w = this;
    const home = w.sHome[i] >= 0 ? w.oDistrict[w.sHome[i]] : -1;
    const dest = w.sTripDest[i];
    if (dest < 0) return { status: 'home', node: home };
    const depart = w.sTripDepart[i];
    const arrive = w.sTripArrive[i];
    const back = w.sTripBack[i];
    const homeTrip = back >= 0 && minute >= back;
    if (minute < depart || (homeTrip && minute >= back + (arrive - depart))) {
      return { status: 'home', node: home };
    }
    if (minute >= arrive && !homeTrip) return { status: 'work', node: dest };
    const origin = homeTrip ? dest : home;
    const target = homeTrip ? home : dest;
    if (origin === target) return { status: 'home', node: origin };
    const legStart = homeTrip ? back : depart;
    const legLength = Math.max(1, arrive - depart);
    const progress = Math.min(0.999, Math.max(0, (minute - legStart) / legLength));
    const idx = origin * w.nodeCount + target;
    const len = w.routeLen[idx];
    const base = idx * w.routeStride;
    let node = origin;
    let travelled = 0;
    let total = 0;
    for (let k = 0; k < len; k++) total += w.edgeFree[w.routeEdges[base + k]];
    const target2 = progress * total;
    for (let k = 0; k < len; k++) {
      const e = w.routeEdges[base + k];
      travelled += w.edgeFree[e];
      node = w.edgeA[e] === node ? w.edgeB[e] : w.edgeA[e];
      if (travelled >= target2) break;
    }
    return { status: 'commuting', node };
  }

  travelMinutes(origin: number, dest: number, departMinute: number): number {
    if (origin === dest) return 0;
    const w = this;
    const D = w.nodeCount;
    const idx = origin * D + dest;
    const peak = departMinute < 720 ? 0 : 1;
    const slot = idx * 2 + peak;
    if (w.odStamp[slot] === w.odEpoch) return w.odTime[slot];
    const len = w.routeLen[idx];
    // No open path: callers must treat this as "cannot get there".
    if (len === 0) return -1;
    const base = idx * w.routeStride;
    let t = 0;
    const re = w.routeEdges;
    const et = w.edgeTime;
    // Walk the route to know the direction of each edge: the two directions of
    // a 1+1 street have separate lanes and separate travel times.
    let node = origin;
    for (let k = 0; k < len; k++) {
      const e = re[base + k];
      const dir = w.edgeA[e] === node ? 0 : 1;
      node = dir === 0 ? w.edgeB[e] : w.edgeA[e];
      t += et[e * 4 + peak * 2 + dir];
    }
    w.odTime[slot] = t;
    w.odStamp[slot] = w.odEpoch;
    return t;
  }

  // ------------------------------------------------------------------- main

  stepDay(): void {
    const w = this;
    const dayStart = w.day * MIN_PER_DAY;
    const dayEnd = dayStart + MIN_PER_DAY;
    const heap = w.heap;
    w.wagesPaidToday = 0;
    w.shiftsWorkedToday = 0;
    w.missedWorkToday = 0;
    w.mealsBoughtToday = 0;
    w.mealsEatenToday = 0;
    w.foodProducedToday = 0;
    w.deliveriesToday = 0;
    w.eventsToday = 0;
    w.evCodeCount.fill(0);

    // Interleave the minute-based events with the 1-second physical traffic.
    // Seconds are only stepped while at least one entity is on the network:
    // empty stretches jump straight to the next event.
    // stepClockAbs is the last second the base loop would have processed. In
    // sleep mode the loop jumps, so on every jump with pedestrians present it
    // is set to (target second - 1), exactly what the per-second loop saw.
    w.stepClockAbs = dayStart * 60 - 1;
    if (w.traffic) w.traffic.beginDay(dayStart);
    let sec = 0;
    for (;;) {
      w.loopSecAbs = dayStart * 60 + sec;
      const hasEvent = heap.peekTime() < dayEnd;
      const traffic = w.traffic;
      const cars = traffic !== null && traffic.carListCount > 0;
      const pedsEverySecond = traffic !== null && !traffic.sleepPeds && traffic.pedListCount > 0;
      const wake = traffic !== null && traffic.sleepPeds ? traffic.nextWakeOffset() : 86400;
      const activity = sec >= MIN_PER_DAY * 60 ? Infinity : cars || pedsEverySecond ? sec : wake < 86400 ? wake : Infinity;
      if (!hasEvent && activity === Infinity) break;
      const nextEventSec = hasEvent ? Math.max(0, (heap.peekTime() - dayStart) * 60) : MIN_PER_DAY * 60;
      // Events of this second run before its traffic step (spawn rule a).
      if (hasEvent && nextEventSec <= sec) {
        heap.pop();
        const t = heap.outT;
        const ent = heap.outEnt;
        const code = heap.outCode;
        const ver = heap.outVer;
        w.eventsToday++;
        if (w.traffic && w.traffic.pedOracle) {
          w.traffic.evTrail.push(
            `${ent} ${code} ${t} ${ver} ${sec} ${w.stepClockAbs} ${w.traffic.carListCount} ${w.traffic.pedListCount}`,
          );
        }
        if (w.eventGuard > 0) {
          w.evCodeCount[code]++;
          w.evRingEnt[w.evRingPos] = ent;
          w.evRingCode[w.evRingPos] = code;
          w.evRingMinute[w.evRingPos] = t;
          w.evRingPos = (w.evRingPos + 1) % 64;
          if (w.eventsToday > w.eventGuard) {
            console.error(`GUARDA: dia ${w.day} passou de ${w.eventGuard} eventos`);
            for (let c2 = 0; c2 < 32; c2++) {
              if (w.evCodeCount[c2] > 0) console.error(`  codigo ${c2}: ${w.evCodeCount[c2]}`);
            }
            for (let r = 0; r < 20; r++) {
              const q = (w.evRingPos + r) % 64;
              console.error(`  Sim ${w.evRingEnt[q]} codigo ${w.evRingCode[q]} minuto ${w.evRingMinute[q]}`);
            }
            throw new Error('guarda de eventos');
          }
        }
        if (w.sEvVer[ent] !== ver) continue;
        if (w.alive[ent] === 0) continue;
        if (code === SEV.DAY) planDay(w, ent, t);
        else routineEvent(w, ent, t, code);
        continue;
      }
      if (activity !== Infinity) {
        if (sec < activity) {
          // Never jump past the next event: it must run in its exact second,
          // before that second's traffic step.
          sec = Math.min(activity, nextEventSec);
          w.stepClockAbs = dayStart * 60 + sec - 1;
          if (sec === nextEventSec) continue;
        }
        w.stepClockAbs = dayStart * 60 + sec;
        traffic!.stepSecond(dayStart, sec);
        sec++;
        if (w.hourHook !== null) w.hourHook();
        continue;
      }
      sec = nextEventSec;
      // No traffic step ran up to this second: keep the clock honest so the
      // next event sees the same "last processed second" as the base loop.
      w.stepClockAbs = dayStart * 60 + sec - 1;
    }

    finishDay(w, dayStart);
    w.day++;
    if (w.population < w.minPopulationSeen) w.minPopulationSeen = w.population;
    if (w.population > w.maxPopulationSeen) w.maxPopulationSeen = w.population;
  }

  /** Sum of every unit of money in the simulation, including the Global
   * Reserve: the SPEC's money supply is fixed, so this total must not change. */
  totalMoney(): number {
    let t = this.treasury + this.globalReserve;
    for (let h = 0; h < this.hHigh; h++) if (this.hAlive[h] === 1) t += this.hCash[h];
    for (let i = 0; i < this.simHigh; i++) if (this.alive[i] === 1) t += this.sCash[i];
    for (let f = 0; f < this.fHigh; f++) if (this.fAlive[f] === 1) t += this.fCash[f];
    return t;
  }

  /** Money paid to an unmodelled external counterparty: it moves to the
   * Global Reserve, it is not destroyed (SPEC economia: oferta fixa). */
  payExternal(amount: number, kind: 'import' | 'capital'): void {
    if (!(amount > 0)) return;
    this.globalReserve += amount;
    if (kind === 'import') this.importsTotal += amount;
    else this.capitalImportsTotal += amount;
  }

  /** Money received from outside: it comes out of the Global Reserve. */
  receiveExternal(amount: number, kind: 'export' | 'migration'): void {
    if (!(amount > 0)) return;
    // The Reserve is the outside balance: it can never go below zero.
    // Callers cap their flow by the reserve; this is a defensive clamp that
    // also keeps the total money supply honest.
    const paid = Math.min(amount, Math.max(0, this.globalReserve));
    if (paid <= 0) return;
    this.globalReserve -= paid;
    if (kind === 'export') this.exportsTotal += paid;
    else this.migrationCapital += paid;
  }

  /**
   * The city never holds a fictitious negative balance (SPEC): a treasury
   * shortfall is a registered loan from the Global Reserve, repaid with a
   * simple amortisation when the treasury runs a surplus.
   */
  settleTreasury(): void {
    if (this.treasury < 0) {
      const loan = -this.treasury;
      this.treasury += loan;
      this.municipalDebt += loan;
      this.globalReserve -= loan;
    } else if (this.municipalDebt > 0 && this.treasury > 5_000_000) {
      const pay = Math.min(this.municipalDebt, (this.treasury - 5_000_000) * 0.5);
      this.treasury -= pay;
      this.municipalDebt -= pay;
      this.globalReserve += pay;
    }
  }

  /**
   * (Re)allocates the origin-destination route cache for the current grid.
   * Called at construction and when the road network grows: the matrices are
   * indexed by nodeCount, so they must match it exactly.
   */
  allocRoutes(): void {
    const pairs = this.nodeCount * this.nodeCount;
    const stride = Math.max(4, this.cfg.grid * 4);
    this.routeStride = stride;
    this.routeEdges = new Int32Array(pairs * stride);
    this.routeLen = new Uint8Array(pairs);
    this.odTime = new Float32Array(pairs * 2);
    this.odStamp = new Int32Array(pairs * 2);
  }

  /**
   * Rebuilds the street network on a larger grid when the city outgrows it.
   *
   * The grid was sized once at construction from the initial population, so an
   * 80-year city that grows from 10k to 15k kept the 10x10 network and its
   * commutes suffered. Growing is expensive but rare (at most a few times per
   * run): every route is recomputed, which is exactly what a new road network
   * means. Old districts stay valid because the node count only grows.
   */
  growRoads(): boolean {
    const g = gridForPopulation(this.population);
    if (g <= this.cfg.grid) return false;
    this.cfg.grid = g;
    this.nodeCount = g * g;
    // The route cache is indexed by nodeCount: reallocate it before rebuilding.
    this.allocRoutes();
    initRoads(this);
    this.roadsGrown++;
    return true;
  }

  /**
   * Applies one player intervention and records it in the replay log.
   *
   * Interventions are applied at the start of a day, before that day runs, so
   * the same log on the same seed reproduces the same session bit for bit.
   * Returns false when the intervention is invalid (the city is unchanged).
   */
  applyIntervention(kind: string, a: number, b = 0): boolean {
    const w = this;
    switch (kind) {
      case 'closeStreet':
        if (a < 0 || a >= w.edgeCount || w.edgeClosed[a] === 1) return false;
        w.edgeClosed[a] = 1;
        rebuildRoutes(w);
        break;
      case 'openStreet':
        if (a < 0 || a >= w.edgeCount || w.edgeClosed[a] === 0) return false;
        w.edgeClosed[a] = 0;
        rebuildRoutes(w);
        break;
      case 'taxResLow':
        w.cfg.taxResLow = a / 10_000;
        break;
      case 'taxResHigh':
        w.cfg.taxResHigh = a / 10_000;
        break;
      case 'taxComLow':
        w.cfg.taxComLow = a / 10_000;
        break;
      case 'taxIndLow':
        w.cfg.taxIndLow = a / 10_000;
        break;
      default:
        return false;
    }
    w.interventions.push({ day: w.day, kind, a, b });
    return true;
  }

  /**
   * Fingerprint of the world state, used to prove that a replay is exact.
   * Deterministic order, no allocation per agent.
   */
  stateHash(): number {
    const w = this;
    let hash = 2166136261;
    const mix = (v: number): void => {
      hash ^= v | 0;
      hash = Math.imul(hash, 16777619);
    };
    mix(w.day);
    mix(w.population);
    mix(w.householdCount);
    mix(w.firmCount);
    mix(w.homeCount);
    mix(w.hist.n);
    mix(Math.round(w.treasury));
    mix(Math.round(w.globalReserve));
    mix(w.nextSimId);
    let sums = [0, 0, 0, 0];
    for (let h = 0; h < w.hHigh; h++) if (w.hAlive[h] === 1) sums[0] += Math.round(w.hCash[h]);
    for (let f = 0; f < w.fHigh; f++) if (w.fAlive[f] === 1) sums[1] += Math.round(w.fCash[f]);
    for (let i = 0; i < w.simHigh; i++) if (w.alive[i] === 1) sums[2] += Math.round(w.sCash[i]);
    for (let o = 0; o < w.oHigh; o++) if (w.oAlive[o] === 1) sums[3] += w.oOcc[o];
    for (const s of sums) mix(s);
    return hash >>> 0;
  }

  runYears(years: number, onYear?: (w: World) => void): void {
    const end = Math.min(this.day + years * DAYS_PER_YEAR, 400 * 365);
    let nextYear = (Math.floor(this.day / DAYS_PER_YEAR) + 1) * DAYS_PER_YEAR;
    while (this.day < end) {
      this.stepDay();
      if (this.day >= nextYear) {
        this.closeYear();
        // In-run road growth was tried and discarded: growing the lattice
        // renumbers every district (node id = y*G+x) and rebuilds the edges,
        // losing closed streets and spatial continuity, while the measured
        // commute gain was negligible. The grid is sized once at construction.
        if (onYear) onYear(this);
        nextYear += DAYS_PER_YEAR;
      }
    }
  }

  closeYear(): void {
    const y = Math.floor(this.day / DAYS_PER_YEAR);
    let sumHappy = 0;
    let sumHealth = 0;
    let sumRent = 0;
    let sumHouseholdCash = 0;
    let rented = 0;
    let n = 0;
    const C = this.simHigh;
    for (let i = 0; i < C; i++) {
      if (this.alive[i] === 0) continue;
      sumHappy += this.sHappiness[i];
      sumHealth += this.sHealth[i];
      n++;
    }
    const hn = this.aliveHouseholdCount;
    const hlist = this.aliveHouseholds;
    for (let k = 0; k < hn; k++) {
      const h = hlist[k];
      sumHouseholdCash += this.hCash[h];
      if (this.hHome[h] < 0) continue;
      sumRent += this.hRent[h];
      rented++;
    }
    const row: YearStats = {
      year: this.cfg.startYear + y,
      day: this.day,
      population: this.population,
      births: this.yearBirths,
      deaths: this.yearDeaths,
      marriages: this.yearMarriages,
      divorces: this.yearDivorces,
      hires: this.yearHires,
      fires: this.yearFires,
      moves: this.yearMoves,
      bankruptcies: this.yearBankrupt,
      firmsFounded: this.yearFounded,
      migrations: this.yearMigrations,
      graduates: this.yearGrad,
      employed: this.employed,
      unemployment: this.population > 0 ? this.unemployedAdults / Math.max(1, this.employed + this.unemployedAdults) : 0,
      avgHappiness: n ? sumHappy / n : 0,
      avgHealth: n ? sumHealth / n : 0,
      avgCash: hn ? sumHouseholdCash / hn : 0,
      avgRent: rented ? sumRent / rented : 0,
      gdp: this.gdpYear,
      firms: this.firmCount,
      homes: this.homeCount,
      homeless: this.countHomeless(),
      avgCommute: this.commuteSamples ? this.totalCommuteMin / this.commuteSamples : 0,
      congestion: this.yearCongestionDays ? this.yearCongestionSum / this.yearCongestionDays : 1,
      treasury: this.treasury,
      priceLevel: this.priceLevel,
      simHigh: this.simHigh,
      households: this.householdCount,
    };
    this.yearly.push(row);
    this.yearBirths = 0;
    this.yearDeaths = 0;
    this.yearMarriages = 0;
    this.yearDivorces = 0;
    this.yearHires = 0;
    this.yearFires = 0;
    this.yearMoves = 0;
    this.yearBankrupt = 0;
    this.yearFounded = 0;
    this.yearMigrations = 0;
    this.yearGrad = 0;
    this.gdpYear = 0;
    this.totalCommuteMin = 0;
    this.commuteSamples = 0;
    this.yearCongestionSum = 0;
    this.yearCongestionDays = 0;
  }

  countHomeless(): number {
    let n = 0;
    const list = this.aliveHouseholds;
    const count = this.aliveHouseholdCount;
    for (let k = 0; k < count; k++) {
      const h = list[k];
      if (this.hHome[h] < 0) n += this.hMembers[h];
    }
    return n;
  }

  /** Rebuilds the compact live-entity lists. Called once a month. */
  rebuildLists(): void {
    const w = this;
    let n = 0;
    const af = w.aliveFirms;
    for (let f = 0; f < w.fHigh; f++) if (w.fAlive[f] === 1) af[n++] = f;
    w.aliveFirmCount = n;

    n = 0;
    const ah = w.aliveHouseholds;
    for (let h = 0; h < w.hHigh; h++) if (w.hAlive[h] === 1) ah[n++] = h;
    w.aliveHouseholdCount = n;

    n = 0;
    const ao = w.aliveHomes;
    for (let o = 0; o < w.oHigh; o++) if (w.oAlive[o] === 1) ao[n++] = o;
    w.aliveHomeCount = n;

    n = 0;
    const as = w.aliveSims;
    for (let i = 0; i < w.simHigh; i++) if (w.alive[i] === 1) as[n++] = i;
    w.aliveSimCount = n;

    w.rebuildSingles();
  }

  avgNeed(i: number): number {
    return (
      (this.sFood[i] + this.sEnergy[i] + this.sHygiene[i] + this.sSocial[i] + this.sFun[i]) / 5
    );
  }

  /** Mutable aggregate helper used by systems. */
  addIncome(h: number, amount: number): void {
    this.hCash[h] += amount;
  }

  clampMoney(x: number): number {
    return clamp(x, -1e9, 1e9);
  }
}

export interface YearStats {
  year: number;
  day: number;
  population: number;
  births: number;
  deaths: number;
  marriages: number;
  divorces: number;
  hires: number;
  fires: number;
  moves: number;
  bankruptcies: number;
  firmsFounded: number;
  migrations: number;
  graduates: number;
  employed: number;
  unemployment: number;
  avgHappiness: number;
  avgHealth: number;
  avgCash: number;
  avgRent: number;
  gdp: number;
  firms: number;
  homes: number;
  homeless: number;
  avgCommute: number;
  congestion: number;
  treasury: number;
  priceLevel: number;
  simHigh: number;
  households: number;
}

export { SEV, AGE_MAX };
