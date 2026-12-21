/*
 * Voice test: eSpeak NG (open-source, rule-based, runs in the browser) reading
 * te reo Māori two ways:
 *   A — eSpeak's own Māori rules
 *   B — Panana's rules: split into (C)V syllables, keep every vowel, stress the
 *       first long vowel or vowel pair (else the first syllable), and hand
 *       eSpeak the phonemes directly.
 * Nothing leaves the device. Experimental: not used by the app.
 */
import ESpeakNG from "./espeak-ng.js";

// ---- the engine --------------------------------------------------------
// The WebAssembly file is gzipped (9 MB instead of 18 MB); unzip it once,
// compile it once, then start a fresh instance per phrase (it's a CLI).
const modulePromise = (async () => {
	const res = await fetch("espeak-ng.wasm.gz");
	if (!res.ok) throw new Error("download failed (" + res.status + ")");
	const bytes = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
	return WebAssembly.compile(bytes);
})();

async function synth(input, opts) {
	const mod = await modulePromise;
	const printed = [];
	const es = await ESpeakNG({
		arguments: ["-v", "mi" + (opts.variant || ""), "-a", "70", "-s", String(opts.rate), "-p", String(opts.pitch), "-x", "-w", "/o.wav", input],
		print: (t) => printed.push(t),
		printErr: () => {},
		instantiateWasm(imports, done) {
			WebAssembly.instantiate(mod, imports).then((inst) => done(inst, mod));
			return {};
		},
	});
	return { wav: es.FS.readFile("/o.wav"), phonemes: printed.join(" ").trim() };
}

let ctx = null;
let current = null;
async function play(wav) {
	ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
	if (ctx.state === "suspended") await ctx.resume();
	const buf = await ctx.decodeAudioData(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength));
	if (current) try { current.stop(); } catch (e) {}
	const src = ctx.createBufferSource();
	src.buffer = buf;
	src.connect(ctx.destination);
	src.start();
	current = src;
	return new Promise((r) => { src.onended = r; });
}

// ---- Panana rules: syllables, gliding vowels and stress -------------------
// Vowels next to each other glide together — inside a word (koe, kei, wai)
// and across words (ake au) — so a phrase is spoken as one stream with no
// gaps, and the vowel pairs below make a single gliding syllable (the same
// pairs the app's ⓘ syllable breakdown joins).
const VOWEL = { a: "a", e: "e", i: "i", o: "O", u: 'u"', ā: "a:", ē: "e:", ī: "i:", ō: "O:", ū: 'u":' };
const PLAIN = { ā: "a", ē: "e", ī: "i", ō: "o", ū: "u" };
const PAIRS = new Set(["ae", "ai", "ao", "au", "oe", "oi", "ou", "ei", "eu"]);
// eSpeak's own gliding sounds where it has one; other pairs are two vowels with no break
const GLIDE = { ai: "aI", ao: "aU", au: 'au"', oi: "oI", ou: 'ou"', ei: "ei", eu: 'eu"' };

