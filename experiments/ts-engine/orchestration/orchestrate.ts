/**
 * Minimal deterministic orchestration for the experiment's cycles.
 *
 * Two roles run with independent contexts: the developer writes, the auditor
 * only reads and contests. This script keeps the shared state on disk so a
 * new session can resume without any previous conversation:
 *
 *   orchestration/state.json   current cycle, phase, evidence, next action
 *   orchestration/lock         the single writer (phase owner + heartbeat)
 *
 * Commands (run with `node orchestration/orchestrate.ts <cmd>`):
 *   init                 create the state
 *   status               print the state and whether the lock is stale
 *   begin <phase>        take the lock (refuses if another phase is active)
 *   heartbeat            refresh the lock timestamp
 *   finish <phase> --note <text> [--evidence <path>]
 *   recover              mark a stale lock as interrupted and release it
 *
 * A lock is stale when its heartbeat is older than STALE_MINUTES: that is how
 * an interrupted cycle is detected instead of being trusted as progress.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';

const DIR = 'orchestration';
const STATE = `${DIR}/state.json`;
const LOCK = `${DIR}/lock`;
const STALE_MINUTES = 30;

interface State {
  cycle: number;
  phase: string;
  lastValidatedCommit: string;
  evidence: string[];
  discarded: string[];
  blocker: string;
  nextAction: string;
  interruptions: number;
}

interface Lock {
  phase: string;
  owner: string;
  startedAt: number;
  heartbeat: number;
}

function now(): number {
  return Date.now();
}

function loadState(): State {
  if (!existsSync(STATE)) {
    return {
      cycle: 0,
      phase: 'idle',
      lastValidatedCommit: '',
      evidence: [],
      discarded: [],
      blocker: 'none',
      nextAction: 'init',
      interruptions: 0,
    };
  }
  return JSON.parse(readFileSync(STATE, 'utf8')) as State;
}

function saveState(s: State): void {
  // Atomic replace: a crash never leaves a half-written state file.
  const tmp = `${STATE}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, STATE);
}

function loadLock(): Lock | null {
  if (!existsSync(LOCK)) return null;
  return JSON.parse(readFileSync(LOCK, 'utf8')) as Lock;
}

function lockIsStale(l: Lock): boolean {
  return now() - l.heartbeat > STALE_MINUTES * 60_000;
}

function requireDir(): void {
  if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
}

function main(): void {
  const [cmd, phase] = process.argv.slice(2);
  requireDir();
  const state = loadState();
  const lock = loadLock();

  switch (cmd) {
    case 'init': {
      saveState(state);
      console.log('state initialised');
      break;
    }
    case 'status': {
      console.log(JSON.stringify(state, null, 2));
      if (lock) console.log(`lock: ${lock.phase} by ${lock.owner}, stale=${lockIsStale(lock)}`);
      break;
    }
    case 'begin': {
      if (!phase) throw new Error('begin needs a phase');
      if (lock && !lockIsStale(lock)) {
        throw new Error(`phase ${lock.phase} is active; one writer at a time`);
      }
      if (lock && lockIsStale(lock)) {
        // Never overwrite an interrupted phase: the state must record the
        // interruption before a new cycle starts, or the evidence is lost.
        state.interruptions++;
        state.phase = 'interrupted';
        saveState(state);
        throw new Error(`previous phase ${lock.phase} was interrupted; run recover first`);
      }
      const l: Lock = { phase, owner: process.env.ORCH_OWNER ?? 'developer', startedAt: now(), heartbeat: now() };
      writeFileSync(LOCK, JSON.stringify(l));
      state.phase = phase;
      saveState(state);
      console.log(`began ${phase} in cycle ${state.cycle}`);
      break;
    }
    case 'heartbeat': {
      if (!lock) throw new Error('no lock');
      lock.heartbeat = now();
      writeFileSync(LOCK, JSON.stringify(lock));
      console.log('heartbeat');
      break;
    }
    case 'finish': {
      if (!lock) throw new Error('no lock');
      if (lock.phase !== phase) throw new Error(`lock is ${lock.phase}, not ${phase}`);
      const noteIdx = process.argv.indexOf('--note');
      const note = noteIdx >= 0 ? process.argv[noteIdx + 1] : '';
      const evIdx = process.argv.indexOf('--evidence');
      const evidence = evIdx >= 0 ? process.argv[evIdx + 1] : '';
      if (evidence) state.evidence.push(evidence);
      if (phase === 'developing') state.cycle++;
      state.phase = 'idle';
      if (note) state.nextAction = note;
      rmSync(LOCK);
      saveState(state);
      console.log(`finished ${phase}; cycle ${state.cycle}`);
      break;
    }
    case 'recover': {
      if (!lock) {
        console.log('nothing to recover');
        break;
      }
      if (!lockIsStale(lock)) {
        throw new Error(`phase ${lock.phase} is still alive`);
      }
      state.interruptions++;
      state.phase = 'interrupted';
      rmSync(LOCK);
      saveState(state);
      console.log(`recovered from interrupted ${lock.phase}; state preserved`);
      break;
    }
    default:
      console.log('commands: init status begin heartbeat finish recover');
  }
}

main();
