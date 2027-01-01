/**
 * "Order by voice" on the public store page: what a buyer said → lines for the cart.
 *
 * Rules:
 *  1. Runs in the buyer's browser. No route, no model, no transcript leaves the page, so an
 *     anonymous visitor costs nothing and works the same in every store.
 *  2. It only proposes. The sheet (components/storefront/VoiceOrderDialog.tsx) shows every line
 *     and the buyer's tap adds them to the cart; checkout is never reached by voice.
 *  3. It never guesses between items: a word that fits several ("laddu") comes back with all of
 *     them, and the buyer picks. Words it can't place come back in `unknown`, never dropped quietly.
 *  4. Matches on the names the page already shows. Aliases stay off the public store
 *     (lib/store-search.ts).
 *
 * Speech arrives as English letters (en-IN: "do samosa aur ek chai") or Devanagari (hi-IN:
 * "दो समोसा और एक चाय"), and item names are nearly always English letters. `foldWord` turns
 * both into one rough spelling of the sound, then small differences are allowed.
 *
 * Pure and client-safe.
 */

export type BuyerVoiceItem = {
  /** The caller's own id for the item. */
  ref: string;
  name: string;
  /** Selling unit ("kg", "piece"); null = none. */
  unit?: string | null;
  sizes?: readonly { id: string; label: string }[];
};

export type BuyerVoiceLine = {
  /** The words that named the item. */
  heard: string;
  qty: number;
  /** Every item the words fit, best first. One = certain; more = the buyer picks. */
  refs: string[];
  /** A size or colour that was said, per ref. */
  sizeIds: Record<string, string>;
  /** A weight or volume we couldn't turn into a quantity ("250 g"): the buyer checks it. */
  amount: string | null;
};

export type BuyerVoiceResult = {
  lines: BuyerVoiceLine[];
  /** Items the buyer said they don't want ("chai nahi"). */
  skipped: string[];
  /** Words that fit nothing. */
  unknown: string[];
};

const MAX_CHARS = 400;
const MAX_QTY = 99;
const MAX_SPAN = 7;
/** Two words this alike (0..1) are the same word. */
const SAME_WORD = 0.76;

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, fifty: 50, couple: 2,
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5, che: 6, chhe: 6, chhah: 6, saat: 7, sat: 7,
  aath: 8, aat: 8, nau: 9, das: 10, barah: 12, pandrah: 15, bees: 20, pachas: 50,
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, छः: 6, छे: 6, सात: 7, आठ: 8, नौ: 9, दस: 10,
  बारह: 12, पंद्रह: 15, बीस: 20, पचास: 50,
  ondu: 1, eradu: 2, mooru: 3, muru: 3, nalku: 4, aidu: 5, aaru: 6, elu: 7, entu: 8, ombattu: 9, hattu: 10,
};
/** What "two" is often written as, right before an item. */
const HEARD_AS_TWO = new Set(["to", "too"]);
const HALF = new Set(["half", "aadha", "adha", "aadhi", "आधा", "आधी", "आधे"]);
const DOZEN = new Set(["dozen", "dozens", "darjan", "दर्जन"]);

const WEIGHTS: Record<string, string> = {
  kg: "kg", kgs: "kg", kilo: "kg", kilos: "kg", kilogram: "kg", kilograms: "kg", किलो: "kg", केजी: "kg",
  g: "g", gm: "g", gms: "g", gram: "g", grams: "g", ग्राम: "g",
  l: "l", litre: "l", litres: "l", liter: "l", liters: "l", लीटर: "l",
  ml: "ml", एमएल: "ml",
};

/** How things are served or counted: between the number and the item, never an item. */
const SERVINGS = new Set(
  ("plate plates piece pieces pc pcs cup cups glass glasses bowl bowls box boxes packet packets pack packs bottle bottles " +
    "प्लेट पीस कप गिलास ग्लास कटोरी डिब्बा पैकेट बोतल").split(" "),
);

