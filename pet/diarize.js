/**
 * Who said what on a call, on this computer. Two small models run by
 * transformers.js on ONNX Runtime, kept in ~/.perry/models beside Whisper and
 * fetched the same way the first time:
 *
 *   pyannote-segmentation-3.0 (MIT)       where each voice speaks, within a chunk of sound;
 *   WeSpeaker ResNet34-LM (CC BY 4.0)     a 256-number voiceprint of whoever spoke.
 *
 * A chunk is cut into turns and each turn is written down on its own (listen()), so
 * what two people said in one breath of the call is not run together. The voiceprints
 * then tell which turn is the same person as an earlier one (clusterer()), and,
 * only when the owner allows it, which is someone Perry has been told the name of
 * (voices.js). Sound and voiceprints never leave this computer.
 *
 * Nothing here is needed: no models, a model that will not load, or a chunk too
 * short to tell, and the words are written down as before, with no speaker.
 */

export const SEGMENTATION = "onnx-community/pyannote-segmentation-3.0";
export const EMBEDDING = "onnx-community/wespeaker-voxceleb-resnet34-LM";
const RATE = 16_000;
/** Two turns of one meeting are one person at or above this cosine; and a voice is a remembered person's at or above the next, which is stricter. */
export const SAME_VOICE = 0.5;
export const KNOWN_VOICE = 0.65;
/** A runner-up this close to the best match makes it a guess: no name. */
const MARGIN = 0.05;
/** Turns shorter than this are the end of the one before. Less sound than MIN_PRINT cannot be told from anyone else's. */
const MIN_TURN_S = 0.3;
const MIN_PRINT_S = 1;
/** Sound that adds to a voice's centroid, and how much of it one voiceprint reads. */
const ADDS_S = 1.5;
const MAX_PRINT_S = 20;
/** Two pieces of one person's speech this close are one turn. */
const JOIN_GAP_S = 0.35;
/** The segmentation model reads this much at a time; the same voice this close across two windows' edge is one turn. */
const WINDOW_S = 10;
const MEET_S = 1;
/** What a name needs of a voice before it is given: this much speech heard. */
const RECOGNISE_AFTER_S = 3;

let loaded = null;

/** The models, loaded once; `progress` hears how the first download goes, as whisper.js's does (files are named by model). */
export function loadDiarizer(modelsDir, progress) {
  loaded ??= (async () => {
    const { AutoModel, AutoModelForAudioFrameClassification, AutoProcessor, env } = await import("@huggingface/transformers");
    env.cacheDir = modelsDir;
    const options = (model) => ({
      dtype: "fp32",
      device: process.env.PERRY_VOICE_DEVICE ?? "cpu",
      progress_callback: (event) => {
        if (event.status === "progress" && event.total) progress?.({ file: `${model}/${event.file}`, loaded: event.loaded, total: event.total });
      },
    });
    const [segmenter, segmentProcessor, embedder, embedProcessor] = await Promise.all([
      AutoModelForAudioFrameClassification.from_pretrained(SEGMENTATION, options(SEGMENTATION)),
      AutoProcessor.from_pretrained(SEGMENTATION),
      AutoModel.from_pretrained(EMBEDDING, options(EMBEDDING)),
      AutoProcessor.from_pretrained(EMBEDDING),
    ]);
    return { segmenter, segmentProcessor, embedder, embedProcessor };
  })().catch((error) => {
    loaded = null;
    throw error;
  });
  return loaded;
}

/** The voiceprint of this speech (16 kHz mono), length one; null when there is too little of it to tell. */
export async function voiceprint(samples) {
  if (!loaded || samples.length < MIN_PRINT_S * RATE) return null;
  const { embedder, embedProcessor } = await loaded;
  const read = samples.length > MAX_PRINT_S * RATE ? samples.subarray(0, MAX_PRINT_S * RATE) : samples;
  const { input_features } = await embedProcessor(read);
  // The library has no class for this model's output, so it is the encoder's: the one 256-number row.
  const { last_hidden_state } = await embedder({ input_features });
  return unit(Float32Array.from(last_hidden_state.data));
}

function unit(vector) {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  return vector.map((value) => value / length);
}

export const cosine = (a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};