// "whānau" → [{c:"f", v:"ā", t:"whā"}, {c:"n", v:"a", v2:"u", t:"nau"}]; null if not spelled like te reo
function syllables(word) {
	const out = [];
	let i = 0, c = "", ct = "";
	while (i < word.length) {
		if (word.startsWith("ng", i) || word.startsWith("wh", i)) {
			if (c) return null;
			c = word[i] === "n" ? "N" : "f"; ct = word.slice(i, i + 2); i += 2; continue;
		}
		const ch = word[i];
		if ("hkmnprtw".includes(ch)) {
			if (c) return null;
			c = ch === "r" ? "R" : ch; ct = ch; i++; continue;
		}
		if (VOWEL[ch]) {
			const prev = out[out.length - 1];
			// a short second vowel straight after a vowel can glide with it
			if (!c && prev && !prev.v2 && VOWEL[ch] && !PLAIN[ch] && PAIRS.has((PLAIN[prev.v] || prev.v) + ch)) {
				prev.v2 = ch; prev.t += ch; i++; continue;
			}
			out.push({ c, v: ch, t: ct + ch }); c = ""; ct = ""; i++; continue;
		}
		return null;
	}
	return c || !out.length ? null : out;
}
// stress: the first long vowel or gliding pair, otherwise the first syllable
function stressAt(syl) {
	for (let k = 0; k < syl.length; k++) if (PLAIN[syl[k].v] || syl[k].v2) return k;
	return 0;
}
function sound(x) {
	if (!x.v2) return x.c + VOWEL[x.v];
	return x.c + (!PLAIN[x.v] && GLIDE[x.v + x.v2] ? GLIDE[x.v + x.v2] : VOWEL[x.v] + VOWEL[x.v2]);
}
const clean = (w) => w.toLowerCase().replace(/[‘’'"]/g, "");
// Phrase → eSpeak input. Each run of Māori words between punctuation becomes one
// [[...]] with no word gaps; anything not spelled like te reo is left to eSpeak.
function pananaInput(text) {
	return text.split(/([.,?!;:]+)/).map((chunk) => {
		if (/^[.,?!;:]+$/.test(chunk)) return chunk + " ";
		const out = [];
		let run = "";
		chunk.split(/\s+/).filter(Boolean).forEach((w) => {
			const syl = syllables(clean(w));
			if (!syl) { if (run) out.push("[[" + run + "]]"); run = ""; out.push(w); return; }
			const s = stressAt(syl);
			run += syl.map((x, k) => (k === s ? "'" : "") + sound(x)).join("");
		});
		if (run) out.push("[[" + run + "]]");
		return out.join(" ");
	}).join("");
}
function breakdown(text) {
	return text.split(/\s+/).filter(Boolean).map((w) => {
		const syl = syllables(clean(w).replace(/[^a-zāēīōū]/g, ""));
		if (!syl) return w;
		const s = stressAt(syl);
		return syl.map((x, k) => (k === s ? x.t.toUpperCase() : x.t)).join("·");
	}).join(" ‿ ");
}

// ---- page ----------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const status = $("status");
const opts = () => ({ rate: +$("rate").value, pitch: +$("pitch").value, variant: $("variant").value });
["rate", "pitch"].forEach((id) => $(id).addEventListener("input", () => { $(id + "-out").textContent = $(id).value; }));

modulePromise.then(
	() => { status.textContent = "Ready — tap ▶ to listen. A = eSpeak rules, B = Panana rules."; },
	(e) => { status.textContent = "Couldn't load the voice engine: " + e.message; },
);

async function say(text, mode, btn, phonEl) {
	if (!text.trim()) return;
	document.querySelectorAll(".playing").forEach((b) => b.classList.remove("playing"));
	btn.classList.add("playing");
	try {
		const r = await synth(mode === "b" ? pananaInput(text) : text, opts());
		if (phonEl) phonEl.textContent = (mode === "b" ? "B · " + breakdown(text) + "   →   " : "A · ") + "eSpeak sounds: " + r.phonemes;
		await play(r.wav);
	} catch (e) {
		status.textContent = "Couldn't play that: " + e.message;
	} finally {
		btn.classList.remove("playing");
	}
}

// free text
const freeText = $("free-text");
$("macrons").innerHTML = ["ā", "ē", "ī", "ō", "ū"].map((m) => '<button type="button" class="chip" data-m="' + m + '">' + m + "</button>").join("");
$("macrons").addEventListener("click", (e) => {
	const m = e.target.getAttribute("data-m");
	if (!m) return;
	const a = freeText.selectionStart ?? freeText.value.length, b = freeText.selectionEnd ?? a;
	freeText.value = freeText.value.slice(0, a) + m + freeText.value.slice(b);
	freeText.focus();
	freeText.setSelectionRange(a + 1, a + 1);
});
$("free").addEventListener("submit", (e) => e.preventDefault());

// words from the deck
const deck = (window.REO_DECK && window.REO_DECK.topics) || [];
const seen = new Set();
const WORDS = [];
deck.forEach((t) => t.cards.forEach((c) => {
	if (!Array.isArray(c) || c[0].includes("___") || seen.has(c[0])) return;
	seen.add(c[0]);
	WORDS.push({ mi: c[0], en: c[1], lookup: (c[2] && c[2].lookup) || c[0].replace(/[?!.,]/g, "") });
}));
let shown = 40;
function esc(s) { return String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch])); }
function renderWords() {
	const q = $("filter").value.trim().toLowerCase();
	const list = WORDS.filter((w) => !q || w.mi.toLowerCase().includes(q) || w.en.toLowerCase().includes(q));
	$("words").innerHTML = list.slice(0, shown).map((w, i) =>
		'<li><span class="w-mi" lang="mi">' + esc(w.mi) + '</span><span class="w-btns">' +
		'<button class="btn" data-say="a" data-i="' + WORDS.indexOf(w) + '" aria-label="Play with eSpeak rules">▶ A</button>' +
		'<button class="btn primary" data-say="b" data-i="' + WORDS.indexOf(w) + '" aria-label="Play with Panana rules">▶ B</button></span>' +
		'<span class="w-en">' + esc(w.en) + '</span>' +
		'<span class="w-syl">' + esc(breakdown(w.mi)) + ' · <a class="teaka" href="https://maoridictionary.co.nz/search?keywords=' + encodeURIComponent(w.lookup) + '" target="_blank" rel="noopener">Te Aka ↗</a></span></li>').join("");
	$("more").hidden = list.length <= shown;
}
$("filter").addEventListener("input", () => { shown = 40; renderWords(); });
$("more").addEventListener("click", () => { shown += 40; renderWords(); });
renderWords();

document.addEventListener("click", (e) => {
	const btn = e.target.closest("[data-say]");
	if (!btn) return;
	if (btn.getAttribute("data-src") === "free") say(freeText.value, btn.getAttribute("data-say"), btn, $("free-phon"));
	else say(WORDS[+btn.getAttribute("data-i")].mi, btn.getAttribute("data-say"), btn, null);
});

// for automated checks
window.__voice = { pananaInput, breakdown, synth: (t, m) => synth(m === "b" ? pananaInput(t) : t, opts()) };