const FILLERS = new Set(
  ("a an the and or of with in for some please i we me my us want wants need would will like to too can could you give get " +
    "have take add order cart also then only just more extra is it that this hi hello ok okay yes um uh size number colour color " +
    "aur or bhi ka ki ke ko mein mujhe humein hume chahiye chaiye dena dijiye dedo de dijiyega lena kar karo karna hai ji bhaiya " +
    "और व भी का की के को में मुझे हमें चाहिए चाहिये देना दीजिए दे दीजिये दीजिएगा लेना कर करो करना है जी भैया ऑर्डर प्लीज साइज " +
    "mattu beku kodi").split(" "),
);

const NOT_NEXT = new Set(["no", "without", "remove", "cancel", "dont", "not"]);
const NOT_LAST = new Set(["nahi", "nahin", "mat", "hatao", "hata", "नहीं", "नही", "मत", "हटाओ", "हटा", "beda"]);

// ── Sound ────────────────────────────────────────────────────────────────

const CONSONANTS: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "ch", ज: "j", झ: "jh", ञ: "n",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n", त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "ph", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", ळ: "l", व: "v",
  श: "sh", ष: "sh", स: "s", ह: "h",
};
const VOWELS: Record<string, string> = {
  अ: "a", आ: "a", इ: "i", ई: "i", उ: "u", ऊ: "u", ए: "e", ऐ: "ai", ओ: "o", औ: "au", ऑ: "o", ऍ: "e", ऋ: "ri",
};
const VOWEL_SIGNS: Record<string, string> = {
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e", "ृ": "ri",
};

/** Devanagari → English letters, without the silent "a" a word ends with. Other text is unchanged. */
export function romanise(word: string): string {
  if (!/[\u0900-\u097F]/.test(word)) return word;
  // NFD splits a letter from its nukta, which makes no difference here.
  const chars = [...word.normalize("NFD")].filter((c) => c !== "\u093C");
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const next = chars[i + 1];
    if (c in CONSONANTS) {
      out += CONSONANTS[c];
      const bare = next === undefined || next === "\u094D" || next in VOWEL_SIGNS;
      if (!bare) out += "a";
    } else if (c in VOWELS) out += VOWELS[c];
    else if (c in VOWEL_SIGNS) out += VOWEL_SIGNS[c];
    else if (c === "\u0902" || c === "\u0901") out += "n";
    else if (c !== "\u094D" && c !== "\u0903") out += c;
  }
  return out;
}

/** One rough spelling per sound: "laddoo", "laddu" and "लड्डू" are all "ladu". */
export function foldWord(word: string): string {
  let w = romanise(word)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    // "C" is the "ch" sound, kept apart from the hard and soft c.
    .replace(/chh?/g, "C")
    .replace(/sh/g, "s")
    .replace(/ph/g, "f")
    .replace(/ck|q/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/([kgtdbj])h/g, "$1")
    .replace(/ee|ii|ea/g, "i")
    .replace(/oo|uu|ou/g, "u")
    .replace(/y/g, "i")
    .replace(/(.)\1+/g, "$1");
  if (w.length > 4) w = w.replace(/s$/, "");
  if (w.length > 3) w = w.replace(/[ae]$/, "");
  return w;
}

const VOWEL = /[aeiou]/;
/** Vowels people and recognisers swap ("burger" / "बर्गर"). Not a/o: cake is not coke. */
const NEAR_VOWELS = new Set(["ae", "ea", "au", "ua", "ie", "ei", "ou", "uo"]);

function swapCost(a: string, b: string): number {
  if (a === b) return 0;
  return NEAR_VOWELS.has(a + b) ? 0.5 : 1;
}

/** 0..1, how alike two folded words sound. */
export function soundsLike(a: string, b: string): number {
  if (a === b) return 1;
  const [short, long] = a.length < b.length ? [a.length, b.length] : [b.length, a.length];
  // Too short to be sure, or too different in length to ever be the same word.
  if (short < 3 || (long - short) / long > 0.5) return 0;
  if (a[0] !== b[0] && !(VOWEL.test(a[0]!) && VOWEL.test(b[0]!))) return 0;
  const gap = (c: string) => (VOWEL.test(c) ? 0.5 : 1);
  let prev = [0];
  for (const c of b) prev.push(prev[prev.length - 1]! + gap(c));
  for (const ca of a) {
    const row = [prev[0]! + gap(ca)];
    for (let j = 1; j <= b.length; j++) {
      const cb = b[j - 1]!;
      row.push(Math.min(prev[j]! + gap(ca), row[j - 1]! + gap(cb), prev[j - 1]! + swapCost(ca, cb)));
    }
    prev = row;
  }
  return Math.max(0, 1 - prev[b.length]! / Math.max(a.length, b.length));
}