/** The speech in this window (ten seconds or so), as turns: [{ local, start, end }] in seconds; `local` (1-3) is only a voice within the window. */
async function turnsIn(samples) {
  const { segmenter, segmentProcessor } = await loaded;
  const inputs = await segmentProcessor(samples);
  const { logits } = await segmenter(inputs);
  const [runs] = segmentProcessor.post_process_speaker_diarization(logits, samples.length);
  const turns = [];
  for (const run of runs) {
    // Classes 1-3 are one voice; 4-6 are two at once, counted for the first of them.
    const local = run.id === 0 ? 0 : run.id <= 3 ? run.id : run.id === 6 ? 2 : 1;
    if (!local) continue;
    const last = turns.at(-1);
    if (last && last.local === local && run.start - last.end <= JOIN_GAP_S) last.end = run.end;
    else turns.push({ local, start: run.start, end: run.end });
  }
  // A blip is the end of the turn before it (the start of the next, if it is first).
  for (let i = 0; i < turns.length;) {
    const turn = turns[i];
    if (turn.end - turn.start >= MIN_TURN_S || turns.length === 1) { i += 1; continue; }
    const into = turns[i - 1] ?? turns[i + 1];
    into.start = Math.min(into.start, turn.start);
    into.end = Math.max(into.end, turn.end);
    turns.splice(i, 1);
    if (turns[i - 1] && turns[i] && turns[i - 1].local === turns[i].local) {
      turns[i - 1].end = turns[i].end;
      turns.splice(i, 1);
    }
  }
  return turns;
}

const slice = (samples, from, to) => samples.subarray(Math.max(0, Math.floor(from * RATE)), Math.min(samples.length, Math.ceil(to * RATE)));

/**
 * Speech written down turn by turn. The segmentation model reads ten seconds at a time (what it was trained on), so a
 * longer chunk, or a phone's whole piece, goes through it in windows of about that, each window's voices matched to the
 * meeting's speakers by `cluster` (clusterer() below) and a speaker's turns that meet across a window joined again.
 * `write(samples)` is the speech model. Gives { parts: [{ start, end, speaker, text }] }, in seconds from the start of
 * `samples`; `speaker` is the cluster's id ("s1"), or none when the voices could not be told. Without the models, or when
 * they fail, the whole is one part with no speaker.
 */
export async function listen(samples, write, { diarize = true, cluster = clusterer() } = {}) {
  const length = samples.length / RATE;
  const whole = async (speaker) => ({ parts: [{ start: 0, end: length, ...(speaker ? { speaker } : {}), text: await write(samples) }] });
  if (!diarize || !loaded) return await whole();
  const turns = [];
  try {
    await loaded;
    const windows = Math.max(1, Math.round(length / WINDOW_S));
    const size = Math.ceil(samples.length / windows);
    for (let at = 0; at < samples.length; at += size) {
      const window = samples.subarray(at, Math.min(samples.length, at + size));
      const offset = at / RATE;
      const found = await turnsIn(window);
      const prints = {};
      for (const local of new Set(found.map((turn) => turn.local))) {
        const mine = found.filter((turn) => turn.local === local);
        const seconds = mine.reduce((sum, turn) => sum + turn.end - turn.start, 0);
        const heard = Float32Array.from(mine.flatMap((turn) => [...slice(window, turn.start, turn.end)]).slice(0, MAX_PRINT_S * RATE));
        const vector = await voiceprint(heard).catch(() => null);
        if (vector) prints[local] = { vector, seconds };
      }
      const placed = cluster.place([...new Set(found.map((turn) => turn.local))], prints);
      for (const turn of found) {
        const speaker = placed[turn.local];
        const last = turns.at(-1);
        const start = turn.start + offset;
        const end = turn.end + offset;
        // One person talking on across a window's edge is one turn.
        if (last && last.speaker === speaker && start - last.end <= MEET_S) last.end = Math.max(last.end, end);
        else turns.push({ speaker, start, end });
      }
    }
  } catch (error) {
    console.error(`could not tell the voices apart: ${error instanceof Error ? error.message : error}`);
    return await whole();
  }
  if (!turns.length) return await whole();
  // One voice throughout: the chunk is written down whole, which Whisper does better than in pieces.
  if (new Set(turns.map((turn) => turn.speaker)).size === 1) return await whole(turns[0].speaker);
  const parts = [];
  for (const [i, turn] of turns.entries()) {
    // Whoever speaks next owns the pause before them, up to the middle of it, so no sound is lost between turns.
    const from = i === 0 ? Math.max(0, turn.start - 0.3) : (turns[i - 1].end + turn.start) / 2;
    const to = i === turns.length - 1 ? Math.min(length, turn.end + 0.3) : (turn.end + turns[i + 1].start) / 2;
    parts.push({ start: from, end: to, speaker: turn.speaker, text: await write(slice(samples, from, to)) });
  }
  return { parts };
}

/**
 * One person's voice from many chunks of what their microphone heard. A chunk far from the rest (someone beside
 * them, a video playing) is left out once there is enough to compare to. `take()` is what was added since it was last
 * asked, so a voice kept on file is never counted twice.
 */
