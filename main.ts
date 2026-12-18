// Tidebound Ledger — entrypoint for make.fun's "Make the best card game" bounty.
//
// The game itself is game/index.html: a self-contained browser card duel against the
// Harbor Warden (no network, no build step, keyboard + mouse). This program hands the
// entry in: it copies game/ and screenshots/ beside this file to /output and writes
// /output/dossier.json with buildDossier from the vendored make.fun library, exactly as
// the kit's starter does. Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// It also carries a headless mirror of the game's rules (deck, resonance, the Warden's
// heuristics) so the balance can be simulated without a browser:
//
//   node main.ts --selftest        # 400 seeded duels, prints win rate and chain stats

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';
import { DOSSIER_MAX_BYTES, DOSSIER_MAX_IMAGES, DossierError, GAME_PATH_MAX_BYTES, INDEX_HTML_MAX_BYTES, type DossierCaps } from './vendor/makefun-game.ts';

// ---------------------------------------------------------------------------
// Rules mirror (kept in step with game/index.html)
// ---------------------------------------------------------------------------

type Suit = 'tide' | 'ember' | 'stone' | 'gale';
type Kind = 'strike' | 'guard' | 'mend' | 'surge';
interface Card { name: string; suit: Suit; kind: Kind; cost: number; power: number }

// Balance (selftest-driven): 24 hull made mirror duels a 4.8-turn damage race the first
// player won 87% of the time. 32 hull plus the Warden's opening harbor shield (it defends
// its own harbor, so it starts braced) brings the first-player edge into a fair band and
// stretches duels to a length where resonance sequencing actually decides them.
const START_HULL = 32;
const WARDEN_OPENING_SHIELD = 6;
const RESONANCE_BONUS = 2;
const POOL: Array<[string, Suit, Kind, number, number, number]> = [
  ['Harpoon Psalm', 'tide', 'strike', 2, 5, 3],
  ['Undertow', 'tide', 'strike', 1, 3, 3],
  ['Salt Aegis', 'tide', 'guard', 1, 4, 2],
  ['Second Wind', 'tide', 'surge', 1, 1, 2],
  ['Cinder Broadside', 'ember', 'strike', 3, 7, 2],
  ['Lantern Flare', 'ember', 'strike', 2, 4, 3],
  ['Ember Salve', 'ember', 'mend', 2, 5, 2],
  ['Spark Ledger', 'ember', 'surge', 0, 1, 2],
  ['Breakwater', 'stone', 'guard', 2, 7, 2],
  ['Ballast Stone', 'stone', 'strike', 2, 4, 3],
  ['Harbor Chain', 'stone', 'guard', 1, 3, 2],
  ['Keelwright', 'stone', 'mend', 3, 7, 2],
  ['Gullwind Cut', 'gale', 'strike', 1, 3, 3],
  ['Storm Dividend', 'gale', 'strike', 4, 9, 1],
  ['Fair-Weather Oath', 'gale', 'mend', 1, 3, 2],
  ['Tailwind', 'gale', 'surge', 1, 2, 2],
];

function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Duelist { hull: number; shield: number; tide: number; deck: Card[]; hand: Card[]; fatigue: number }