// ── Words ────────────────────────────────────────────────────────────────

type Kind = "number" | "half" | "dozen" | "weight" | "serving" | "filler" | "not_next" | "not_last" | "word";
type Token = { raw: string; fold: string; kind: Kind; value: number };

function tokenOf(raw: string): Token {
  const of = (kind: Kind, value = 0): Token => ({ raw, fold: foldWord(raw), kind, value });
  if (/^\d/.test(raw)) return of("number", Number(raw));
  if (Object.hasOwn(NUMBERS, raw)) return of("number", NUMBERS[raw]);
  if (HALF.has(raw)) return of("half", 0.5);
  if (DOZEN.has(raw)) return of("dozen");
  if (Object.hasOwn(WEIGHTS, raw)) return of("weight");
  if (SERVINGS.has(raw)) return of("serving");
  if (NOT_NEXT.has(raw)) return of("not_next");
  if (NOT_LAST.has(raw)) return of("not_last");
  return of(FILLERS.has(raw) ? "filler" : "word");
}

function tokenise(text: string): Token[] {
  const clean = text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/½|\b1\/2\b/g, " half ")
    .replace(/n['’]t\b/g, "nt")
    .replace(/['’]/g, "");
  return (clean.match(/\d+(?:\.\d+)?|[\p{L}\p{M}]+/gu) ?? []).map(tokenOf);
}

/** The same token in a size label and in speech: "250 gm" is "250 g", "Large" is "large". */
function sameToken(a: Token, b: Token): boolean {
  if (a.kind === "number" && b.kind === "number") return a.value === b.value;
  if (a.kind === "weight" && b.kind === "weight") return WEIGHTS[a.raw] === WEIGHTS[b.raw];
  return a.fold === b.fold || (a.fold.length > 3 && soundsLike(a.fold, b.fold) >= SAME_WORD);
}

// ── Items in the sentence ────────────────────────────────────────────────

type Label = { item: BuyerVoiceItem; all: Token[]; main: Token[]; joined: string };
type Span = { start: number; end: number; refs: string[]; full: boolean; score: number; headless: boolean };

function labelOf(item: BuyerVoiceItem): Label {
  const all = tokenise(item.name);
  const words = all.filter((t) => t.kind === "word");
  const main = words.length > 0 ? words : all;
  return { item, all, main, joined: main.map((t) => t.fold).join("") };
}

type Alike = (a: string, b: string) => number;

/** `soundsLike`, each pair worked out once: a big store repeats the same few words. */
function rememberAlike(): Alike {
  const seen = new Map<string, Map<string, number>>();
  return (a, b) => {
    let row = seen.get(a);
    if (!row) seen.set(a, (row = new Map()));
    let s = row.get(b);
    if (s === undefined) row.set(b, (s = soundsLike(a, b)));
    return s;
  };
}

/** The best reading of tokens [start, end) as one item, or null. */
function readSpan(tokens: Token[], start: number, end: number, labels: Label[], sizeWords: ReadonlySet<string>, alike: Alike): Span | null {
  const span = tokens.slice(start, end);
  const edges = [span[0]!, span[span.length - 1]!];
  const said = span.filter((t) => t.kind === "word");
  const hasLinks = span.some((t) => t.kind === "filler" || t.kind.startsWith("not_"));
  const hasCounts = span.length > said.length && span.some((t) => !["word", "filler", "not_next", "not_last"].includes(t.kind));
  const joined = said.map((t) => t.fold).join("");
  const found: { ref: string; full: boolean; sim: number; headless: boolean }[] = [];

  for (const label of labels) {
    // An item named only with everyday words ("Thali for Two" keeps "thali"; "Half Plate" has none).
    const plain = label.main === label.all && label.all.every((t) => t.kind !== "word");
    if (plain) {
      const same = span.length === label.all.length && span.every((t, i) => sameToken(t, label.all[i]!));
      if (same) found.push({ ref: label.item.ref, full: true, sim: span.length, headless: false });
      continue;
    }
    if (said.length === 0 || edges.some((t) => t.kind === "filler" || t.kind.startsWith("not_"))) continue;
    const free = new Set(label.main.keys());
    let sim = 0;
    let all = true;
    let last = -1;
    for (const t of said) {
      let best = -1;
      let bestSim = SAME_WORD - 1e-9;
      for (const i of free) {
        const s = alike(t.fold, label.main[i]!.fold);
        if (s > bestSim) [best, bestSim] = [i, s];
      }
      if (best < 0) {
        all = false;
        break;
      }
      free.delete(best);
      sim += bestSim;
      last = Math.max(last, best);
    }
    let full = all && free.size === 0;
    // "icecream" for "Ice Cream", "vada pav" for "Vadapav".
    if (!full && joined.length >= 5 && alike(joined, label.joined) >= 0.85) {
      all = full = true;
      sim = said.length * alike(joined, label.joined);
      last = label.main.length - 1;
    }
    if (!all) continue;
    // A joining word inside is fine only in a whole name ("bread and butter"); a number or a
    // serving only when it is part of the name ("7 Cup Burfi", "Paneer Do Pyaza").
    if (hasLinks && !full) continue;
    if (hasCounts && !(full && label.all.length === span.length && span.every((t) => label.all.some((l) => sameToken(t, l))))) {
      continue;
    }
    found.push({ ref: label.item.ref, full, sim, headless: last < label.main.length - 1 });
  }
  if (found.length === 0) return null;

  const full = found.some((f) => f.full);
  // "large" is about a size, not the item "Large Box".
  if (!full && said.every((t) => sizeWords.has(t.fold))) return null;
  const tier = found.filter((f) => f.full === full).sort((a, b) => b.sim - a.sim);
  const best = tier[0]!;
  const kept = tier.filter((f) => f.sim >= best.sim - 0.15);
  return {
    start,
    end,
    refs: kept.map((f) => f.ref),
    full,
    score: 2 * (best.sim + span.length - said.length) - (full ? 0 : 1) - 0.5,
    headless: kept.every((f) => f.headless),
  };
}

/** The reading of the whole sentence that explains the most of it. */
function findItems(tokens: Token[], labels: Label[], sizeWords: ReadonlySet<string>): Span[] {
  const alike = rememberAlike();
  const best: { score: number; span: Span | null }[] = Array.from({ length: tokens.length + 1 }, () => ({ score: 0, span: null }));
  for (let i = tokens.length - 1; i >= 0; i--) {
    best[i] = { score: best[i + 1]!.score, span: null };
    for (let end = i + 1; end <= Math.min(tokens.length, i + MAX_SPAN); end++) {
      const span = readSpan(tokens, i, end, labels, sizeWords, alike);
      if (!span) continue;
      const score = span.score + best[end]!.score;
      if (score >= best[i]!.score) best[i] = { score, span };
    }
  }
  const spans: Span[] = [];
  for (let i = 0; i < tokens.length; ) {
    const span = best[i]!.span;
    if (span) spans.push(span);
    i = span ? span.end : i + 1;
  }
  // "cold coffee" in a store with Coffee and Cold Drink: "cold" describes the coffee.
  return spans.filter((s, i) => {
    const next = spans[i + 1];
    return !(next && !s.full && s.headless && s.end - s.start === 1 && next.start === s.end);
  });
}

// ── The order ────────────────────────────────────────────────────────────

type Gap = { from: number; to: number };

/** The size whose whole label is in the gap's unused words; the longest label wins. */
function sizeInGap(tokens: Token[], used: ReadonlySet<number>, gap: Gap, sizes: NonNullable<BuyerVoiceItem["sizes"]>) {
  let best: { id: string; at: number[] } | null = null;
  for (const size of sizes) {
    const want = tokenise(size.label);
    if (want.length === 0) continue;
    const at: number[] = [];
    for (const w of want) {
      for (let i = gap.from; i < gap.to; i++) {
        if (!used.has(i) && !at.includes(i) && sameToken(tokens[i]!, w)) {
          at.push(i);
          break;
        }
      }
    }
    if (at.length < want.length) continue;
    // "38" alone could be a quantity: it is a size only after the word "size".
    if (want.every((w) => w.kind === "number") && !["size", "number", "साइज"].includes(tokens[at[0]! - 1]?.raw ?? "")) continue;
    if (!best || at.length > best.at.length) best = { id: size.id, at };
  }
  return best;
}

export function parseBuyerOrder(transcript: string, items: readonly BuyerVoiceItem[]): BuyerVoiceResult {
  const tokens = tokenise(transcript.slice(0, MAX_CHARS));
  const labels = items.map(labelOf).filter((l) => l.all.length > 0);
  const byRef = new Map(items.map((i) => [i.ref, i]));
  const sizeWords = new Set(items.flatMap((i) => i.sizes ?? []).flatMap((s) => tokenise(s.label).map((t) => t.fold)));
  const spans = findItems(tokens, labels, sizeWords);
  const result: BuyerVoiceResult = { lines: [], skipped: [], unknown: [] };
  const heardOf = (s: Gap) => tokens.slice(s.from, s.to).map((t) => t.raw).join(" ");

  // Sizes first, so the 250 in "250 g" is never a quantity.
  const used = new Set<number>();
  const sizeIds: Record<string, string>[] = spans.map(() => ({}));
  const before = (i: number): Gap => ({ from: spans[i - 1]?.end ?? 0, to: spans[i]!.start });
  const after = (i: number): Gap => ({ from: spans[i]!.end, to: spans[i + 1]?.start ?? tokens.length });
  const findSizes = (i: number, gap: Gap, mark: boolean): boolean => {
    let any = false;
    const taken = new Set<number>();
    for (const ref of spans[i]!.refs) {
      const sizes = byRef.get(ref)?.sizes;
      if (!sizes || sizeIds[i]![ref]) continue;
      const hit = sizeInGap(tokens, used, gap, sizes);
      if (!hit) continue;
      any = true;
      if (!mark) continue;
      sizeIds[i]![ref] = hit.id;
      hit.at.forEach((at) => taken.add(at));
    }
    taken.forEach((at) => used.add(at));
    return any;
  };
  if (spans.length > 0) {
    // "red kurta" or "kurta red": the same way round for every item.
    const sizeLast = !findSizes(0, before(0), false) && findSizes(spans.length - 1, after(spans.length - 1), false);
    for (const side of sizeLast ? [after, before] : [before, after]) spans.forEach((_, i) => findSizes(i, side(i), true));
  }

  const startsAt = new Map(spans.map((s, i) => [s.start, i]));
  const inSpan = (i: number) => spans.some((s) => i >= s.start && i < s.end);
  const numbersAt = tokens.flatMap((t, i) =>
    (t.kind === "number" || t.kind === "dozen") && !used.has(i) && !inSpan(i) && tokens[i + 1]?.kind !== "weight" ? [i] : [],
  );
  // "samosa do, chai ek": the number comes after its item, all the way through.
  const numberLast =
    spans.length > 0 && numbersAt.length > 0 && numbersAt[0]! > spans[0]!.start && numbersAt[numbersAt.length - 1]! > spans[spans.length - 1]!.start;

  let qty: number | null = null;
  let amount: { n: number; unit: string } | null = null;
  let drop: "soft" | "hard" | null = null;
  let last: BuyerVoiceLine | null = null;
  let loose: string[] = [];
  const flushLoose = () => {
    if (loose.length > 0) result.unknown.push(loose.join(" "));
    loose = [];
  };
  const setAmount = (line: BuyerVoiceLine, a: { n: number; unit: string }) => {
    // Sold by the kilo: "2 kg" is two of them. Anything else the buyer has to check.
    const sameUnit = line.refs.every((r) => WEIGHTS[(byRef.get(r)?.unit ?? "").trim().toLowerCase()] === a.unit);
    if (sameUnit && Number.isInteger(a.n)) line.qty = clampQty(a.n);
    else line.amount = `${a.n === 0.5 ? "half" : a.n} ${a.unit}`;
  };

  for (let i = 0; i < tokens.length; ) {
    const spanIndex = startsAt.get(i);
    if (spanIndex !== undefined) {
      flushLoose();
      const span = spans[spanIndex]!;
      const heard = heardOf({ from: span.start, to: span.end });
      if (drop) {
        result.skipped.push(heard);
        last = null;
      } else {
        last = { heard, qty: qty ?? 1, refs: span.refs, sizeIds: sizeIds[spanIndex]!, amount: null };
        if (amount) setAmount(last, amount);
        result.lines.push(last);
      }
      qty = amount = drop = null;
      i = span.end;
      continue;
    }
    const t = tokens[i]!;
    const next = tokens[i + 1];
    let step = 1;
    if (used.has(i)) {
      // Part of a size.
    } else if (t.kind === "number" || t.kind === "half" || t.kind === "dozen") {
      if (drop === "soft") drop = null;
      let n = t.kind === "dozen" ? 12 : t.value;
      if (next?.kind === "dozen" && t.kind !== "dozen") {
        n *= 12;
        step = 2;
      }
      if (next?.kind === "weight" && !used.has(i + 1)) {
        const a = { n, unit: WEIGHTS[next.raw]! };
        // After the last item it can only be about that item.
        if (last && (numberLast || i > spans[spans.length - 1]!.start)) setAmount(last, a);
        else amount = a;
        step = 2;
      } else if (!Number.isInteger(n) || n < 1) loose.push(t.raw);
      else if (numberLast && last) last.qty = clampQty(n);
      else if (i > (spans[spans.length - 1]?.start ?? -1)) loose.push(t.raw);
      else qty = clampQty(n);
    } else if (HEARD_AS_TWO.has(t.raw) && qty === null && startsAt.has(i + 1)) {
      qty = 2;
    } else if (t.kind === "not_next") {
      drop = t.raw === "no" || t.raw === "not" ? "soft" : "hard";
    } else if (t.kind === "not_last") {
      // "do nahi, teen samosa" corrects the number; "chai nahi" drops the chai.
      if (qty !== null) qty = null;
      else if (last) {
        result.lines.splice(result.lines.indexOf(last), 1);
        result.skipped.push(last.heard);
        last = null;
      }
    } else if (t.kind === "word" || t.kind === "weight") loose.push(t.raw);
    else if (loose.length > 0) {
      // "do jalebi aur samosa": the two was for the jalebi.
      flushLoose();
      qty = null;
    }
    i += step;
  }
  flushLoose();
  result.lines = mergeLines(result.lines);
  return result;
}

function clampQty(n: number): number {
  return Math.min(MAX_QTY, Math.max(1, Math.trunc(n)));
}

/** The same item said twice is one line. */
function mergeLines(lines: BuyerVoiceLine[]): BuyerVoiceLine[] {
  const keyOf = (l: BuyerVoiceLine) => JSON.stringify([l.refs, l.sizeIds, l.amount]);
  const byKey = new Map<string, BuyerVoiceLine>();
  for (const line of lines) {
    const same = byKey.get(keyOf(line));
    if (same) same.qty = clampQty(same.qty + line.qty);
    else byKey.set(keyOf(line), { ...line });
  }
  return [...byKey.values()];
}

// ── Language ─────────────────────────────────────────────────────────────

export const BUYER_VOICE_LANGS = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिन्दी" },
] as const;
export type BuyerVoiceLang = (typeof BUYER_VOICE_LANGS)[number]["code"];

/** What the buyer picked last time on this device, else the phone's own language. */
export function buyerVoiceLang(saved: string | null, phone: string | null | undefined): BuyerVoiceLang {
  if (saved === "en-IN" || saved === "hi-IN") return saved;
  return phone?.toLowerCase().startsWith("hi") ? "hi-IN" : "en-IN";
}