export function accumulator(same = 0.4) {
  let whole = null;
  let seconds = 0;
  let pending = null;
  let pendingSeconds = 0;
  const add = (sum, vector, length) => { for (let i = 0; i < vector.length; i++) sum[i] += vector[i] * length; };
  return {
    add(vector, length) {
      if (length < MIN_PRINT_S) return false;
      if (whole && seconds >= 10 && cosine(vector, unit(whole)) < same) return false;
      whole ??= new Float32Array(vector.length);
      pending ??= new Float32Array(vector.length);
      add(whole, vector, length);
      add(pending, vector, length);
      seconds += length;
      pendingSeconds += length;
      return true;
    },
    take() {
      if (!pending || pendingSeconds < ADDS_S) return null;
      const taken = { vector: [...unit(pending)], seconds: pendingSeconds };
      pending = null;
      pendingSeconds = 0;
      return taken;
    },
  };
}

/**
 * Which of a meeting's voices each one heard is. Voiceprints are placed one chunk at a time: a voice joins the
 * speaker it is nearest, if near enough and no other voice in the same chunk took them, else it is a new speaker.
 * `people` are the voices Perry has been told the name of ({ name, vector }); `owner`, the owner's own, which only a
 * meeting where the microphone is shared with others (a phone's) may name.
 */
/**
 * @param {{ state?: any, people?: Array<{ name: string, vector: Float32Array }>, owner?: Float32Array | null, allowOwner?: boolean }} [options]
 * @returns {{
 *   place(locals: number[], prints: Record<string, { vector: Float32Array, seconds: number }>): Record<number, string>,
 *   recognise(): Array<{ id: string, name?: string, you?: boolean, score: number }>,
 *   snapshot(): any,
 *   prints(): Record<string, { vector: number[], seconds: number }>,
 * }}
 */
export function clusterer({ state, people = [], owner = null, allowOwner = false } = {}) {
  const speakers = (state?.speakers ?? []).map((each) => ({ ...each, sum: each.sum ? Float32Array.from(each.sum) : null }));
  let next = state?.next ?? 1;
  let last = state?.last ?? null;
  const centroid = (speaker) => unit(speaker.sum);
  const known = [...people, ...(allowOwner && owner ? [{ name: null, vector: owner }] : [])];

  /** { [local]: id } for this chunk's voices (prints from listen()); a voice that could not be told goes to whoever spoke before. */
  function place(locals, prints) {
    const placed = {};
    const pairs = [];
    for (const local of locals) {
      const print = prints[local];
      if (!print) continue;
      for (const speaker of speakers) if (speaker.sum) pairs.push({ local, speaker, score: cosine(print.vector, centroid(speaker)) });
    }
    pairs.sort((a, b) => b.score - a.score);
    const taken = new Set();
    for (const { local, speaker, score } of pairs) {
      if (score < SAME_VOICE || local in placed || taken.has(speaker.id)) continue;
      placed[local] = speaker.id;
      taken.add(speaker.id);
    }
    for (const local of locals) {
      const print = prints[local];
      if (local in placed) continue;
      if (!print && (last ?? speakers.at(-1))) { placed[local] = last ?? speakers.at(-1).id; continue; }
      const speaker = { id: `s${next++}`, sum: null, seconds: 0 };
      speakers.push(speaker);
      placed[local] = speaker.id;
    }
    for (const local of locals) {
      const print = prints[local];
      const speaker = speakers.find((each) => each.id === placed[local]);
      // A voice's first print starts its centroid, however short; later ones need enough sound to move it.
      if (!print || (speaker.sum && print.seconds < ADDS_S)) continue;
      speaker.sum ??= new Float32Array(print.vector.length);
      for (let i = 0; i < speaker.sum.length; i++) speaker.sum[i] += print.vector[i] * print.seconds;
      speaker.seconds += print.seconds;
    }
    last = placed[locals.at(-1)] ?? last;
    return placed;
  }

  /** Voices that are now known: [{ id, name | you, score }], each once. */
  function recognise() {
    const found = [];
    for (const speaker of speakers) {
      if (speaker.checked || !speaker.sum || speaker.seconds < RECOGNISE_AFTER_S) continue;
      const scores = known.map((who) => ({ who, score: cosine(centroid(speaker), who.vector) })).sort((a, b) => b.score - a.score);
      speaker.checked = true;
      const [best, second] = scores;
      if (best && best.score >= KNOWN_VOICE && (!second || best.score - second.score >= MARGIN)) {
        speaker.known = true;
        found.push({ id: speaker.id, ...(best.who.name ? { name: best.who.name } : { you: true }), score: best.score });
      }
    }
    return found;
  }

  return {
    place, recognise,
    /** What a later chunk (or piece) needs to carry on: JSON-safe. */
    snapshot: () => ({ next, last, speakers: speakers.map((each) => ({ id: each.id, seconds: each.seconds, checked: each.checked, ...(each.sum ? { sum: [...each.sum] } : {}) })) }),
    /** Each speaker's voiceprint, for remembering them once they are named. */
    prints: () => Object.fromEntries(speakers.filter((each) => each.sum).map((each) => [each.id, { vector: [...centroid(each)], seconds: each.seconds }])),
  };
}