function buildDeck(rand: () => number): Card[] {
  const deck: Card[] = [];
  for (const [name, suit, kind, cost, power, copies] of POOL)
    for (let i = 0; i < copies; i++) deck.push({ name, suit, kind, cost, power });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

const tideFor = (turn: number): number => Math.min(2 + turn, 6);

function draw(p: Duelist, n: number): void {
  for (let i = 0; i < n && p.deck.length; i++) p.hand.push(p.deck.pop()!);
}

function hurt(p: Duelist, amount: number): void {
  const soaked = Math.min(p.shield, amount);
  p.shield -= soaked;
  p.hull -= amount - soaked;
}

/** One full duel, both sides driven by the Warden heuristic. Returns winner + stats. */
function simulateDuel(seed: number): { winner: 'you' | 'warden'; turns: number; bestChain: number } {
  const rand = mulberry32(seed);
  const mk = (): Duelist => ({ hull: START_HULL, shield: 0, tide: 0, deck: buildDeck(rand), hand: [], fatigue: 0 });
  const you = mk(), warden = mk();
  warden.shield = WARDEN_OPENING_SHIELD;
  draw(you, 5); draw(warden, 5);
  let bestChain = 0;

  for (let turn = 1; turn <= 60; turn++) {
    for (const [me, foe] of [[you, warden], [warden, you]] as const) {
      me.tide = tideFor(turn);
      // Shield is a held breath, not a wall: half of it slips away as your turn begins,
      // so guard-stacking cannot stall a duel forever. Fatigue escalates the same way:
      // the deep collects 2, then 3, then 4... once a deck runs dry.
      me.shield = Math.floor(me.shield / 2);
      if (me.deck.length === 0) hurt(me, 2 + me.fatigue++);
      else draw(me, Math.max(0, 5 - me.hand.length) + (turn > 1 ? 1 : 0));
      if (me.hand.length > 7) me.hand.length = 7;
      let lastSuit: Suit | null = null, chain = 0;
      for (;;) {
        const playable = me.hand.filter((c) => c.cost <= me.tide);
        if (!playable.length || me.hull <= 0 || foe.hull <= 0) break;
        const score = (c: Card): number => {
          const p = c.power + (lastSuit === c.suit ? RESONANCE_BONUS : 0);
          if (c.kind === 'strike') {
            if (p >= foe.hull + foe.shield) return 100 + p; // lethal: always take it
            // otherwise prefer tide-efficient damage, but keep a resonance chain alive
            return p * 2 - c.cost * 0.4 + (lastSuit === c.suit ? 1.5 : 0);
          }
          if (c.kind === 'guard') {
            if (me.shield >= 10) return 0.5; // already braced: don't waste the card
            return me.hull <= 12 ? p * 1.6 : p * 0.7;
          }
          if (c.kind === 'mend') {
            if (me.hull >= START_HULL - 3) return 0.2; // near-full: hold the salve
            return me.hull <= 14 ? p * 1.5 : p * 0.5;
          }
          // surge: fish first when a same-suit follow-up is waiting to resonate
          const followUp = me.hand.some((h) => h !== c && h.suit === c.suit && h.kind === 'strike');
          return 4 + (lastSuit === c.suit ? RESONANCE_BONUS : 0) + (followUp ? 2 : 0);
        };
        playable.sort((a, b) => score(b) - score(a));
        const card = playable[0]!;
        me.hand.splice(me.hand.indexOf(card), 1);
        me.tide -= card.cost;
        const resonant = lastSuit === card.suit;
        chain = resonant ? chain + 1 : 1;
        bestChain = Math.max(bestChain, chain);
        lastSuit = card.suit;
        const power = card.power + (resonant ? RESONANCE_BONUS : 0);
        if (card.kind === 'strike') hurt(foe, power);
        else if (card.kind === 'guard') me.shield += power;
        else if (card.kind === 'mend') me.hull = Math.min(START_HULL, me.hull + power);
        else { draw(me, card.power + (resonant ? 1 : 0)); me.tide += 1; }
      }
      if (foe.hull <= 0) return { winner: me === you ? 'you' : 'warden', turns: turn, bestChain };
      if (me.hull <= 0) return { winner: me === you ? 'warden' : 'you', turns: turn, bestChain };
    }
  }
  return { winner: you.hull >= warden.hull ? 'you' : 'warden', turns: 60, bestChain };
}

function selftest(): void {
  const N = 400;
  let wins = 0, turns = 0, chains = 0, longest = 0;
  for (let i = 0; i < N; i++) {
    const r = simulateDuel(1000 + i);
    if (r.winner === 'you') wins++;
    turns += r.turns; chains += r.bestChain; longest = Math.max(longest, r.bestChain);
  }
  console.log(`Tidebound Ledger selftest: ${N} mirror duels`);
  console.log(`  first-player win rate ${(wins / N * 100).toFixed(1)}% (target 45-58%)`);
  console.log(`  average length ${(turns / N).toFixed(1)} turns`);
  console.log(`  average best resonance chain ${(chains / N).toFixed(2)}, longest ${longest}`);
  if (wins / N < 0.35 || wins / N > 0.65) { console.error('  balance out of band'); process.exitCode = 1; }
}

// ---------------------------------------------------------------------------
// Hand the entry in (the kit starter's dossier flow)
// ---------------------------------------------------------------------------

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

if (process.argv.includes('--selftest')) {
  selftest();
} else {
  mkdirSync(out, { recursive: true });
  cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
  mkdirSync(join(out, 'screenshots'), { recursive: true });
  if (existsSync(join(here, 'screenshots'))) cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });

  const caps: DossierCaps = {
    text_max_bytes: 163840,
    screenshots: { max: 4, max_bytes: 262144 },
    game_max_files: 993,
    game_max_bytes: 50331648,
    game_path_max_bytes: 1000,
  };
  try {
    writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
    console.log('dossier.json written to', out);
  } catch (err) {
    if (!(err instanceof DossierError)) throw err;
    console.error(refusalReport(out, 'game', caps, err));
    process.exitCode = 1;
  }
}

// ---- dossier refusals: this block is the same in every make.fun game and app kit's main.ts ----

/**
 * Every refusal buildDossier would make of `dir` under `caps`, one line each, where buildDossier itself stops at the
 * first: a cap (`dossier cap:`) with the path over it and what was measured, a count or bytes, or another rule a file
 * breaks (`dossier:`). `root` is the directory the kit hands in, game or app. It reads only directory listings and
 * each screenshot's first 8 bytes.
 */
function dossierRefusals(dir: string, root: 'game' | 'app', caps: DossierCaps): string[] {
  const found: string[] = [];
  const n = (v: number): string => v.toLocaleString('en-US');
  const cap = (k: 'max_files' | 'max_bytes' | 'path_max_bytes'): number | undefined => (caps as unknown as Record<string, number | undefined>)[`${root}_${k}`];
  const isDirectory = (path: string): boolean => {
    try {
      return lstatSync(path).isDirectory();
    } catch {
      return false;
    }
  };
  const listing = (path: string, shown: string) => {
    try {
      return readdirSync(path, { withFileTypes: true });
    } catch {
      found.push(`dossier: ${shown} cannot be read`);
      return [];
    }
  };

  const treeDir = join(dir, root);
  const maxEntries = cap('max_files') ?? Infinity;
  const maxTreeBytes = cap('max_bytes') ?? Infinity;
  const maxPathBytes = cap('path_max_bytes') ?? GAME_PATH_MAX_BYTES;
  if (!isDirectory(treeDir)) found.push(`dossier: ${root}/ is missing or not a directory (it is a directory of static files, its index.html at its root)`);
  else {
    const files: { path: string; bytes: number }[] = [];
    const directories: string[] = [];
    const longPaths: string[] = [];
    const under = new Map<string, number>();
    let entries = 0;
    const stack = [''];
    while (stack.length > 0) {
      const rel = stack.pop()!;
      for (const e of listing(rel === '' ? treeDir : join(treeDir, rel), rel === '' ? `${root}/` : `${root}/${rel}/`)) {
        const path = rel === '' ? e.name : `${rel}/${e.name}`;
        const pathBytes = Buffer.byteLength(path);
        if (pathBytes > maxPathBytes) longPaths.push(`dossier cap: ${root}/${path} is a path of ${n(pathBytes)} bytes (max ${n(maxPathBytes)})`);
        entries++;
        const top = path.split('/')[0]!;
        const st = lstatSync(join(treeDir, path));
        if (st.isDirectory()) {
          directories.push(path);
          stack.push(path);
        } else if (st.isFile()) files.push({ path, bytes: st.size });
        else found.push(`dossier: ${root}/${path} is a symbolic link or special file (${root}/ holds plain files and directories only)`);
        if (rel !== '') under.set(top, (under.get(top) ?? 0) + 1);
      }
    }
    found.push(...longPaths.slice(0, 5));
    if (longPaths.length > 5) found.push(`dossier cap: ... and ${n(longPaths.length - 5)} more paths under ${root}/ over ${n(maxPathBytes)} bytes`);
    if (entries > maxEntries) {
      const most = [...under].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([top, count]) => `${root}/${top}/ (${n(count)})`);
      found.push(`dossier cap: ${root}/ has ${n(entries)} files and directories (max ${n(maxEntries)})${most.length > 0 ? `; the most in ${most.join(', ')}` : ''}`);
    }
    const total = files.reduce((sum, f) => sum + f.bytes, 0);
    if (total > maxTreeBytes) {
      const largest = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 3).map((f) => `${root}/${f.path} (${n(f.bytes)} bytes)`);
      found.push(`dossier cap: ${root}/'s files come to ${n(total)} bytes (max ${n(maxTreeBytes)}); the largest: ${largest.join(', ')}`);
    }
    const index = files.find((f) => f.path === 'index.html');
    if (directories.includes('index.html')) found.push(`dossier: ${root}/index.html is a directory, not the page`);
    else if (index === undefined) found.push(`dossier: ${root}/index.html is missing (the page a browser opens, at ${root}/'s root)`);
    else if (index.bytes > INDEX_HTML_MAX_BYTES) found.push(`dossier cap: ${root}/index.html is ${n(index.bytes)} bytes (max ${n(INDEX_HTML_MAX_BYTES)})`);
  }

  const shotsDir = join(dir, 'screenshots');
  const maxShots = Math.min(caps.screenshots?.max ?? DOSSIER_MAX_IMAGES, DOSSIER_MAX_IMAGES);
  const maxShotBytes = Math.min(caps.screenshots?.max_bytes ?? DOSSIER_MAX_BYTES, DOSSIER_MAX_BYTES);
  if (!isDirectory(shotsDir)) found.push('dossier: screenshots/ is missing or not a directory (it holds your PNG or JPEG screenshots, the first by name the cover)');
  else {
    const shots = listing(shotsDir, 'screenshots/')
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
    if (shots.length === 0) found.push('dossier: screenshots/ holds no image (the first by name is the cover)');
    if (shots.length > maxShots) found.push(`dossier cap: screenshots/ has ${n(shots.length)} files (max ${n(maxShots)}): ${shots.join(', ')}`);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const name of shots) {
      const path = join(shotsDir, name);
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) found.push(`dossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
      const bytes = lstatSync(path).size;
      if (bytes > maxShotBytes) found.push(`dossier cap: screenshots/${name} is ${n(bytes)} bytes (max ${n(maxShotBytes)})`);
      const head = Buffer.alloc(8);
      const fd = openSync(path, 'r');
      try {
        readSync(fd, head, 0, 8, 0);
      } finally {
        closeSync(fd);
      }
      if (!head.equals(png) && !(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) {
        found.push(`dossier: screenshots/${name} is neither a PNG nor a JPEG (screenshots/ holds only the images: keep a file such as shots.json beside it)`);
      }
    }
  }
  return found;
}

function refusalReport(dir: string, root: 'game' | 'app', caps: DossierCaps, err: Error): string {
  let found: string[] = [];
  try {
    found = dossierRefusals(dir, root, caps);
  } catch {
    // A file that went away mid-walk: buildDossier's own words below still name what it refused.
  }
  if (found.length === 0) return `main.ts: no dossier.json written: ${err.message}`;
  return [
    `main.ts: no dossier.json written: buildDossier refuses this entry (${found.length === 1 ? '1 reason' : `${found.length} reasons`}):`,
    ...found.map((line) => `  ${line}`),
    `(buildDossier stopped at the first it met: ${err.message})`,
  ].join('\n');
}
