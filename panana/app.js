/*
 * Panana 🍌 — a te reo Māori study app for our class.
 * (Named for panana, banana: the first word many of us mastered.)
 * Plain JS, no build step. Progress is kept in this browser (localStorage) so
 * it works offline, and synced to your account via /api/reo (worker/reo.js).
 */
(function () {
	"use strict";

	// ---------------------------------------------------------------------
	// Deck
	// ---------------------------------------------------------------------
	var DECK = window.REO_DECK;
	var TOPICS = [];
	var CARDS = [];
	var CARD_BY_ID = {};

	function slug(s) {
		return s.toLowerCase().replace(/_+/g, "x").replace(/[^a-z0-9āēīōū]+/g, "-").replace(/^-|-$/g, "");
	}

	DECK.topics.forEach(function (t) {
		var topic = { id: t.id, mi: t.mi, en: t.en, icon: t.icon, group: t.group || "path", source: t.source || "", level: t.level || 0, picQuiz: t.picQuiz !== false, cards: [] };
		t.cards.forEach(function (raw) {
			if (raw && typeof raw === "object" && !Array.isArray(raw) && raw.gen) {
				var g = { id: (t.cardPrefix || t.id) + "-gen-" + raw.gen, mi: raw.mi, en: raw.en, alt: [], note: raw.note || "", lookup: "",
					ex: raw.ex || "", exEn: raw.exEn || "", pic: "", topic: t.id, pattern: true, gen: raw.gen };
				CARD_BY_ID[g.id] = g;
				CARDS.push(g);
				topic.cards.push(g);
				return;
			}
			if (typeof raw === "string" && raw.charAt(0) === "@") {
				// shared with an earlier topic: same card, same progress
				var shared = CARD_BY_ID[raw.slice(1)];
				if (!shared) throw new Error("Unknown shared card " + raw);
				topic.cards.push(shared);
				return;
			}
			var extra = raw[2] || {};
			var card = {
				id: (t.cardPrefix || t.id) + "-" + slug(raw[0]),
				mi: raw[0],
				en: raw[1],
				alt: extra.alt || [],
				// older or less common spellings: accepted as "almost", with a nudge
				variants: extra.variants || {},
				note: extra.note || "",
				lookup: extra.lookup || raw[0].replace(/_+/g, "").replace(/[?!.,]/g, "").replace(/\s+/g, " ").trim(),
				ex: extra.ex || "",
				exEn: extra.exEn || "",
				pic: extra.pic || "",
				topic: t.id,
				pattern: raw[0].indexOf("___") !== -1,
			};
			if (CARD_BY_ID[card.id]) card.id += "-2";
			CARD_BY_ID[card.id] = card;
			CARDS.push(card);
			topic.cards.push(card);
		});
		TOPICS.push(topic);
	});
	// A picture can be a question ("What's this in te reo?") only if no other
	// word in the deck uses the same picture — otherwise two answers would fit.
	var PIC_USES = {};
	CARDS.forEach(function (c) { if (c.pic) PIC_USES[c.pic] = (PIC_USES[c.pic] || 0) + 1; });
	// …and only where the picture clearly is the word (not abstract topics, not listed unclear pictures)
	var UNCLEAR_PICS = {};
	(DECK.unclearPictures || []).forEach(function (id) { UNCLEAR_PICS[id] = 1; });
	var TOPIC_PICQ = {};
	DECK.topics.forEach(function (t) { TOPIC_PICQ[t.id] = t.picQuiz !== false; });
	CARDS.forEach(function (c) { c.picQuiz = !!c.pic && PIC_USES[c.pic] === 1 && !c.pattern && TOPIC_PICQ[c.topic] && !UNCLEAR_PICS[c.id]; });

	var TOPIC_BY_ID = {};
	TOPICS.forEach(function (t) { TOPIC_BY_ID[t.id] = t; });

	function teAkaUrl(card) {
		return "https://maoridictionary.co.nz/search?keywords=" + encodeURIComponent(card.lookup);
	}

	// ---------------------------------------------------------------------
	// Dates (local time, YYYY-MM-DD keys compare correctly as strings)
	// ---------------------------------------------------------------------
	function dateKey(d) {
		return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
	}
	function todayKey() { return dateKey(new Date()); }
	function addDays(key, n) {
		var p = key.split("-").map(Number);
		return dateKey(new Date(p[0], p[1] - 1, p[2] + n));
	}
	function dayOfWeek(key) { // 0 = Monday
		var p = key.split("-").map(Number);
		return (new Date(p[0], p[1] - 1, p[2]).getDay() + 6) % 7;
	}

	// ---------------------------------------------------------------------
	// State
	// ---------------------------------------------------------------------
	var STORE_KEY = "reo.v1"; // becomes "reo.v1.<username>" once signed in

	function defaultState() {
		return {
			version: 1,
			created: todayKey(),
			cards: {},       // id -> { reps, interval, ease, due, lapses, right, wrong, first }
			days: {},        // date -> { reviews, xp, right, wrong, newCount, met }
			xp: 0,
			freezes: 0,
			frozen: [],      // dates covered by a streak freeze
			freezeAwardedOn: "",
			achievements: {}, // id -> date earned
			proverbs: [],    // indexes unlocked
			settings: { goal: 10, newPerDay: 5, hideFromBoard: false, sound: true },
			stats: { sessions: 0, perfect: 0, typedPerfect: 0, bestStreak: 0, answers: 0, right: 0, weeksWon: 0, wonWeek: "" },
			korero: [],      // Aku Kōrero: the person's own karakia, pepeha, waiata…
		};
	}

	function load() {
		var s = null;
		try { s = JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { s = null; }
		var d = defaultState();
		if (!s || typeof s !== "object") return d;
		// shallow-merge so new fields appear after updates
		Object.keys(d).forEach(function (k) {
			if (s[k] === undefined) s[k] = d[k];
		});
		s.settings = Object.assign({}, d.settings, s.settings);
		s.stats = Object.assign({}, d.stats, s.stats);
		return s;
	}

	var storageOk = true;
	function saveLocal() {
		try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); storageOk = true; }
		catch (e) { storageOk = false; }
	}
	// Every change: save on this device now, sync to the server soon.
	function save() {
		state.savedAt = Date.now();
		saveLocal();
		dirty = true;
		schedulePush();
	}

	var state = defaultState(); // replaced in boot() once we know who's signed in

	function today() {
		var k = todayKey();
		if (!state.days[k]) state.days[k] = { reviews: 0, xp: 0, right: 0, wrong: 0, newCount: 0, met: false };
		return state.days[k];
	}

	// ---------------------------------------------------------------------
	// Streaks & freezes
	// ---------------------------------------------------------------------
	function isCovered(k) {
		return !!(state.days[k] && state.days[k].met) || state.frozen.indexOf(k) !== -1;
	}

	function currentStreak() {
		var k = todayKey();
		if (!isCovered(k)) k = addDays(k, -1);
		var n = 0;
		var guard = 0;
		while (isCovered(k) && guard++ < 5000) {
			if (state.days[k] && state.days[k].met) n++;
			k = addDays(k, -1);
		}
		return n;
	}

	// On open: if days were missed since the last practised day, spend freezes
	// to cover them — but only if there are enough to save the streak.
	var freezeMessage = "";
	function reconcileFreezes() {
		var t = todayKey();
		var k = addDays(t, -1);
		var gap = [];
		while (k >= state.created && !isCovered(k)) {
			gap.push(k);
			k = addDays(k, -1);
		}
		if (k < state.created || gap.length === 0) return;
		if (gap.length <= state.freezes) {
			state.frozen = state.frozen.concat(gap);
			state.freezes -= gap.length;
			freezeMessage = "❄️ A streak freeze covered " + (gap.length === 1 ? "yesterday" : gap.length + " missed days") + ". Your streak is safe!";
			save();
		}
	}

	// ---------------------------------------------------------------------
	// Levels & XP
	// ---------------------------------------------------------------------
	var LEVELS = [
		{ xp: 0, mi: "Pīpī", en: "Fledgling" },
		{ xp: 300, mi: "Tauira", en: "Student" },
		{ xp: 1000, mi: "Kaikōrero", en: "Speaker" },
		{ xp: 2500, mi: "Pūkenga", en: "Skilled one" },
		{ xp: 5000, mi: "Mātanga", en: "Expert" },
		{ xp: 10000, mi: "Kaitiaki o te reo", en: "Guardian of the language" },
	];
	function levelInfo(xp) {
		var i = 0;
		while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1].xp) i++;
		var next = LEVELS[i + 1];
		return {
			n: i + 1,
			lvl: LEVELS[i],
			next: next,
			pct: next ? (xp - LEVELS[i].xp) / (next.xp - LEVELS[i].xp) : 1,
		};
	}

	// ---------------------------------------------------------------------
	// Card status
	// ---------------------------------------------------------------------
	var LEARNED_DAYS = 7;   // "learned" = scheduled at least a week out
	var MASTERED_DAYS = 21;

	function cardStatus(card) {
		var cs = state.cards[card.id];
		if (!cs) return "new";
		if (cs.interval >= MASTERED_DAYS) return "mastered";
		if (cs.interval >= LEARNED_DAYS) return "learned";
		return "learning";
	}
	function counts(cards) {
		var c = { new: 0, learning: 0, learned: 0, mastered: 0, total: cards.length };
		cards.forEach(function (card) { c[cardStatus(card)]++; });
		c.seen = c.total - c.new;
		c.solid = c.learned + c.mastered;
		return c;
	}
	// ---------------------------------------------------------------------
	// Levels (Taumata): each unlocks when 70% of the previous level's words
	// and patterns have been practised (answered right at least once).
	// ---------------------------------------------------------------------
	var LEVEL_UNLOCK = 0.7;
	var MAX_LEVEL = TOPICS.reduce(function (m, t) { return Math.max(m, t.level || 0); }, 0);
	function levelTopics(n) { return TOPICS.filter(function (t) { return t.group === "levels" && t.level === n; }); }
	function levelCards(n) {
		var seenIds = {}, out = [];
		levelTopics(n).forEach(function (t) { t.cards.forEach(function (c) { if (!seenIds[c.id]) { seenIds[c.id] = 1; out.push(c); } }); });
		return out;
	}
	function levelProgress(n) {
		var cards = levelCards(n);
		if (!cards.length) return 0;
		return cards.filter(function (c) { var cs = state.cards[c.id]; return cs && cs.right > 0; }).length / cards.length;
	}
	function levelUnlocked(n) { return n <= 1 || levelProgress(n - 1) >= LEVEL_UNLOCK; }
	function topicLocked(t) { return t.group === "levels" && !levelUnlocked(t.level); }
	function currentLevel() { var n = 1; while (n < MAX_LEVEL && levelUnlocked(n + 1)) n++; return n; }

	function isDue(card) {
		var cs = state.cards[card.id];
		return !!cs && cs.due <= todayKey();
	}
	function knows(card) { // "got it" — answered right at least twice in a row
		var cs = state.cards[card.id];
		return !!cs && cs.reps >= 2;
	}

	// ---------------------------------------------------------------------
	// Spaced repetition (SM-2 style)
	// grade: 0 again, 1 hard, 2 good, 3 easy
	// ---------------------------------------------------------------------
	function schedule(cardId, grade) {
		var cs = state.cards[cardId];
		if (!cs) {
			cs = state.cards[cardId] = { reps: 0, interval: 0, ease: 2.5, due: todayKey(), lapses: 0, right: 0, wrong: 0, first: todayKey() };
		}
		if (grade === 0) {
			if (cs.reps > 0) cs.lapses++;
			cs.reps = 0;
			cs.interval = 0;
			cs.ease = Math.max(1.3, cs.ease - 0.2);
			cs.due = todayKey();
			cs.wrong++;
			return;
		}
		cs.right++;
		var iv;
		if (grade === 1) {
			iv = Math.max(1, Math.round(cs.interval * 1.2));
			cs.ease = Math.max(1.3, cs.ease - 0.15);
		} else {
			if (cs.reps === 0) iv = 1;
			else if (cs.reps === 1) iv = 3;
			else iv = Math.round(cs.interval * cs.ease);
			if (grade === 3) {
				iv = Math.round(Math.max(iv, 1) * 1.3) + 1;
				cs.ease += 0.15;
			}
		}
		cs.reps++;
		cs.interval = Math.min(iv, 365);
		cs.due = addDays(todayKey(), cs.interval);
	}

	// ---------------------------------------------------------------------
	// Achievements
	// ---------------------------------------------------------------------
	function topicKnown(id) { return TOPIC_BY_ID[id].cards.every(knows); }
	function solidCount() { return CARDS.filter(function (c) { var s = cardStatus(c); return s === "learned" || s === "mastered"; }).length; }

	var ACHIEVEMENTS = [
		{ id: "first", icon: "🌱", mi: "Te Tīmatanga", en: "Finish your first lesson", test: function () { return state.stats.sessions >= 1; } },
		{ id: "panana", icon: "🍌", mi: "Panana!", en: "Learn your first word, like the class did with panana", test: function () { return solidCount() >= 1; } },
		{ id: "streak3", icon: "🔥", mi: "Toru rā", en: "3-day streak", test: function () { return state.stats.bestStreak >= 3; } },
		{ id: "streak7", icon: "🔥", mi: "Kotahi wiki", en: "7-day streak", test: function () { return state.stats.bestStreak >= 7; } },
		{ id: "streak30", icon: "🌕", mi: "Kotahi marama", en: "30-day streak", test: function () { return state.stats.bestStreak >= 30; } },
		{ id: "mihi", icon: "👋", mi: "Kia ora!", en: "Know all the greetings", test: function () { return topicKnown("mihi"); } },
		{ id: "pepeha", icon: "⛰️", mi: "Taku pepeha", en: "Know all the pepeha patterns — now write yours", test: function () { return topicKnown("pepeha"); } },
		{ id: "count", icon: "🔢", mi: "Tatau", en: "Know all the numbers", test: function () { return topicKnown("tau"); } },
		{ id: "days", icon: "📅", mi: "Ngā rā", en: "Know all the days and time words", test: function () { return topicKnown("wa"); } },
		{ id: "kare", icon: "😊", mi: "Kare-ā-roto", en: "Know all the Tākaro! feelings words", test: function () { return topicKnown("kare"); } },
		{ id: "tta", icon: "🔺", mi: "Tau, Tae, Āhua", en: "Know all the Tākaro! numbers, colours and shapes", test: function () { return topicKnown("tta"); } },
		{ id: "bits", icon: "🛋️", mi: "Ngā Taputapu", en: "Know all the Tākaro! Bits + Bobs words", test: function () { return topicKnown("bits"); } },
		{ id: "orig", icon: "🥝", mi: "Kupu Taketake", en: "Know all the Tākaro! Original words", test: function () { return topicKnown("orig"); } },
		{ id: "wild", icon: "🐋", mi: "Te Taiao", en: "Know all the Tākaro! Into the Wild words", test: function () { return topicKnown("wild"); } },
		{ id: "rerenga", icon: "💬", mi: "Kaikōrero", en: "Answer 25 sentence questions correctly", test: function () { return (state.stats.sentences || 0) >= 25; } },
		{ id: "level1", icon: "🥉", mi: "Taumata tuatahi", en: "Know every topic in Level 1", test: function () { return levelTopics(1).every(function (t) { return topicKnown(t.id); }); } },
		{ id: "level2", icon: "🥈", mi: "Taumata tuarua", en: "Know every topic in Level 2", test: function () { return levelTopics(2).every(function (t) { return topicKnown(t.id); }); } },
		{ id: "level3", icon: "🥇", mi: "Taumata tuatoru", en: "Know every topic in Level 3", test: function () { return levelTopics(3).every(function (t) { return topicKnown(t.id); }); } },
		{ id: "ahua", icon: "🔷", mi: "Āhua, Tae, Tatau", en: "Know all the words and patterns for shapes, colours and counting", test: function () { return topicKnown("ahua"); } },
		{ id: "words25", icon: "📗", mi: "Rua tekau mā rima", en: "25 words learned", test: function () { return solidCount() >= 25; } },
		{ id: "words100", icon: "📚", mi: "Kotahi rau", en: "100 words learned", test: function () { return solidCount() >= 100; } },
		{ id: "perfect", icon: "💎", mi: "Tika rawa", en: "A perfect lesson (10+ answers, no mistakes)", test: function () { return state.stats.perfect >= 1; } },
		{ id: "typed", icon: "⌨️", mi: "Ringa tohunga", en: "Type 10 answers perfectly, macrons and all", test: function () { return state.stats.typedPerfect >= 10; } },
		{ id: "xp1000", icon: "⭐", mi: "Kotahi mano", en: "Earn 1,000 XP", test: function () { return state.xp >= 1000; } },
		{ id: "champion", icon: "🏆", mi: "Toa o te wiki", en: "Finish a week top of your group", test: function () { return state.stats.weeksWon >= 1; } },
		{ id: "proverbs7", icon: "📜", mi: "Whakataukī", en: "Collect 7 whakataukī", test: function () { return state.proverbs.length >= 7; } },
	];

	function checkAchievements() {
		var earned = [];
		ACHIEVEMENTS.forEach(function (a) {
			if (!state.achievements[a.id] && a.test()) {
				state.achievements[a.id] = todayKey();
				earned.push(a);
			}
		});
		return earned;
	}

	// ---------------------------------------------------------------------
	// Proverb of the day
	// ---------------------------------------------------------------------
	function proverbIndex(key) {
		var p = key.split("-").map(Number);
		var dayNum = Math.floor(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000);
		return dayNum % DECK.proverbs.length;
	}

	// ---------------------------------------------------------------------
	// Helpers
	// ---------------------------------------------------------------------
	function esc(s) {
		return String(s).replace(/[&<>"']/g, function (c) {
			return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
		});
	}
	function blanks(s) { return esc(s).replace(/_{3,}/g, '<span class="blank">___</span>'); }

	// ---------------------------------------------------------------------
	// Syllables: Māori spelling is regular, so words split by rule into
	// (consonant +) vowel units. wh and ng are single consonants; long vowels
	// stand alone; short-vowel diphthongs (ae, ai, ao, au, oe, oi, ou, ei, eu)
	// stay together, as in whā·nau and Ao·te·a·ro·a.
	// ---------------------------------------------------------------------
	var MI_VOWELS = "aeiouāēīōū", MI_LONG = "āēīōū";
	var MI_DIPH = { ae: 1, ai: 1, ao: 1, au: 1, oe: 1, oi: 1, ou: 1, ei: 1, eu: 1 };
	function syllablesOf(word) {
		var lw = word.toLowerCase();
		if (!/^[aeiouāēīōūhkmnprtwg]+$/.test(lw)) return null; // not a plain Māori word
		var out = [], i = 0;
		while (i < lw.length) {
			var start = i;
			if (lw.substr(i, 2) === "wh" || lw.substr(i, 2) === "ng") i += 2;
			else if (MI_VOWELS.indexOf(lw[i]) === -1) i += 1;
			if (i < lw.length && MI_VOWELS.indexOf(lw[i]) !== -1) {
				var v = lw[i];
				i++;
				if (MI_LONG.indexOf(v) === -1 && i < lw.length && MI_DIPH[v + lw[i]]) i++;
			}
			out.push(word.slice(start, i));
		}
		return out;
	}
	function syllableText(text) {
		return text.split(/\s+/).map(function (tok) {
			var core = tok.replace(/[?!.,;:→]/g, "");
			if (!core) return "";
			var sy = syllablesOf(core);
			return sy ? sy.join(" · ") : core;
		}).filter(Boolean).join("   ");
	}
	function soundTips(text) {
		var t = text.toLowerCase(), tips = [];
		if (/wh/.test(t)) tips.push("<b>wh</b> — usually like an f");
		if (/ng/.test(t)) tips.push("<b>ng</b> — like the ng in singer, even at the start of a word");
		if (/r/.test(t)) tips.push("<b>r</b> — a soft tap, close to the d in ladder");
		if (/[āēīōū]/.test(t)) tips.push("<b>ā ē ī ō ū</b> — hold the vowel longer");
		if (/(ae|ai|ao|au|oe|oi|ou|ei|eu)/.test(t.replace(/[āēīōū]./g, ""))) tips.push("<b>ai, ao, au…</b> — glide the two vowels together");
		return tips;
	}
	var syllSeq = 0;
	// ⓘ button + hidden panel; label shows beside the button when given
	function sayIt(text, label) {
		var id = "say" + (++syllSeq);
		var tips = soundTips(text);
		return '<span class="sayit"><button type="button" class="info-btn" data-action="syll" data-target="' + id + '" aria-expanded="false" aria-label="How to say ' + esc(text) + '">ⓘ</button>' +
			(label ? '<span class="sayit-label">' + label + "</span>" : "") + "</span>" +
			'<div class="syll" id="' + id + '" hidden><div class="syll-word">' + esc(syllableText(text)) + "</div>" +
			(tips.length ? '<ul class="syll-tips">' + tips.map(function (x) { return "<li>" + x + "</li>"; }).join("") + "</ul>" : "") +
			'<div class="syll-vowels">a as in <i>cut</i> · e <i>egg</i> · i <i>eat</i> · o <i>or</i> · u <i>zoo</i></div></div>';
	}
	function shuffle(a) {
		for (var i = a.length - 1; i > 0; i--) {
			var j = Math.floor(Math.random() * (i + 1));
			var t = a[i]; a[i] = a[j]; a[j] = t;
		}
		return a;
	}
	function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
	function normalise(s) {
		return s.toLowerCase().replace(/[?!.,;:"“”'‘’]/g, "").replace(/\s+/g, " ").trim();
	}
	function stripMacrons(s) {
		return s.replace(/ā/g, "a").replace(/ē/g, "e").replace(/ī/g, "i").replace(/ō/g, "o").replace(/ū/g, "u");
	}
	function ago(t) {
		var m = Math.round((Date.now() - t) / 60000);
		return m < 1 ? "just now" : m < 60 ? m + " min ago" : Math.round(m / 60) + " h ago";
	}
	function plural(n, one, many) { return n + " " + (n === 1 ? one : many || one + "s"); }

	// ---------------------------------------------------------------------
	// Rerenga: sentence patterns. Each review builds a fresh sentence from
	// words the learner already knows (answered right at least once), so the
	// sentences grow with their vocabulary. Grammar stays correct because
	// every frame only swaps words of one kind into a fixed structure.
	// ---------------------------------------------------------------------
	function known(id) { var cs = state.cards[id]; return !!cs && cs.right > 0; }

	var NUM_WORDS = ["", "tahi", "rua", "toru", "whā", "rima", "ono", "whitu", "waru", "iwa", "tekau"];
	var NUM_EN = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
		"eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
	var NUM_IDS = ["", "tau-tahi", "tau-rua", "tau-toru", "tau-whā", "tau-rima", "tau-ono", "tau-whitu", "tau-waru", "tau-iwa", "tau-tekau"];
	for (var nn = 1; nn <= 9; nn++) { NUM_WORDS[10 + nn] = "tekau mā " + NUM_WORDS[nn]; NUM_IDS[10 + nn] = "tau-tekau-mā-" + NUM_WORDS[nn]; }
	NUM_WORDS[20] = "rua tekau"; NUM_IDS[20] = "tau-rua-tekau";
	function knownNumbers() { var out = []; for (var n = 1; n <= 20; n++) if (CARD_BY_ID[NUM_IDS[n]] && known(NUM_IDS[n])) out.push(n); return out; }

	// ---- 21–59 and telling the time (Taumata 4) ----------------------------
	var TENS = ["", "tekau", "rua tekau", "toru tekau", "whā tekau", "rima tekau"];
	var TENS_IDS = ["", "tau-tekau", "tau-rua-tekau", "tau2-toru-tekau", "tau2-whā-tekau", "tau2-rima-tekau"];
	var TENS_EN = ["", "ten", "twenty", "thirty", "forty", "fifty"];
	function numWord(n) {
		if (n <= 20) return NUM_WORDS[n];
		var t = Math.floor(n / 10), o = n % 10;
		return TENS[t] + (o ? " mā " + NUM_WORDS[o] : "");
	}
	function numEn(n) {
		if (n <= 20) return NUM_EN[n];
		var t = Math.floor(n / 10), o = n % 10;
		return TENS_EN[t] + (o ? "-" + NUM_EN[o] : "");
	}
	// a number counts as known if its own words are known (for 21+: the tens and the ones)
	function knownNum(n) {
		if (n <= 20) return !!CARD_BY_ID[NUM_IDS[n]] && known(NUM_IDS[n]);
		var t = Math.floor(n / 10), o = n % 10;
		return known(TENS_IDS[t]) && (o === 0 || known(NUM_IDS[o]));
	}
	function bigNumbers() { var out = []; for (var n = 21; n <= 59; n++) if (knownNum(n)) out.push(n); return out; }

	// Times are { h: 0–23, m: 0–59 }. Up to half past: mai i te + this hour.
	// After half past: (60 − m) ki te + the NEXT hour. Time of day:
	// midnight–11:59 i te ata, 12–5:59 pm i te ahiahi, 6 pm on i te pō.
	var PART_IDS = { ata: "tewa-i-te-ata", ahiahi: "tewa-i-te-ahiahi", "pō": "tewa-i-te-pō" };
	function partOfDay(h) { return h < 12 ? "ata" : h < 18 ? "ahiahi" : "pō"; }
	function hour12(h) { var x = h % 12; return x === 0 ? 12 : x; }
	function timeSentence(t, opts) {
		opts = opts || {};
		var h = hour12(t.h), next = h === 12 ? 1 : h + 1, m = t.m, core;
		if (m === 0) core = numWord(h) + " karaka";
		else if (m === 15 && !opts.noQuarter) core = "hauwhā mai i te " + numWord(h) + " karaka";
		else if (m === 30 && !opts.noQuarter) core = "haurua mai i te " + numWord(h) + " karaka";
		else if (m === 45 && !opts.noQuarter) core = "hauwhā ki te " + numWord(next) + " karaka";
		else if (m < 30) core = numWord(m) + " meneti mai i te " + numWord(h) + " karaka";
		else core = numWord(60 - m) + " meneti ki te " + numWord(next) + " karaka";
		var part = opts.part === undefined ? null : opts.part;
		return "Ko te " + core + (part ? " i te " + part : "") + ".";
	}
	function timeEn(t, part) {
		var h = hour12(t.h), next = h === 12 ? 1 : h + 1, m = t.m, core;
		if (m === 0) core = numEn(h) + " o'clock";
		else if (m === 15) core = "quarter past " + numEn(h);
		else if (m === 30) core = "half past " + numEn(h);
		else if (m === 45) core = "quarter to " + numEn(next);
		else if (m < 30) core = plural(m, "minute").replace(/^\d+/, numEn(m)) + " past " + numEn(h);
		else core = plural(60 - m, "minute").replace(/^\d+/, numEn(60 - m)) + " to " + numEn(next);
		var pe = { ata: " in the morning", ahiahi: " in the afternoon", "pō": " at night" };
		return "It's " + core + (part ? pe[part] : "") + ".";
	}
	function digital(t, noAmPm) { return hour12(t.h) + ":" + (t.m < 10 ? "0" : "") + t.m + (noAmPm ? "" : t.h < 12 ? " am" : " pm"); }
	// An analogue clock face (inline SVG, follows the text colour)
	function clockSvg(t, size) {
		var hA = ((t.h % 12) + t.m / 60) * 30, mA = t.m * 6, ticks = "";
		for (var i = 0; i < 12; i++) {
			var a = i * 30 * Math.PI / 180, r1 = i % 3 === 0 ? 38 : 41;
			ticks += '<line x1="' + (50 + r1 * Math.sin(a)).toFixed(1) + '" y1="' + (50 - r1 * Math.cos(a)).toFixed(1) + '" x2="' + (50 + 45 * Math.sin(a)).toFixed(1) + '" y2="' + (50 - 45 * Math.cos(a)).toFixed(1) + '" stroke-width="' + (i % 3 === 0 ? 3 : 1.5) + '"/>';
		}
		return '<svg class="clock" viewBox="0 0 100 100" width="' + (size || 150) + '" height="' + (size || 150) + '" role="img" aria-label="' + digital(t) + '">' +
			'<circle cx="50" cy="50" r="47" fill="none" stroke="currentColor" stroke-width="3"/>' +
			'<g stroke="currentColor" stroke-linecap="round">' + ticks +
			'<line x1="50" y1="50" x2="50" y2="27" stroke-width="5" transform="rotate(' + hA.toFixed(1) + ' 50 50)"/>' +
			'<line x1="50" y1="50" x2="50" y2="12" stroke-width="3" class="clock-min" transform="rotate(' + mA + ' 50 50)"/></g>' +
			'<circle cx="50" cy="50" r="3.5" fill="currentColor"/></svg>';
	}
	// The class diagram: top karaka, bottom haurua, right half mai i te, left half ki te
	function clockGuide() {
		return '<div class="clock-guide" aria-label="Clock guide">' +
			'<span class="cg-top">karaka</span><span class="cg-left">hauwhā<br>ki te</span>' + clockSvg({ h: 0, m: 0 }, 120) +
			'<span class="cg-right">hauwhā<br>mai i te</span><span class="cg-bottom">haurua</span>' +
			'<p class="muted small">Right-hand side (:01–:30) → <b>mai i te</b> this hour. Left-hand side (:31–:59) → <b>ki te</b> the next hour.</p></div>';
	}
	// Which minute values the learner can say, given what they know
	function timeMinuteKinds() {
		var kinds = [];
		if (known("tewa-karaka")) kinds.push([0]);
		if (known("tewa-haurua") && known("tewa-mai-i-te")) kinds.push([30]);
		if (known("tewa-hauwhā") && known("tewa-mai-i-te")) kinds.push([15]);
		if (known("tewa-hauwhā") && known("tewa-ki-te")) kinds.push([45]);
		if (known("tewa-meneti")) {
			var past = [], to = [];
			for (var m = 1; m <= 59; m++) {
				if (m === 15 || m === 30 || m === 45) continue;
				if (m < 30 && known("tewa-mai-i-te") && knownNum(m)) past.push(m);
				if (m > 30 && known("tewa-ki-te") && knownNum(60 - m)) to.push(m);
			}
			// mostly five-minute steps, sometimes any minute
			var five = function (l) { return l.filter(function (x) { return x % 5 === 0; }); };
			if (past.length) kinds.push(five(past).length && Math.random() < 0.7 ? five(past) : past);
			if (to.length) kinds.push(five(to).length && Math.random() < 0.7 ? five(to) : to);
		}
		return kinds;
	}
	function knownHours() { var out = []; for (var h = 1; h <= 12; h++) if (knownNum(h)) out.push(h); return out; }
	function randomTime() {
		var hours = knownHours(), kinds = timeMinuteKinds();
		var m = pick(pick(kinds));
		var h12 = pick(m > 30 ? hours.filter(function (h) { return knownNum(h === 12 ? 1 : h + 1); }) : hours) || pick(hours);
		var pm = Math.random() < 0.5;
		var h = (h12 % 12) + (pm ? 12 : 0);
		return { h: h, m: m };
	}
	function knownParts() { return Object.keys(PART_IDS).filter(function (k) { return known(PART_IDS[k]); }); }

	var COLOUR_IDS = ["tae-whero", "tae-karaka", "tae-kōwhai", "tae-kākāriki", "tae-kikorangi", "tta-waiporoporo", "tae-parauri", "tae-pango", "tae-mā", "tae-māwhero"];
	// [picture, shape card, colour card, shape in English]
	var COLOUR_SHAPES = [];
	(function () {
		var circles = ["🔴", "🟠", "🟡", "🟢", "🔵", "🟣", "🟤", "⚫", "⚪"];
		var squares = ["🟥", "🟧", "🟨", "🟩", "🟦", "🟪", "🟫", "⬛", "⬜"];
		var hearts = ["❤️", "🧡", "💛", "💚", "💙", "💜", "🤎", "🖤", "🤍"];
		var cols = COLOUR_IDS.slice(0, 9);
		cols.forEach(function (c, i) {
			COLOUR_SHAPES.push([circles[i], "ahua-porowhita", c, "circle"]);
			COLOUR_SHAPES.push([squares[i], "ahua-tapawhā", c, "square"]);
			COLOUR_SHAPES.push([hearts[i], "tta-manawa", c, "heart"]);
		});
		COLOUR_SHAPES.push(["🔶", "ahua-taimana", "tae-karaka", "diamond"], ["🔷", "ahua-taimana", "tae-kikorangi", "diamond"],
			["🔺", "tta-tapatoru", "tae-whero", "triangle"], ["⭐", "tta-whetū", "tae-kōwhai", "star"]);
	})();

	// Words that work in "He ___ tēnei" / "E hia ngā ___": concrete things with a unique picture.
	var THING_TOPICS = { tinana: 1, kai: 1, wahi: 1, tta: 1, bits: 1, orig: 1, wild: 1, ahua: 1, whanau: 1, hua: 1, tuwahi: 1 };
	var NOT_THINGS = { "inu": 1, "pakipaki": 1, "hongi": 1, "iti": 1, "āhua": 1, "Aotearoa": 1, "waiporoporo": 1, "mangu": 1, "kōrero": 1,
		"tēnei": 1, "tēnā": 1, "tērā": 1, "runga": 1, "raro": 1, "roto": 1, "waho": 1, "mua": 1, "muri": 1, "waenganui": 1,
		"taha matau": 1, "taha mauī": 1 };
	function knownThings(noPeople) {
		return CARDS.filter(function (c) {
			return THING_TOPICS[c.topic] && c.picQuiz && !c.gen && !NOT_THINGS[c.mi] && c.mi.indexOf("?") === -1 &&
				!(noPeople && c.topic === "whanau") && known(c.id);
		});
	}
	var PEOPLE = [
		["whanau-tama", "tama", "tama", "boys"], ["whanau-tamaiti", "tamaiti", "tamariki", "children"],
		["whanau-pēpi", "pēpi", "pēpi", "babies"], ["whanau-kuia", "kuia", "kuia", "elderly women"],
		["whanau-koroua", "koroua", "koroua", "elderly men"], ["whanau-wahine", "wahine", "wāhine", "women"],
		["whanau-tāne", "tāne", "tāne", "men"], ["whanau-tangata", "tangata", "tāngata", "people"],
		["whanau-tamāhine", "tamāhine", "tamāhine", "daughters"], ["tangata-kaumātua", "kaumātua", "kaumātua", "elders"],
		["tangata-pākeke", "pākeke", "pākeke", "adults"], ["tangata-kōtiro", "kōtiro", "kōtiro", "girls"],
		["tangata-rangatahi", "rangatahi", "rangatahi", "teenagers"]];

	function firstGloss(en) { return en.split(" / ")[0]; }

	// Paku mihi lines: [card id, Māori with ___, English with ___]
	var INTRO_LINES = [
		["mihi2-nō-x-ōku-tūpuna", "Nō ___ ōku tūpuna.", "My ancestors are from ___."],
		["pepeha-nō-x-ahau", "Nō ___ ahau.", "I am from ___."],
		["mihi2-i-whānau-mai-au-i-x", "I whānau mai au i ___.", "I was born in ___."],
		["mihi2-i-tipu-ake-au-i-x", "I tipu ake au i ___.", "I grew up in ___."],
		["mihi2-kei-x-au-e-noho-ana", "Kei ___ au e noho ana.", "I live in ___."]];
	var PLACE_IDS = ["mihi2-whakatū", "mihi2-ōmaio", "mihi2-waimeha", "mihi2-waimārama", "orig-aotearoa"];

	// Describing words and things they sensibly describe (He [word] te/ngā [thing]).
	var DESCRIBE = {
		"tuahua-reka": ["kai-panana", "kai-āporo", "hua-rōpere", "hua-pītiti", "hua-merengi", "hua-tiere", "hua-kerepi", "orig-tiakarete", "kai-huka", "kai-kūmara", "orig-ārani"],
		"tuahua-kawa": ["hua-rēmana"],
		"tuahua-haunga": ["bits-tōkena", "bits-wharepaku", "kai-ika"],
		"tuahua-newanewa": ["wild-ngeru", "orig-hipi", "wild-rāpeti", "bits-moenga", "bits-hōpa", "wild-kurī"],
		"tuahua-ātaahua": ["tta-whetū", "wild-puāwai-kōwhai", "wild-puāwai-pōhutukawa", "wahi-maunga", "wahi-moana", "orig-tātahi"],
		"tuahua-nui": ["wahi-whare", "wahi-maunga", "wild-tohorā", "orig-kau", "orig-taraka", "bits-pahi", "tuahua-arewhana"],
		"ahua-iti": ["orig-pī", "hua-tiere", "wild-noke", "wild-pūpū-rangi", "orig-kī"],
		"tuahua-roa": ["orig-tuna", "wahi-awa", "tinana-makawe", "bits-tereina", "wild-noke"],
		"tuahua-teitei": ["wahi-maunga", "wild-ponga", "tuwahi-rākau"],
		"tuahua-taumaha": ["ahua-pouaka", "orig-taraka", "orig-kau", "bits-piana", "tuahua-arewhana"],
		"tuahua-koi": ["orig-naihi", "bits-pene-rākau", "wild-mangō"],
		"tuahua-hōhonu": ["wahi-moana", "wahi-awa", "wahi-roto"],
		"tuahua-māmā": ["bits-pepa"] };
	var NO_PLURAL = { "wahi-moana": 1, "wahi-awa": 1, "wahi-roto": 1, "kai-huka": 1, "orig-tiakarete": 1, "tinana-makawe": 1 };
	function describePairs() {
		var out = [];
		Object.keys(DESCRIBE).forEach(function (adj) {
			if (!CARD_BY_ID[adj] || !known(adj)) return;
			DESCRIBE[adj].forEach(function (n) { if (CARD_BY_ID[n] && known(n)) out.push([adj, n]); });
		});
		return out;
	}

	// Tūwahi: locative words and how they join to the place
	var LOCS = [
		["tuwahi-runga", "runga", "i", "on"], ["tuwahi-raro", "raro", "i", "under"], ["tuwahi-roto", "roto", "i", "inside"],
		["tuwahi-waho", "waho", "i", "outside"], ["tuwahi-mua", "mua", "i", "in front of"], ["tuwahi-muri", "muri", "i", "behind"],
		["tuwahi-taha-matau", "te taha matau", "o", "to the right of"], ["tuwahi-taha-mauī", "te taha mauī", "o", "to the left of"]];
	var WHERE_THINGS = ["wild-ngeru", "wild-kurī", "orig-pukapuka", "orig-pene", "bits-kapu", "tuwahi-pōro", "kai-āporo", "kai-hēki", "orig-pōtae", "tuwahi-manu", "orig-paihikara"];
	var WHERE_PLACES = ["orig-tūru", "bits-tēpu", "ahua-pouaka", "tuwahi-pēke", "bits-moenga", "bits-hōpa", "tuwahi-kāpata", "tuwahi-rūma", "wahi-whare", "tuwahi-rākau"];
	// only pair each place word with places where it makes sense
	var LOC_PLACES = {
		"tuwahi-runga": ["orig-tūru", "bits-tēpu", "bits-moenga", "bits-hōpa", "ahua-pouaka", "tuwahi-rākau"],
		"tuwahi-raro": ["orig-tūru", "bits-tēpu", "bits-moenga", "tuwahi-rākau", "bits-hōpa"],
		"tuwahi-roto": ["ahua-pouaka", "tuwahi-pēke", "tuwahi-kāpata", "tuwahi-rūma", "wahi-whare"],
		"tuwahi-waho": ["tuwahi-rūma", "wahi-whare"],
		"tuwahi-mua": ["wahi-whare", "orig-tūru", "bits-tēpu", "tuwahi-rākau", "bits-hōpa", "ahua-pouaka"],
		"tuwahi-muri": ["wahi-whare", "orig-tūru", "bits-tēpu", "tuwahi-rākau", "bits-hōpa", "ahua-pouaka"],
		"tuwahi-taha-matau": ["orig-tūru", "bits-tēpu", "ahua-pouaka", "bits-moenga", "bits-hōpa", "wahi-whare"],
		"tuwahi-taha-mauī": ["orig-tūru", "bits-tēpu", "ahua-pouaka", "bits-moenga", "bits-hōpa", "wahi-whare"] };
	function locOptions() {
		return LOCS.filter(function (l) { return known(l[0]) && knownIds(LOC_PLACES[l[0]]).length; });
	}
	function knownIds(ids) { return ids.filter(function (id) { return CARD_BY_ID[id] && known(id); }); }

	// ---- whānau, possessives, about me, pronouns ----
	var NAMES_F = ["Mere", "Aroha", "Kiri", "Ana", "Hana", "Ripeka"];
	var NAMES_M = ["Hone", "Wiremu", "Rangi", "Tamati", "Pita", "Mikaere"];
	// whānau intro relations: [card that teaches it, people count, Māori tail, English tail, picture]
	var WHANAU_REL = [
		["whanau3-ko-x-tōku-matua-whaea", 1, "tōku matua", "my father", "👨"],
		["whanau3-ko-x-tōku-matua-whaea", 1, "tōku whaea", "my mother", "👩"],
		["whanau3-ko-x-tāku-tamaiti", 1, "tāku tamaiti", "my child", "🧒"],
		["whanau3-ko-x-rāua-ko-x-ōku-mātua", 2, "ōku mātua", "my parents", "👩👨"],
		["whanau3-ko-x-rāua-ko-x-āku-tamariki", 2, "āku tamariki", "my children", "🧒🧒"],
		["whanau3-ko-x-ko-x-rātou-ko-x-āku-tamariki", 3, "āku tamariki", "my children", "🧒🧒🧒"],
		["whanau3-ko-x-ko-x-rātou-ko-x-āku-mokopuna", 3, "āku mokopuna", "my grandchildren", "👶👶👶"]];
	function swapAO(tail) {
		var map = { "tōku": "tāku", "tāku": "tōku", "ōku": "āku", "āku": "ōku" };
		return tail.replace(/^(tōku|tāku|ōku|āku) /, function (m, w) { return map[w] + " "; });
	}
	function nameList(names, n) {
		if (n === 1) return "Ko " + names[0];
		if (n === 2) return "Ko " + names[0] + " rāua ko " + names[1];
		return "Ko " + names[0] + ", ko " + names[1] + " rātou ko " + names[2];
	}

	// Possessives: only nouns whose a/o category follows clear rules
	var O_NOUNS = ["orig-pōtae", "bits-kaka", "bits-tarau", "bits-tōkena", "orig-tīhāte", "pupuri-mōwhiti", "wahi-whare", "orig-paihikara", "orig-motukā", "wild-waka", "orig-kutarere"];
	var A_NOUNS = ["orig-pene", "bits-pene-rākau", "orig-pukapuka", "kai-āporo", "kai-panana", "hua-rōpere", "orig-tiakarete", "wild-kurī", "wild-ngeru", "bits-kapu", "bits-kitā", "orig-whutupōro", "tuwahi-pōro"];

	// Ā me Ō: possessive categories (kupu.maori.nz, learn.maori.nz, Te Whanake)
	var AO_CATS = {
		hangarau: { side: "ā", mi: "Hangarau", short: "man-made objects & technology" },
		kai: { side: "ā", mi: "Kai", short: "food & drink (not drinking water)" },
		tautetanga: { side: "ā", mi: "Tautetanga", short: "those in your care" },
		mahi: { side: "ā", mi: "Mahi", short: "actions & work" },
		whakaruruhau: { side: "ō", mi: "Whakaruruhau", short: "shelter: houses, buildings, beds" },
		waka: { side: "ō", mi: "Waka", short: "transport" },
		whakarakei: { side: "ō", mi: "Whakarākei", short: "adornment: clothes, jewellery" },
		whakaahua: { side: "ō", mi: "Whakaahua", short: "thoughts, feelings, name, qualities" },
		wahanga: { side: "ō", mi: "Wāhanga", short: "parts of a whole (e.g. body parts)" },
		wahi: { side: "ō", mi: "Wāhi", short: "places & land" },
		whanaunga: { side: "ō", mi: "Whanaunga", short: "relatives your generation & above, friends" },
		whakaora: { side: "ō", mi: "Whakaora", short: "healing & wellbeing (drinking water)" },
	};
	var AO_CARD = { hangarau: "ao-hangarau", kai: "ao-kai", tautetanga: "ao-tautetanga", mahi: "ao-mahi", whakaruruhau: "ao-whakaruruhau", waka: "ao-waka",
		whakarakei: "ao-whakarākei", whakaahua: "ao-whakaahua", wahanga: "ao-wāhanga", wahi: "ao-wāhi", whanaunga: "ao-whanaunga", whakaora: "ao-whakaora" };
	// [word, English, picture, category, more than one?, why (optional)]
	var AO_ITEMS = [
		["pene", "pen", "🖊️", "hangarau", false, "A pen is a small man-made object."],
		["kapu", "mug", "☕", "hangarau"], ["naihi", "knife", "🔪", "hangarau"], ["moni", "money", "💰", "hangarau"],
		["rorohiko", "computer", "💻", "hangarau"], ["pukapuka", "book", "📖", "hangarau"], ["waea", "phone", "📱", "hangarau"],
		["kai", "food", "🍲", "kai"], ["āporo", "apple", "🍎", "kai"], ["panana", "banana", "🍌", "kai"],
		["tamaiti", "child", "🧒", "tautetanga", false, "Children are a younger generation, in your care."],
		["tamariki", "children", "🧒🧒", "tautetanga", true, "Children are a younger generation, in your care."],
		["mokopuna", "grandchild", "👶", "tautetanga", false, "Grandchildren are a younger generation."],
		["kurī", "dog (pet)", "🐕", "tautetanga", false, "Pets are in your care."], ["ngeru", "cat (pet)", "🐈", "tautetanga", false, "Pets are in your care."],
		["mahi", "work", "🛠️", "mahi"],
		["whare", "house", "🏠", "whakaruruhau"], ["moenga", "bed", "🛏️", "whakaruruhau", false, "A bed holds your body — like shelter, it goes with ō."], ["kura", "school", "🏫", "whakaruruhau"],
		["motukā", "car", "🚗", "waka", false, "A car is a form of transport."], ["pahi", "bus", "🚌", "waka"], ["paihikara", "bike", "🚲", "waka"],
		["pōtae", "hat", "🧢", "whakarakei"], ["tīhāte", "t-shirt", "👕", "whakarakei"], ["tōkena", "socks", "🧦", "whakarakei", true], ["hū", "shoes", "👟", "whakarakei", true],
		["ingoa", "name", "🏷️", "whakaahua"], ["whakaaro", "thoughts", "💭", "whakaahua", true], ["reo", "voice / language", "🗣️", "whakaahua"],
		["ringa", "hand", "✋", "wahanga", false, "Your hand is part of you."], ["waewae", "foot", "🦶", "wahanga"], ["karu", "eyes", "👀", "wahanga", true], ["makawe", "hair", "💇", "wahanga", true],
		["whenua", "land", "🏞️", "wahi"], ["marae", "marae", "🏘️", "wahi"],
		["māmā", "mum", "👩", "whanaunga", false, "Parents are a generation above you."], ["pāpā", "dad", "👨", "whanaunga", false, "Parents are a generation above you."],
		["mātua", "parents", "👩👨", "whanaunga", true, "Parents are a generation above you."],
		["tuakana", "older sibling (same gender)", "🧑", "whanaunga", false, "Siblings are your own generation."], ["hoa", "friend", "🤝", "whanaunga"],
		["tūpuna", "ancestors", "👵👴", "whanaunga", true, "Ancestors are generations above you."],
		["wai", "drinking water", "💧", "whakaora", false, "Drinking water is the exception: food and drink are ā, but water is ō."],
	];
	// The same thing can go either way: the relationship decides (learn.maori.nz)
	var AO_EITHER = [
		["hōiho", "horse (the one I ride)", "🐎", "waka", false, "A horse you ride is transport. (A pet horse would be tāku hōiho.)"],
		["hōiho", "horse (my pet)", "🐎", "tautetanga", false, "A pet is in your care. (A horse you ride would be tōku hōiho.)"],
		["tūru", "chair (the one I sit on)", "🪑", "sit", false, "You sit on it, so it holds your body. (A chair you made would be tāku tūru.)"],
		["tūru", "chair (one I made)", "🪑", "hangarau", false, "You made it, so it's your man-made object. (A chair you sit on would be tōku tūru.)"],
	];
	function aoSide(cat) { return cat === "sit" ? "ō" : AO_CATS[cat].side; }
	function aoWord(side, many) { return side === "ā" ? (many ? "āku" : "tāku") : (many ? "ōku" : "tōku"); }
	function aoCatLabel(cat) { return cat === "sit" ? "ō · something you sit on (holds your body)" : AO_CATS[cat].side + " · " + AO_CATS[cat].mi + " — " + AO_CATS[cat].short; }
	function aoGuide() {
		var col = function (side) {
			return Object.keys(AO_CATS).filter(function (k) { return AO_CATS[k].side === side; })
				.map(function (k) { return "<li><b>" + AO_CATS[k].mi + "</b> <span class=\"muted\">" + esc(AO_CATS[k].short) + "</span></li>"; }).join("");
		};
		return '<div class="ao-guide"><div><h3>ā · <span class="muted small">He Kura Te Mokopuna</span></h3><ul>' + col("ā") + "</ul>" +
			'<p class="small">tāku (one) · āku (many)</p></div>' +
			'<div><h3>ō · <span class="muted small">ngā kawekawe o te wheke 🐙</span></h3><ul>' + col("ō") + "</ul>" +
			'<p class="small">tōku (one) · ōku (many)</p></div>' +
			'<p class="small ao-either"><b>Same thing, either way</b> — it depends on the relationship: <b>tōku tūru</b> (a chair I sit on) · <b>tāku tūru</b> (a chair I made); <b>tōku hōiho</b> (a horse I ride) · <b>tāku hōiho</b> (my pet horse).</p>' +
			'<p class="muted small ao-src">Sources: kupu.maori.nz, learn.maori.nz, Te Whanake.</p></div>';
	}

	// Tūpou scenes: speaker 🗣️, listener 👂, others 🧍
	var PRONOUNS = [
		["tupou-ahau", "ahau", "🗣️", "me"], ["tupou-koe", "koe", "👂", "you (1)"], ["tupou-ia", "ia", "🧍", "him / her"],
		["tupou-māua", "māua", "🗣️🧍", "me + someone else"], ["tupou-tāua", "tāua", "🗣️👂", "me + you"],
		["tupou-kōrua", "kōrua", "👂👂", "you (2)"], ["tupou-rāua", "rāua", "🧍🧍", "them (2)"],
		["tupou-mātou", "mātou", "🗣️🧍🧍", "me + others, not you"], ["tupou-tātou", "tātou", "🗣️👂🧍", "me + you + others"],
		["tupou-koutou", "koutou", "👂👂👂", "you (3+)"], ["tupou-rātou", "rātou", "🧍🧍🧍", "them (3+)"]];

	// Pronoun scenes: everyone in the conversation, with a box around the
	// people the word refers to. me = the speaker, you = the person spoken to.
	var PRONOUN_SCENES = {
		ahau: { inn: ["me"], out: ["you"], say: "Just me (the one speaking)" },
		koe: { inn: ["you"], out: ["me"], say: "Just you (the one I'm talking to)" },
		ia: { inn: ["other"], out: ["me", "you"], say: "One other person (not me, not you)" },
		"māua": { inn: ["me", "other"], out: ["you"], say: "2: me and one other, but not you" },
		"tāua": { inn: ["me", "you"], out: ["other"], say: "2: me and you" },
		"kōrua": { inn: ["you", "you"], out: ["me"], say: "2: the two of you I'm talking to" },
		"rāua": { inn: ["other", "other"], out: ["me", "you"], say: "2 others (not me, not you)" },
		"mātou": { inn: ["me", "other", "other"], out: ["you"], say: "3 or more: me and others, but not you" },
		"tātou": { inn: ["me", "you", "other"], out: [], say: "3 or more: me, you and others" },
		koutou: { inn: ["you", "you", "you"], out: ["me"], say: "3 or more: all of you I'm talking to" },
		"rātou": { inn: ["other", "other", "other"], out: ["me", "you"], say: "3 or more others (not me, not you)" },
	};
	var PR_ROLE = { me: ["🗣️", "me"], you: ["🧑", "you"], other: ["🧍", "other"] };
	function pronounScene(sc) {
		var person = function (r) { return '<span class="pr-person"><span class="pr-icon">' + PR_ROLE[r][0] + '</span><span class="pr-label">' + PR_ROLE[r][1] + "</span></span>"; };
		return '<div class="pr-scene" role="img" aria-label="' + esc(sc.say) + '">' +
			'<div class="pr-box">' + sc.inn.map(person).join("") + "</div>" +
			(sc.out.length ? '<div class="pr-out">' + sc.out.map(person).join("") + "</div>" : "") + "</div>" +
			'<div class="pr-key">🗣️ me = speaking · 🧑 you = being spoken to · 🧍 someone else</div>';
	}

	// Tohutohu: [card, Māori, English, needs a place (ki te) / person (ki a) / nothing]
	var COMMANDS = [
		["tohutohu-tikina", "Tikina", "Fetch", ""], ["tohutohu-hurihia", "Hurihia", "Turn", ""],
		["tohutohu-homai", "Homai", "Give me", ""], ["tohutohu-hoatu", "Hoatu", "Give", "person"],
		["tohutohu-waiho", "Waiho", "Leave", "place"], ["tohutohu-meatia", "Meatia", "Put", "place"],
		["tohutohu-whakahokia", "Whakahokia", "Return", "place"]];
	// things you'd be told to move, and where each kind sensibly goes
	var CMD_THINGS = {
		kitchen: { things: ["bits-kapu", "tohutohu-pereti", "tohutohu-pune", "tohutohu-tīrou", "orig-naihi", "bits-kōhua"], places: ["tohutohu-pae", "bits-tēpu"] },
		clothes: { things: ["tohutohu-kākahu", "orig-pōtae", "bits-tōkena"], places: ["bits-moenga", "tuwahi-rūma"] },
		desk: { things: ["orig-pene", "orig-pukapuka"], places: ["bits-tēpu", "tuwahi-rūma"] },
		lid: { things: ["tohutohu-taupoki"], places: ["bits-kōhua"] } };
	var CMD_PEOPLE = ["Māmā", "Pāpā", "Hōne", "Mere", "Aroha", "Wiremu"];
	function enPlural(en) { var g = firstGloss(en); return /s$/.test(g) ? g : g === "knife" ? "knives" : g + "s"; }
	function enIn(placeId) { return placeId === "tuwahi-rūma" ? "in" : placeId === "tohutohu-pae" || placeId === "bits-tēpu" || placeId === "bits-moenga" || placeId === "bits-kōhua" ? "on" : "to"; }

	// Profile foods / likes: known a-category food or activity things
	var LIKES = ["kai-panana", "kai-āporo", "orig-tiakarete", "hua-rōpere", "orig-whutupōro", "orig-pukapuka", "bits-kitā", "kai-ika", "kai-kūmara"];
	function feelings() { return CARDS.filter(function (c) { return c.topic === "kare" && c.pic && known(c.id); }); }
	var SWATCHES = { "tae-whero": "🟥", "tae-karaka": "🟧", "tae-kōwhai": "🟨", "tae-kākāriki": "🟩", "tae-kikorangi": "🟦",
		"tta-waiporoporo": "🟪", "tae-parauri": "🟫", "tae-pango": "⬛", "tae-mā": "⬜" };
	var SWATCH_IDS = Object.keys(SWATCHES);
	// Tēnei / tēnā / tērā are about whose reach a thing is in, not distance in
	// metres: near me (the speaker), near you (the listener), or away from both.
	var DEMS = [
		{ pos: "me", w: "tēnei", pl: "ēnei", cue: "near me — I'm the one speaking", en: "this", enPl: "these", where: "near me" },
		{ pos: "you", w: "tēnā", pl: "ēnā", cue: "near you — the person I'm talking to", en: "that", enPl: "those", where: "near you" },
		{ pos: "far", w: "tērā", pl: "ērā", cue: "over there — away from both of us", en: "that", enPl: "those", where: "over there" }];
	// A little scene: me and you, each with a circle for what's in reach, and
	// the thing placed in my reach, your reach, or far from both.
	function demScene(pos, pic, many, labels) {
		var item = function (p) {
			if (labels) return '<span class="ds-item">' + pic + '<b class="ds-word">' + labels[p] + "</b></span>";
			return p === pos ? '<span class="ds-item">' + (many ? pic + pic : pic) + "</span>" : "";
		};
		return '<div class="dem-scene' + (labels ? " guide" : "") + '" role="img" aria-label="' + (labels ? "tēnei near me, tēnā near you, tērā far from both" : "The thing is " + (pos === "me" ? "near me, the speaker" : pos === "you" ? "near you, the listener" : "far from both of us")) + '">' +
			'<div class="ds-zone ds-me' + (!labels && pos === "me" ? " on" : "") + '"><span class="ds-person">🗣️</span><span class="ds-who">me</span>' + item("me") + "</div>" +
			'<div class="ds-zone ds-you' + (!labels && pos === "you" ? " on" : "") + '"><span class="ds-person">🧑</span><span class="ds-who">you</span>' + item("you") + "</div>" +
			'<div class="ds-far' + (!labels && pos === "far" ? " on" : "") + '">' + item("far") + '<span class="ds-who">over there</span></div></div>';
	}
	function demGuide() {
		return '<div class="dem-guide">' + demScene(null, "🍎", false, { me: "tēnei", you: "tēnā", far: "tērā" }) +
			'<p class="muted small">It\'s about <b>whose reach</b> it\'s in, not exact distance. In my reach (I\'m speaking) → <b>tēnei</b>. In your reach (you\'re listening) → <b>tēnā</b>. In neither → <b>tērā</b>. More than one: drop the t — <b>ēnei, ēnā, ērā</b>.</p></div>';
	}
	function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
	function words(sentence) { return sentence.replace(/[.?!]$/, "").split(" "); }

	// Counting: 1 → Kotahi te …, 2–9 → E/Toko + number ngā …, 10+ → Tekau (mā …) ngā …
	function countAnswer(n, sg, pl, people) {
		if (n === 1) return "Kotahi te " + sg + ".";
		if (n >= 10) return cap(NUM_WORDS[n]) + " ngā " + pl + ".";
		return (people ? "Toko" + NUM_WORDS[n] : "E " + NUM_WORDS[n]) + " ngā " + pl + ".";
	}

	function genAvailable(card) {
		var nums = knownNumbers().length;
		switch (card.gen) {
			case "whatIsThis": return { ok: knownThings().length >= 4, need: "Learn 4 words with pictures (e.g. in Kupu) first." };
			case "colourOfShape":
				var colours = COLOUR_IDS.filter(known).length;
				var shapes = COLOUR_SHAPES.some(function (x) { return known(x[1]) && known(x[2]); });
				return { ok: colours >= 3 && shapes, need: "Learn 3 colours and a shape (porowhita, tapawhā, manawa…) first." };
			case "eHia": return { ok: nums >= 3 && knownThings(true).length >= 2, need: "Learn 3 numbers and a few objects first." };
			case "feeling": return { ok: feelings().length >= 3, need: "Learn 3 Kare-ā-roto (feelings) words first." };
			case "demonstrative": return { ok: knownThings(true).length >= 3, need: "Learn 3 words with pictures (e.g. fruit) first." };
			case "demoWhich": return { ok: ["hua-tēnei", "hua-tēnā", "hua-tērā"].every(known) && knownThings(true).length >= 1, need: "Learn tēnei, tēnā and tērā first." };
			case "list": return { ok: knownThings(true).length >= 6, need: "Learn 6 words with pictures (e.g. fruit) first." };
			case "coloursOf":
				return { ok: SWATCH_IDS.filter(known).length >= 3 && knownThings(true).length >= 2, need: "Learn 3 colours and 2 objects first." };
			case "intro":
				return { ok: INTRO_LINES.filter(function (l) { return known(l[0]); }).length >= 2 && knownIds(PLACE_IDS).length >= 2,
					need: "Learn 2 paku mihi lines and 2 place names first." };
			case "describe":
				return { ok: describePairs().length >= 2, need: "Learn some describing words and things they describe (e.g. reka + fruit) first." };
			case "where":
				return { ok: locOptions().length >= 2 && knownIds(WHERE_THINGS).length >= 1 && knownIds(WHERE_PLACES).length >= 2,
					need: "Learn 2 place words (runga, raro…), a thing and 2 places (tūru, tēpu…) first." };
			case "whanauIntro":
				return { ok: WHANAU_REL.filter(function (r) { return known(r[0]); }).length >= 2, need: "Learn 2 of the whānau lines first." };
			case "possess":
				return { ok: ["pupuri-tāku", "pupuri-āku", "pupuri-tōku", "pupuri-ōku"].every(known) && knownIds(O_NOUNS).length >= 1 && knownIds(A_NOUNS).length >= 1,
					need: "Learn tāku, āku, tōku, ōku and a few things (clothes, food…) first." };
			case "age":
				return { ok: knownNumbers().filter(function (n) { return n > 1; }).length >= 3 && known("moku-e-x-ōku-tau"), need: "Learn 3 numbers and “E ___ ōku tau” first." };
			case "profile":
				return { ok: knownNumbers().filter(function (n) { return n > 1; }).length >= 3 && SWATCH_IDS.filter(known).length >= 2 && knownIds(PLACE_IDS).length >= 2 && knownIds(LIKES).length >= 2,
					need: "Learn some numbers, 2 colours, 2 place names (from the greetings topic) and 2 foods first." };
			case "pronoun":
				return { ok: PRONOUNS.filter(function (x) { return known(x[0]); }).length >= 4, need: "Learn 4 of the pronouns first." };
			case "command":
				var cmdThings = [].concat.apply([], Object.keys(CMD_THINGS).map(function (k) { return knownIds(CMD_THINGS[k].things); }));
				return { ok: COMMANDS.filter(function (c) { return known(c[0]); }).length >= 3 && cmdThings.length >= 2 && known("hua-te") && known("hua-ngā"),
					need: "Learn 3 commands, te and ngā, and 2 things (kapu, pereti…) first." };
			case "bigNumber":
				return { ok: TENS_IDS.slice(2).filter(known).length >= 2 && knownNumbers().filter(function (n) { return n < 10; }).length >= 4,
					need: "Learn two of rua tekau / toru tekau / whā tekau / rima tekau, and the numbers 1–9, first." };
			case "time":
			case "timeRead":
				return { ok: known("tewa-karaka") && knownHours().length >= 3 && timeMinuteKinds().length >= 1,
					need: "Learn karaka (o'clock) and a few numbers 1–12 first." };
			case "aoWhich": return { ok: true, need: "" };
			case "aoCategory":
				return { ok: Object.keys(AO_CARD).filter(function (k) { return known(AO_CARD[k]); }).length >= 4, need: "Learn 4 of the categories (Hangarau, Kai, Whakaruruhau, Waka…) first." };
			case "tokohia":
				var ppl = PEOPLE.filter(function (x) { return known(x[0]); }).length;
				return { ok: nums >= 3 && ppl >= 2, need: "Learn 3 numbers and 2 people words (Te Whānau) first." };
		}
		return { ok: false, need: "" };
	}

	function optionSet(correct, wrongs) {
		var opts = [correct];
		shuffle(wrongs).forEach(function (w) { if (opts.length < 4 && opts.indexOf(w) === -1) opts.push(w); });
		return shuffle(opts);
	}
	function tileSet(correct, wrongs) {
		var t = words(correct);
		// one distractor tile, taken from a wrong answer, that isn't in the right sentence
		var extra = null;
		shuffle(wrongs.slice()).some(function (w) {
			return words(w).some(function (x) { if (t.indexOf(x) === -1) { extra = x; return true; } return false; });
		});
		return extra ? t.concat([extra]) : t;
	}

	function generate(card) {
		if (!genAvailable(card).ok) return null;
		var q = null;
		if (card.gen === "whatIsThis") {
			var things = knownThings(), c = pick(things);
			var ans = "He " + c.mi + " tēnei.";
			var wrong = shuffle(things.filter(function (x) { return x.id !== c.id && x.en !== c.en; })).slice(0, 5).map(function (x) { return "He " + x.mi + " tēnei."; });
			wrong.push("He tēnei " + c.mi + ".");
			q = { visual: c.pic, ask: "He aha tēnei?", answer: ans, wrong: wrong, en: "What is this? This is: " + firstGloss(c.en) + "." };
		} else if (card.gen === "colourOfShape") {
			var combos = COLOUR_SHAPES.filter(function (x) { return known(x[1]) && known(x[2]); });
			var x = pick(combos), shape = CARD_BY_ID[x[1]], colour = CARD_BY_ID[x[2]];
			var ansC = "He " + colour.mi + " te tae o te " + shape.mi + ".";
			var others = shuffle(COLOUR_IDS.filter(function (id) { return id !== x[2]; }))
				.sort(function (a, b) { return (known(b) ? 1 : 0) - (known(a) ? 1 : 0); }).slice(0, 4)
				.map(function (id) { return "He " + CARD_BY_ID[id].mi + " te tae o te " + shape.mi + "."; });
			others.push("He " + shape.mi + " te tae o te " + colour.mi + ".");
			q = { visual: x[0], ask: "He aha te tae o te " + shape.mi + "?", answer: ansC, wrong: others,
				en: "What colour is the " + x[3] + "? The " + x[3] + " is " + firstGloss(colour.en) + "." };
		} else if (card.gen === "eHia" || card.gen === "tokohia") {
			var people = card.gen === "tokohia";
			var nums = knownNumbers(), n = pick(nums);
			var sg, pl, pic, enNoun;
			if (people) {
				var who = pick(PEOPLE.filter(function (p) { return known(p[0]); }));
				sg = who[1]; pl = who[2]; pic = CARD_BY_ID[who[0]].pic; enNoun = who[3];
			} else {
				var th = pick(knownThings(true));
				sg = pl = th.mi; pic = th.pic; enNoun = firstGloss(th.en);
			}
			var ansN = countAnswer(n, sg, pl, people);
			var wrongN = [];
			// other numbers…
			var near = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].filter(function (m) { return m !== n && Math.abs(m - n) <= (n > 10 ? 4 : 9); });
			shuffle(near).slice(0, 3).forEach(function (m) { wrongN.push(countAnswer(m, sg, pl, people)); });
			if (n > 10) wrongN.unshift("E " + NUM_WORDS[n] + " ngā " + pl + ".", (people ? "Toko" : "E ") + NUM_WORDS[n - 10] + " ngā " + pl + ".");
			// …and the classic mix-up: the other counter (E rua for people, Toko- for things)
			if (n >= 2 && n <= 9) wrongN.unshift(countAnswer(n, sg, pl, !people));
			var visual = n <= 10 ? new Array(n + 1).join(pic) : pic + pic + pic + " … × " + n;
			q = { visual: visual, many: true, ask: (people ? "Tokohia" : "E hia") + " ngā " + pl + "?", answer: ansN, wrong: wrongN,
				en: "How many " + (people ? enNoun : "(" + enNoun + ")") + "? " + (n === 1 ? "There is one." : "There are " + NUM_EN[n] + ".") };
		}
		if (card.gen === "feeling") {
			var fs = feelings(), f = pick(fs);
			var wrongF = shuffle(fs.filter(function (x) { return x.id !== f.id; })).slice(0, 4).map(function (x) { return "Kei te " + x.mi + " ahau."; });
			wrongF.push("Kei te ahau " + f.mi + ".", "Kei " + f.mi + " te ahau.");
			q = { visual: f.pic, cue: "(" + firstGloss(f.en) + ")", ask: "Kei te pēhea koe?", answer: "Kei te " + f.mi + " ahau.", wrong: wrongF, en: "How are you? I am " + firstGloss(f.en) + "." };
		} else if (card.gen === "demonstrative") {
			var thingsD = knownThings(true), td = pick(thingsD), dem = pick(DEMS), plural = Math.random() < 0.4;
			var w = plural ? dem.pl : dem.w;
			var ansD = "He " + td.mi + " " + w + ".";
			var wrongD = [];
			DEMS.forEach(function (d) { var x = plural ? d.pl : d.w; if (x !== w) wrongD.push("He " + td.mi + " " + x + "."); });
			wrongD.push("He " + td.mi + " " + (plural ? dem.w : dem.pl) + ".");
			shuffle(thingsD.filter(function (x) { return x.id !== td.id && x.en !== td.en; })).slice(0, 2).forEach(function (x) { wrongD.push("He " + x.mi + " " + w + "."); });
			q = { visual: demScene(dem.pos, td.pic, plural), cue: dem.cue + (plural ? " · more than one" : ""),
				ask: "He aha " + w + "?", answer: ansD, wrong: wrongD,
				en: "What " + (plural ? "are " + dem.enPl : "is " + dem.en) + " (" + dem.where + ")? " + cap(plural ? dem.enPl + " are: " : dem.en + " is: ") + firstGloss(td.en) + "." };
		} else if (card.gen === "demoWhich") {
			// Just the idea: which word fits where the thing is?
			var tw = pick(knownThings(true)), dw = pick(DEMS), many2 = known("hua-ēnei") && Math.random() < 0.35;
			var ansW = many2 ? dw.pl : dw.w;
			var wrongW = DEMS.filter(function (d) { return d !== dw; }).map(function (d) { return many2 ? d.pl : d.w; });
			wrongW.push(many2 ? dw.w : dw.pl);
			q = { visual: demScene(dw.pos, tw.pic, many2), cue: dw.cue + (many2 ? " · more than one" : ""), ask: "Which word?", answer: ansW, wrong: wrongW, mcOnly: true,
				en: ansW + " = " + (many2 ? dw.enPl : dw.en) + " (" + dw.cue + ")." };
		} else if (card.gen === "list") {
			var pool = shuffle(knownThings(true).filter(function (x, i, arr) { return arr.findIndex(function (y) { return y.en === x.en; }) === i; }));
			var k = Math.min(pool.length - 3, Math.random() < 0.5 ? 3 : 4), items = pool.slice(0, k);
			var lastMany = Math.random() < 0.5;
			var head = items.slice(0, -1).map(function (x) { return "he " + x.mi; });
			var last = items[k - 1];
			var build = function (heads, art, lastWord) { var t = heads.join(", ") + " me " + art + " " + lastWord + "."; return cap(t); };
			var ansL = build(head, lastMany ? "ngā" : "te", last.mi);
			// wrong options are genuinely wrong: the te/ngā flipped for the last item, or a thing that isn't in the picture
			var wrongL = [build(head, lastMany ? "te" : "ngā", last.mi)];
			var others = pool.slice(k);
			if (others.length) {
				wrongL.push(build(head, lastMany ? "ngā" : "te", others[0].mi));
				var swapIdx = Math.floor(Math.random() * (k - 1));
				wrongL.push(build(head.map(function (h, i) { return i === swapIdx ? "he " + (others[1] || others[0]).mi : h; }), lastMany ? "ngā" : "te", last.mi));
				if (others[2]) wrongL.push(build(head.map(function (h, i) { return i === (swapIdx + 1) % (k - 1) ? "he " + others[2].mi : h; }), lastMany ? "te" : "ngā", last.mi));
			}
			var vis = items.map(function (x, i) { var many = i === k - 1 ? lastMany : Math.random() < 0.4; return '<span class="grp">' + (many ? x.pic + x.pic : x.pic) + "</span>"; }).join("");
			var enL = items.slice(0, -1).map(function (x) { return firstGloss(x.en); }).join(", ") + " and " + (lastMany ? "the " + firstGloss(last.en) + " (more than one)" : "the " + firstGloss(last.en));
			q = { visual: vis, many: true, ask: "Name them all", answer: ansL, wrong: wrongL, en: enL + "." };
		} else if (card.gen === "coloursOf") {
			var objs = knownThings(true), ob = pick(objs);
			var cols = shuffle(SWATCH_IDS.filter(known)), c1 = CARD_BY_ID[cols[0]], c2 = CARD_BY_ID[cols[1]];
			var tail = " ngā tae o te " + ob.mi + ".";
			var ansM = "He " + c1.mi + ", he " + c2.mi + tail;
			var spare = shuffle(SWATCH_IDS.filter(function (id) { return id !== cols[0] && id !== cols[1]; })).map(function (id) { return CARD_BY_ID[id].mi; });
			var wrongM = ["He " + spare[0] + ", he " + c2.mi + tail, "He " + c1.mi + ", he " + spare[1] + tail,
				"He " + c1.mi + ", he " + c2.mi + " te tae o te " + ob.mi + ".", "He " + c1.mi + " " + c2.mi + tail];
			q = { visual: ob.pic + "  " + SWATCHES[cols[0]] + SWATCHES[cols[1]], ask: "He aha ngā tae o te " + ob.mi + "?", answer: ansM, wrong: wrongM,
				en: "What are the colours of the " + firstGloss(ob.en) + "? " + cap(firstGloss(c1.en)) + " and " + firstGloss(c2.en) + "." };
		}
		if (card.gen === "intro") {
			var lines = INTRO_LINES.filter(function (l) { return known(l[0]); });
			var places = knownIds(PLACE_IDS).map(function (id) { return CARD_BY_ID[id]; });
			var line = pick(lines), place = pick(places);
			var fill = function (tpl, pl) { return tpl.replace("___", pl.mi); };
			var placeEn = place.mi === "Aotearoa" ? "Aotearoa" : place.mi + " (" + place.en + ")";
			var wrongI = INTRO_LINES.filter(function (l) { return l !== line; }).map(function (l) { return fill(l[1], place); });
			places.filter(function (p2) { return p2.id !== place.id; }).forEach(function (p2) { wrongI.push(fill(line[1], p2)); });
			q = { visual: "📍", ask: line[2].replace("___", placeEn), answer: fill(line[1], place), wrong: wrongI,
				en: line[2].replace("___", placeEn) };
		} else if (card.gen === "describe") {
			var pr = pick(describePairs()), adj = CARD_BY_ID[pr[0]], noun = CARD_BY_ID[pr[1]];
			var many = !NO_PLURAL[noun.id] && Math.random() < 0.45;
			var art = many ? "ngā" : "te";
			var ansDs = "He " + adj.mi + " " + art + " " + noun.mi + ".";
			var otherAdj = shuffle(Object.keys(DESCRIBE).filter(function (a) { return a !== adj.id && CARD_BY_ID[a] && DESCRIBE[a].indexOf(noun.id) === -1; }))
				.sort(function (a, b) { return (known(b) ? 1 : 0) - (known(a) ? 1 : 0); });
			var wrongDs = ["He " + adj.mi + " " + (many ? "te" : "ngā") + " " + noun.mi + ".", "He " + noun.mi + " " + art + " " + adj.mi + "."];
			otherAdj.slice(0, 3).forEach(function (a) { wrongDs.push("He " + CARD_BY_ID[a].mi + " " + art + " " + noun.mi + "."); });
			var pic = noun.pic || "";
			q = { visual: many ? pic + pic + (Math.random() < 0.5 ? pic : "") : pic, many: many, cue: firstGloss(adj.en) + (many ? " · more than one" : ""),
				ask: "Describe " + (many ? "them" : "it") + " in te reo", answer: ansDs, wrong: wrongDs,
				en: (many ? "The " + firstGloss(noun.en) + " (more than one) are " : "The " + firstGloss(noun.en) + " is ") + firstGloss(adj.en) + "." };
		} else if (card.gen === "where") {
			var loc = pick(locOptions());
			var thing = CARD_BY_ID[pick(knownIds(WHERE_THINGS))];
			var placesW = knownIds(LOC_PLACES[loc[0]]), plc = CARD_BY_ID[pick(placesW)];
			var sayW = function (l, place, th) { return "Kei " + l[1] + " " + l[2] + " te " + place.mi + " te " + th.mi + "."; };
			var ansW = sayW(loc, plc, thing);
			// the other accepted word order: Kei runga te pukapuka i te tēpu
			var altW = "Kei " + loc[1] + " te " + thing.mi + " " + loc[2] + " te " + plc.mi + ".";
			var wrongW = [];
			shuffle(LOCS.filter(function (l) { return l !== loc; })).sort(function (a, b) { return (known(b[0]) ? 1 : 0) - (known(a[0]) ? 1 : 0); })
				.slice(0, 2).forEach(function (l) { wrongW.push(sayW(l, plc, thing)); });
			wrongW.push("Kei " + loc[1] + " " + (loc[2] === "i" ? "o" : "i") + " te " + plc.mi + " te " + thing.mi + ".");
			var otherPlace = shuffle(placesW.filter(function (id) { return id !== plc.id; }))[0];
			if (otherPlace) wrongW.push(sayW(loc, CARD_BY_ID[otherPlace], thing));
			q = { visual: (thing.pic || "") + " " + (plc.pic || ""), ask: "Kei hea te " + thing.mi + "?",
				cue: "(" + loc[3] + " the " + firstGloss(plc.en) + ")", answer: ansW, alts: loc[2] === "i" ? [altW] : [], wrong: wrongW,
				en: "Where is the " + firstGloss(thing.en) + "? It's " + loc[3] + " the " + firstGloss(plc.en) + "." };
		}
		if (card.gen === "whanauIntro") {
			var rel = pick(WHANAU_REL.filter(function (r) { return known(r[0]); }));
			var fem = rel[2] === "tōku whaea" ? true : rel[2] === "tōku matua" ? false : Math.random() < 0.5;
			var names = shuffle((rel[1] === 2 && rel[2] === "ōku mātua") ? [pick(NAMES_F), pick(NAMES_M)] : (fem ? NAMES_F : NAMES_M).slice()).slice(0, rel[1]);
			if (rel[1] > 1) names = shuffle(NAMES_F.concat(NAMES_M)).slice(0, rel[1]);
			var head = nameList(names, rel[1]);
			var ansW = head + " " + rel[2] + ".";
			var wrongWh = [head + " " + swapAO(rel[2]) + "."];
			if (rel[1] === 2) wrongWh.push("Ko " + names[0] + " rātou ko " + names[1] + " " + rel[2] + ".");
			if (rel[1] === 3) wrongWh.push("Ko " + names[0] + ", ko " + names[1] + " rāua ko " + names[2] + " " + rel[2] + ".");
			if (rel[1] > 1) wrongWh.push(head + " " + rel[2].replace(/^ōku /, "tōku ").replace(/^āku /, "tāku ").replace("mātua", "matua").replace("tamariki", "tamaiti") + ".");
			else wrongWh.push(head + " " + rel[2].replace(/^tōku /, "ōku ").replace(/^tāku /, "āku ") + ".", "Ko " + names[0] + " " + swapAO(rel[2]).replace(/^tōku /, "ōku ").replace(/^tāku /, "āku ") + ".");
			var enNames = rel[1] === 1 ? names[0] : rel[1] === 2 ? names.join(" and ") : names[0] + ", " + names[1] + " and " + names[2];
			q = { visual: rel[4], ask: "Say: " + enNames + (rel[1] === 1 ? " is " : " are ") + rel[3] + ".", answer: ansW, wrong: wrongWh,
				en: enNames + (rel[1] === 1 ? " is " : " are ") + rel[3] + "." };
		} else if (card.gen === "possess") {
			var isO = Math.random() < 0.5;
			var pool = knownIds(isO ? O_NOUNS : A_NOUNS);
			if (!pool.length) { isO = !isO; pool = knownIds(isO ? O_NOUNS : A_NOUNS); }
			var nn = CARD_BY_ID[pick(pool)];
			var plural = Math.random() < 0.45;
			var forms = { o1: "tōku", oN: "ōku", a1: "tāku", aN: "āku" };
			var mine = forms[(isO ? "o" : "a") + (plural ? "N" : "1")];
			var others = Object.keys(forms).map(function (k) { return forms[k]; }).filter(function (f) { return f !== mine; });
			var haveMode = Math.random() < 0.5;
			var g = firstGloss(nn.en);
			if (haveMode) {
				q = { ask: plural ? "Say: I have more than one: " + g + "." : "Say: I have " + (/^[aeiou]/i.test(g) ? "an " : "a ") + g + ".", answer: "He " + nn.mi + " " + mine + ".",
					wrong: others.map(function (f) { return "He " + nn.mi + " " + f + "."; }) };
			} else {
				q = { ask: plural ? "Say: my " + g + " (more than one)" : "Say: my " + g, answer: cap(mine + " " + nn.mi), wrong: others.map(function (f) { return cap(f + " " + nn.mi); }) };
			}
			var picP = nn.pic || "";
			q.visual = plural ? picP + picP : picP;
			q.many = plural;
			q.en = (isO ? "ō-category (" : "ā-category (") + (plural ? "more than one" : "one") + "): " + mine + ".";
		} else if (card.gen === "age") {
			var ages = knownNumbers().filter(function (n) { return n > 1; }), age = pick(ages);
			var third = Math.random() < 0.5, poss = third ? "ōna" : "ōku";
			var sayAge = function (n, ps, withE) { return (withE ? "E " + NUM_WORDS[n] : cap(NUM_WORDS[n])) + " " + ps + " tau."; };
			var needE = age <= 9;
			var ansA = sayAge(age, poss, needE);
			var wrongA = [sayAge(age, poss, !needE), sayAge(age, third ? "ōku" : "ōna", needE)];
			shuffle(ages.filter(function (n) { return n !== age; })).slice(0, 2).forEach(function (n) { wrongA.push(sayAge(n, poss, n <= 9)); });
			if (needE) wrongA.push("Toko" + NUM_WORDS[age] + " " + poss + " tau.");
			q = { visual: "🎂 " + age, ask: third ? "E hia ōna tau?" : "E hia ō tau?", cue: third ? "(about him / her)" : "(about you)", answer: ansA, wrong: wrongA,
				en: third ? "How old is he / she? He / she is " + NUM_EN[age] + "." : "How old are you? I am " + NUM_EN[age] + "." };
		} else if (card.gen === "profile") {
			var girl = Math.random() < 0.5, who = girl ? "kōtiro" : "tama", nm = pick(girl ? NAMES_F : NAMES_M);
			var plc = CARD_BY_ID[pick(knownIds(PLACE_IDS))];
			var ag = pick(knownNumbers().filter(function (n) { return n > 1; }));
			var HAIR = ["tae-parauri", "tae-pango", "tae-kōwhai", "tae-whero", "tae-mā"];
			var hairKnown = HAIR.filter(known);
			var hair = CARD_BY_ID[pick(hairKnown.length ? hairKnown : SWATCH_IDS.filter(known))];
			var like = CARD_BY_ID[pick(knownIds(LIKES))];
			var ageLine = function (n, ps) { return (n <= 9 ? "E " + NUM_WORDS[n] : cap(NUM_WORDS[n])) + " " + ps + " tau."; };
			var text = ["Ko " + nm + " tōku ingoa.", "Nō " + plc.mi + " ahau.", ageLine(ag, "ōku"), "He " + hair.mi + " ōku makawe.", "He pai ki ahau te " + like.mi + "."];
			var otherPlace = knownIds(PLACE_IDS).filter(function (id) { return id !== plc.id; }).map(function (id) { return CARD_BY_ID[id].mi; });
			var otherAge = knownNumbers().filter(function (n) { return n > 1 && n !== ag; });
			var otherCol = HAIR.filter(function (id) { return id !== hair.id; }).map(function (id) { return CARD_BY_ID[id].mi; });
			var otherLike = LIKES.filter(function (id) { return id !== like.id && CARD_BY_ID[id]; }).map(function (id) { return CARD_BY_ID[id].mi; });
			var qs = [
				{ ask: "Ko wai te ingoa o te " + who + "?", a: "Ko " + nm + " te ingoa o te " + who + ".",
					w: ["Ko " + nm + " tōku ingoa."].concat(shuffle((girl ? NAMES_F : NAMES_M).filter(function (x) { return x !== nm; })).slice(0, 2).map(function (x) { return "Ko " + x + " te ingoa o te " + who + "."; })),
					en: "What is the " + (girl ? "girl" : "boy") + "'s name?" },
				{ ask: "Nō hea ia?", a: "Nō " + plc.mi + " ia.",
					w: ["Nō " + plc.mi + " ahau."].concat(otherPlace.slice(0, 2).map(function (x) { return "Nō " + x + " ia."; }), otherPlace.slice(0, 1).map(function (x) { return "Nō " + x + " ahau."; })),
					en: "Where is " + (girl ? "she" : "he") + " from?" },
				{ ask: "E hia ōna tau?", a: ageLine(ag, "ōna"), w: [ageLine(ag, "ōku")].concat(shuffle(otherAge).slice(0, 2).map(function (n) { return ageLine(n, "ōna"); })), en: "How old is " + (girl ? "she" : "he") + "?" },
				{ ask: "He aha te tae o ōna makawe?", a: "He " + hair.mi + " te tae o ōna makawe.", w: ["He " + hair.mi + " te tae o ōku makawe."].concat(shuffle(otherCol).slice(0, 2).map(function (c) { return "He " + c + " te tae o ōna makawe."; })), en: "What colour is " + (girl ? "her" : "his") + " hair?" },
				{ ask: "He pai ki a ia te aha?", a: "He pai ki a ia te " + like.mi + ".", w: ["He pai ki ahau te " + like.mi + "."].concat(shuffle(otherLike).slice(0, 2).map(function (x) { return "He pai ki a ia te " + x + "."; })), en: "What does " + (girl ? "she" : "he") + " like?" }];
			var pq = pick(qs);
			q = { visual: girl ? "👧" : "👦", text: text.join(" "), ask: pq.ask, answer: pq.a, wrong: pq.w, en: pq.en };
		} else if (card.gen === "pronoun") {
			var knownP = PRONOUNS.filter(function (x) { return known(x[0]); });
			var pr = pick(knownP);
			var wrongP = shuffle(PRONOUNS.filter(function (x) { return x !== pr; })).sort(function (a, b) { return (known(b[0]) ? 1 : 0) - (known(a[0]) ? 1 : 0); })
				.slice(0, 3).map(function (x) { return x[1]; });
			var sc = PRONOUN_SCENES[pr[1]];
			q = { visual: pronounScene(sc), cue: sc.say, ask: "Which word means the people in the box?", answer: pr[1], wrong: wrongP, mcOnly: true,
				en: sc.say + " → " + pr[1] + " (" + firstGloss(CARD_BY_ID[pr[0]].en) + ").",
				rule: "Count who's in the box (1, 2, or 3+), then check: am I (the speaker) in it? Are you (the person I'm talking to) in it? tāua / tātou = me and you · māua / mātou = me, not you · kōrua / koutou = you (the people I'm talking to) · rāua / rātou = others, not me or you." };
		}
		if (card.gen === "command") {
			var cmds = COMMANDS.filter(function (c) { return known(c[0]); });
			var groups = Object.keys(CMD_THINGS).filter(function (k) { return knownIds(CMD_THINGS[k].things).length; });
			var grp = CMD_THINGS[pick(groups)];
			var th = CARD_BY_ID[pick(knownIds(grp.things))];
			// pick a command that works with this thing (place commands need a known place for it)
			var placesK = knownIds(grp.places);
			var usable = cmds.filter(function (c) { return c[3] !== "place" || placesK.length; });
			var cmd = pick(usable);
			var many = th.id !== "tohutohu-kākahu" && th.id !== "bits-tōkena" && th.id !== "tohutohu-taupoki" && Math.random() < 0.4;
			var art = many ? "ngā" : "te", artW = many ? "te" : "ngā";
			var thingEn = th.id === "tohutohu-kākahu" || th.id === "bits-tōkena" ? firstGloss(th.en) : many ? enPlural(th.en) : firstGloss(th.en);
			var base = function (verb, a) { return verb + " " + a + " " + th.mi; };
			var ansC, wrongC = [], enC;
			var otherCmd = function (filterKind) { return shuffle(COMMANDS.filter(function (c) { return c !== cmd && (!filterKind || c[3] === cmd[3]); })); };
			if (cmd[3] === "place") {
				var pl = CARD_BY_ID[pick(placesK)];
				ansC = base(cmd[1], art) + " ki te " + pl.mi + ".";
				wrongC.push(base(cmd[1], artW) + " ki te " + pl.mi + ".", base(cmd[1], art) + " ki a " + pl.mi + ".");
				otherCmd("place").slice(0, 2).forEach(function (c) { wrongC.push(base(c[1], art) + " ki te " + pl.mi + "."); });
				enC = cmd[2] + " the " + thingEn + " " + (cmd[1] === "Whakahokia" ? "to" : enIn(pl.id)) + " the " + firstGloss(pl.en) + ".";
			} else if (cmd[3] === "person") {
				var person = pick(CMD_PEOPLE);
				ansC = base("Hoatu", art) + " ki a " + person + ".";
				wrongC.push(base("Homai", art) + " ki a " + person + ".", base("Hoatu", art) + " ki te " + person + ".", base("Hoatu", artW) + " ki a " + person + ".");
				var personEn = person === "Māmā" ? "Mum" : person === "Pāpā" ? "Dad" : person;
				enC = "Give the " + thingEn + " to " + personEn + ".";
			} else {
				ansC = base(cmd[1], art) + ".";
				wrongC.push(base(cmd[1], artW) + ".");
				otherCmd("").filter(function (c) { return c[3] === ""; }).slice(0, 3).forEach(function (c) { wrongC.push(base(c[1], art) + "."); });
				if (cmd[1] === "Homai") wrongC.push(base("Hoatu", art) + " ki a au.");
				enC = cmd[2] + " the " + thingEn + ".";
			}
			var picC = th.pic || "";
			q = { visual: many ? picC + picC : picC, many: many, ask: "Say: " + enC, answer: ansC, wrong: wrongC, en: enC };
		}
		if (card.gen === "aoWhich" || card.gen === "aoCategory") {
			var pool2 = card.gen === "aoCategory"
				? AO_ITEMS.concat(AO_EITHER).filter(function (it) { return it[3] !== "sit" && known(AO_CARD[it[3]]); })
				: AO_ITEMS.concat(AO_EITHER, AO_EITHER); // either-way items come up a bit more often
			var it = pick(pool2);
			var side = aoSide(it[3]), many = !!it[4], phrase = aoWord(side, many) + " " + it[0];
			var why = (side === "ā" ? "Ā" : "Ō") + " — " + aoCatLabel(it[3]).replace(/^[āō] · /, "") + ". " + (it[5] ? it[5] + " " : "") + "→ " + phrase + " (my " + it[1].replace(/ —.*$/, "").replace(/ \(.*\)$/, "") + ").";
			if (card.gen === "aoWhich") {
				var wrongA = ["tāku", "tōku", "āku", "ōku"].map(function (w) { return w + " " + it[0]; }).filter(function (x) { return x !== phrase; });
				q = { visual: it[2], cue: "my " + it[1] + (many ? " (more than one)" : ""), ask: "Tāku, tōku, āku or ōku?", answer: phrase, wrong: wrongA, mcOnly: true, en: why };
			} else {
				var otherSame = Object.keys(AO_CATS).filter(function (k) { return k !== it[3] && AO_CATS[k].side === side; });
				var otherSide = Object.keys(AO_CATS).filter(function (k) { return AO_CATS[k].side !== side; });
				var wrongC = shuffle(otherSame).slice(0, 1).concat(shuffle(otherSide).slice(0, 2)).map(aoCatLabel);
				q = { visual: it[2], cue: it[0] + " — " + it[1], ask: "Which category?", answer: aoCatLabel(it[3]), wrong: wrongC, mcOnly: true, sayText: phrase, en: why };
			}
		} else if (card.gen === "bigNumber") {
			var bn = pick(bigNumbers().length ? bigNumbers() : [20]);
			var bt = Math.floor(bn / 10), bo = bn % 10;
			var wrongB = [];
			if (bo) {
				wrongB.push(TENS[bt] + " " + NUM_WORDS[bo]); // forgot mā
				if (bo >= 2 && bo <= 5) wrongB.push(TENS[bo] + " mā " + NUM_WORDS[bt]); // tens and ones swapped
				wrongB.push(NUM_WORDS[bt] + " mā " + NUM_WORDS[bo] + " tekau");
			}
			[bn - 10, bn + 10, bn + 1, bn - 1, bn + 2].forEach(function (x) { if (x >= 20 && x <= 59 && x !== bn) wrongB.push(numWord(x)); });
			q = { visual: '<span class="big-num">' + bn + "</span>", ask: "He aha tēnei tau?", answer: numWord(bn), wrong: wrongB, mcOnly: true,
				en: bn + " = " + numEn(bn) + "." };
		} else if (card.gen === "time" || card.gen === "timeRead") {
			var tt = randomTime();
			var parts = knownParts(), part = parts.length && Math.random() < 0.65 ? partOfDay(tt.h) : null;
			if (part && parts.indexOf(part) === -1) part = null;
			var ansT = timeSentence(tt, { part: part });
			var h12t = hour12(tt.h), nextT = h12t === 12 ? 1 : h12t + 1, prevT = h12t === 1 ? 12 : h12t - 1;
			var wrongT = [];
			var p = part ? " i te " + part : "";
			if (tt.m === 0) {
				wrongT.push("Ko te " + numWord(nextT) + " karaka" + p + ".", "Ko te " + numWord(prevT) + " karaka" + p + ".", "Ko te haurua mai i te " + numWord(h12t) + " karaka" + p + ".");
			} else if (tt.m <= 30) {
				var mw = tt.m === 15 ? "hauwhā" : tt.m === 30 ? "haurua" : numWord(tt.m) + " meneti";
				wrongT.push("Ko te " + mw + " ki te " + numWord(h12t) + " karaka" + p + "."); // past/to swapped
				wrongT.push("Ko te " + mw + " mai i te " + numWord(nextT) + " karaka" + p + "."); // wrong hour
				if (tt.m === 15) wrongT.push("Ko te haurua mai i te " + numWord(h12t) + " karaka" + p + ".");
				if (tt.m === 30) wrongT.push("Ko te hauwhā mai i te " + numWord(h12t) + " karaka" + p + ".");
			} else {
				var left = 60 - tt.m, lw = tt.m === 45 ? "hauwhā" : numWord(left) + " meneti";
				wrongT.push("Ko te " + lw + " ki te " + numWord(h12t) + " karaka" + p + "."); // forgot to use the next hour
				wrongT.push("Ko te " + lw + " mai i te " + numWord(nextT) + " karaka" + p + "."); // past/to swapped
				if (tt.m !== 45 && tt.m <= 59) wrongT.push("Ko te " + numWord(tt.m) + " meneti ki te " + numWord(nextT) + " karaka" + p + "."); // didn't subtract from 60
				if (tt.m === 45) wrongT.push("Ko te hauwhā mai i te " + numWord(h12t) + " karaka" + p + ".");
			}
			// fillers: the hour before, or five minutes out
			var mcount = tt.m <= 30 ? tt.m : 60 - tt.m, dir = tt.m <= 30 ? " mai i te " : " ki te ", hr = tt.m <= 30 ? h12t : nextT;
			var prevHr = hr === 1 ? 12 : hr - 1;
			if (tt.m === 0) wrongT.push("Ko te " + numWord(h12t === 1 ? 11 : h12t === 2 ? 12 : h12t - 2) + " karaka" + p + ".");
			else {
				var mwF = tt.m === 15 || tt.m === 45 ? "hauwhā" : tt.m === 30 ? "haurua" : numWord(mcount) + " meneti";
				wrongT.push("Ko te " + mwF + dir + numWord(prevHr) + " karaka" + p + ".");
				[mcount + 5, mcount - 5].forEach(function (x) { if (x >= 1 && x <= 29 && x !== 15) wrongT.push("Ko te " + numWord(x) + " meneti" + dir + numWord(hr) + " karaka" + p + "."); });
			}
			if (part) {
				var other = pick(["ata", "ahiahi", "pō"].filter(function (x) { return x !== part; }));
				wrongT.push(ansT.replace(" i te " + part + ".", " i te " + other + "."));
			}
			wrongT = wrongT.filter(function (w) { return w !== ansT; });
			if (card.gen === "time") {
				q = { visual: clockSvg(tt) + '<div class="digital">' + digital(tt, !part) + "</div>", ask: "Ko te aha te wā?", answer: ansT, wrong: wrongT,
					en: digital(tt, !part) + " — " + timeEn(tt, part), alts: [ansT.replace(/\.$/, " te wā.")] };
			} else {
				// read it: hear the sentence, choose the clock time
				var cand = [];
				var add = function (x) { x = { h: (x.h + 24) % 24, m: x.m }; var d = digital(x, !part); if (d !== digital(tt, !part) && cand.indexOf(d) === -1) cand.push(d); };
				if (tt.m === 0) { add({ h: tt.h + 1, m: 0 }); add({ h: tt.h - 1, m: 0 }); add({ h: tt.h, m: 30 }); }
				else if (tt.m < 30 || tt.m === 30) { add({ h: tt.h - 1, m: 60 - tt.m }); add({ h: tt.h + 1, m: tt.m }); add({ h: tt.h, m: 60 - tt.m }); }
				else { add({ h: tt.h, m: 60 - tt.m }); add({ h: tt.h + 1, m: 60 - tt.m }); add({ h: tt.h - 1, m: tt.m }); }
				if (part) add({ h: tt.h + 12, m: tt.m });
				add({ h: tt.h, m: (tt.m + 5) % 60 });
				q = { visual: "🕰️", text: ansT, ask: "He aha te wā?", answer: digital(tt, !part), wrong: cand, mcOnly: true, sayText: ansT,
					en: ansT + " = " + digital(tt, !part) + " — " + timeEn(tt, part) };
			}
		}
		if (!q) return null;
		q.options = optionSet(q.answer, q.wrong);
		q.tiles = tileSet(q.answer, q.wrong);
		return q;
	}

	// ---------------------------------------------------------------------
	// Session building
	// ---------------------------------------------------------------------
	var MAX_REVIEWS = 20;

	function dueCards(topicId) {
		return CARDS.filter(function (c) { return isDue(c) && (!topicId || c.topic === topicId); })
			.sort(function (a, b) { return state.cards[a.id].due < state.cards[b.id].due ? -1 : 1; });
	}
	function newCards(topicId) {
		var list = [];
		var topics = topicId ? [TOPIC_BY_ID[topicId]] : TOPICS.filter(function (t) { return t.group === "levels"; })
			.sort(function (a, b) { return a.level - b.level; })
			.concat(TOPICS.filter(function (t) { return t.group !== "levels"; }));
		// Today's lesson follows the levels in order; choosing a topic yourself in Kaupapa doesn't.
		if (!topicId) topics = topics.filter(function (t) { return !topicLocked(t); });
		topics.forEach(function (t) {
			t.cards.forEach(function (c) { if (!state.cards[c.id] && (!c.gen || genAvailable(c).ok) && list.indexOf(c) === -1) list.push(c); });
		});
		return list;
	}
	// Mistakes: a wrong answer marks a card; two right answers clear it.
	function mistakeCards() {
		return CARDS.filter(function (c) { var cs = state.cards[c.id]; return cs && cs.miss > 0; })
			.sort(function (a, b) { return (state.cards[b.id].lastWrong || "") < (state.cards[a.id].lastWrong || "") ? -1 : 1; });
	}

	function newAllowance() {
		return Math.max(0, state.settings.newPerDay - today().newCount);
	}

	function buildQueue(mode, topicId) {
		var reviews = [];
		var fresh = [];
		if (mode === "mistakes") {
			// each mistake comes up twice (spaced apart) so one round can clear it
			var ms = shuffle(mistakeCards().slice(0, 12));
			return ms.concat(shuffle(ms.slice())).map(function (c) { return { id: c.id, kind: "practice", mistake: true }; });
		}
		if (mode === "practice") {
			var seen = CARDS.filter(function (c) { return state.cards[c.id] && (!topicId || c.topic === topicId); });
			// favour cards you get wrong
			seen.sort(function (a, b) {
				var sa = state.cards[a.id], sb = state.cards[b.id];
				return (sb.wrong - sb.right * 0.3) - (sa.wrong - sa.right * 0.3) + (Math.random() - 0.5) * 2;
			});
			return shuffle(seen.slice(0, 10)).map(function (c) { return { id: c.id, kind: "practice" }; });
		}
		reviews = dueCards(topicId).slice(0, MAX_REVIEWS);
		var nNew = mode === "more" ? 5 : newAllowance();
		if (mode === "topic") nNew = Math.max(nNew, 3);
		fresh = newCards(topicId).slice(0, nNew);

		var q = shuffle(reviews.map(function (c) { return { id: c.id, kind: "review" }; }));
		// spread new words through the reviews
		var step = fresh.length ? Math.max(1, Math.floor(q.length / fresh.length)) : 0;
		fresh.forEach(function (c, i) {
			var pos = Math.min(q.length, i * (step + 1) + (q.length ? 1 : 0));
			q.splice(pos, 0, { id: c.id, kind: "intro" });
		});
		return q;
	}

	function pickExercise(card, item) {
		if (item.kind === "intro") return "intro";
		if (card.gen) return "gen";
		if (item.fresh) return "mc_mi";
		if (item.drill) return "mc_en";
		var cs = state.cards[card.id] || { reps: 0 };
		var opts = ["mc_mi", "mc_en"];
		if (card.picQuiz) opts.push("pic", "pic");
		if (cs.reps >= 1 || item.kind === "practice") opts.push("flash");
		if ((cs.reps >= 2 || item.kind === "practice") && !card.pattern) opts.push("type", "type");
		return pick(opts);
	}

	function distractors(card, field) {
		// never offer a synonym (same English, e.g. pango/mangu) or a homograph (same
		// Māori, e.g. karaka = clock / orange) as a wrong answer — both would be right
		var ok = function (c) { return c.id !== card.id && !c.gen && c.en !== card.en && c.mi !== card.mi && c.pattern === card.pattern; };
		var pool = TOPIC_BY_ID[card.topic].cards.filter(ok);
		if (pool.length < 3) {
			pool = pool.concat(CARDS.filter(function (c) { return c.topic !== card.topic && ok(c); }));
		}
		var out = [];
		shuffle(pool.slice()).forEach(function (c) {
			if (out.length < 3 && out.indexOf(c[field]) === -1) out.push(c[field]);
		});
		return out;
	}

	// ---------------------------------------------------------------------
	// Session state
	// ---------------------------------------------------------------------
	var session = null;

	function startSession(mode, topicId) {
		var q = buildQueue(mode, topicId);
		if (!q.length) {
			toast(mode === "topic" ? "Nothing due in this topic — try extra practice." : mode === "mistakes" ? "No mistakes to practise. Ka pai!" : "All caught up!");
			return;
		}
		session = {
			mode: mode,
			topicId: topicId || null,
			queue: q,
			pos: 0,
			total: q.length,
			done: 0,
			xp: 0,
			right: 0,
			wrong: 0,
			goalWasMet: today().met,
			goalJustMet: false,
			newWords: 0,
			current: null,
		};
		nextItem();
	}

	function nextItem() {
		if (session.pos >= session.queue.length) return finishSession();
		var item = session.queue[session.pos];
		var card = CARD_BY_ID[item.id];
		if (!card) { session.pos++; return nextItem(); }
		var ex = pickExercise(card, item);
		var cur = { item: item, card: card, ex: ex, answered: false };
		if (ex === "mc_mi") {
			cur.options = shuffle([card.en].concat(distractors(card, "en")));
			cur.answer = card.en;
		} else if (ex === "mc_en" || ex === "pic") {
			cur.options = shuffle([card.mi].concat(distractors(card, "mi")));
			cur.answer = card.mi;
		} else if (ex === "gen") {
			cur.q = generate(card);
			if (!cur.q) { session.pos++; return nextItem(); } // not enough known words yet
			cur.tiles = !cur.q.mcOnly && Math.random() < 0.45;
			if (cur.tiles) { cur.bank = shuffle(cur.q.tiles.slice()); cur.built = []; }
		}
		session.current = cur;
		render();
		if (ex === "type") {
			var input = document.getElementById("type-input");
			if (input) input.focus();
		}
	}

	function award(xp) {
		session.xp += xp;
		state.xp += xp;
		today().xp += xp;
	}

	// record a graded answer
	// ---------------------------------------------------------------------
	// Sounds: short tones synthesised with Web Audio (no files, works
	// offline), plus a light buzz on phones that support vibration.
	// [frequency Hz, start s, length s, wave, volume]
	// ---------------------------------------------------------------------
	var SOUNDS = {
		correct: [[880, 0, 0.12, "sine", 0.16], [1318.5, 0.08, 0.22, "sine", 0.14]],
		almost: [[660, 0, 0.12, "sine", 0.12], [880, 0.09, 0.18, "sine", 0.1]],
		wrong: [[233, 0, 0.16, "triangle", 0.12], [196, 0.1, 0.24, "triangle", 0.1]],
		tap: [[1400, 0, 0.035, "sine", 0.04]],
		goal: [[523.25, 0, 0.14, "triangle", 0.14], [659.25, 0.1, 0.14, "triangle", 0.14], [783.99, 0.2, 0.14, "triangle", 0.14], [1046.5, 0.3, 0.4, "triangle", 0.15]],
		done: [[659.25, 0, 0.14, "sine", 0.1], [987.77, 0.12, 0.3, "sine", 0.1]],
		achievement: [[783.99, 0, 0.12, "triangle", 0.13], [987.77, 0.1, 0.12, "triangle", 0.13], [1174.66, 0.2, 0.12, "triangle", 0.13], [1567.98, 0.32, 0.5, "sine", 0.14]],
		levelup: [[523.25, 0, 0.12, "triangle", 0.14], [783.99, 0.12, 0.12, "triangle", 0.14], [1046.5, 0.24, 0.12, "triangle", 0.14], [1318.5, 0.36, 0.12, "triangle", 0.14], [1567.98, 0.48, 0.6, "sine", 0.16]] };
	var VIBES = { correct: 15, almost: 15, wrong: [30, 40, 30], goal: [20, 30, 20, 30, 40], achievement: [20, 30, 60], levelup: [20, 30, 20, 30, 80] };
	var audioCtx = null;
	function sfx(kind) {
		if (!state.settings.sound) return;
		try {
			var AC = window.AudioContext || window.webkitAudioContext;
			if (!AC || !SOUNDS[kind]) return;
			audioCtx = audioCtx || new AC();
			if (audioCtx.state === "suspended") audioCtx.resume();
			var now = audioCtx.currentTime + 0.01;
			SOUNDS[kind].forEach(function (n) {
				var o = audioCtx.createOscillator(), g = audioCtx.createGain();
				o.type = n[3];
				o.frequency.value = n[0];
				g.gain.setValueAtTime(0.0001, now + n[1]);
				g.gain.exponentialRampToValueAtTime(n[4], now + n[1] + 0.012);
				g.gain.exponentialRampToValueAtTime(0.0001, now + n[1] + n[2]);
				o.connect(g);
				g.connect(audioCtx.destination);
				o.start(now + n[1]);
				o.stop(now + n[1] + n[2] + 0.05);
			});
		} catch (e) {}
		try { if (navigator.vibrate && VIBES[kind]) navigator.vibrate(VIBES[kind]); } catch (e) {}
		sfx.last = kind; // for tests
	}

	function record(correct, grade, xp) {
		var cur = session.current;
		var d = today();
		if (cur.item.kind !== "practice") schedule(cur.card.id, grade);
		d.reviews++;
		state.stats.answers++;
		if (correct) { d.right++; session.right++; state.stats.right++; }
		else { d.wrong++; session.wrong++; }
		var mcs = state.cards[cur.card.id];
		if (mcs) {
			if (!correct) { mcs.miss = 2; mcs.lastWrong = todayKey(); }
			else if (mcs.miss > 0) { mcs.miss--; if (!mcs.miss) session.cleared = (session.cleared || 0) + 1; }
		}
		award(xp);
		session.done++;

		if (!correct) {
			// try again a little later in this lesson
			var retry = { id: cur.card.id, kind: cur.item.kind === "practice" ? "practice" : "review", retry: true };
			session.queue.splice(Math.min(session.queue.length, session.pos + 4), 0, retry);
			session.total++;
		}

		var goalNow = !d.met && d.reviews >= state.settings.goal;
		sfx(goalNow ? "goal" : correct ? (cur.macronSlip ? "almost" : "correct") : "wrong");
		if (goalNow) toast("🎯 Daily goal reached! Ka pai!");
		if (!d.met && d.reviews >= state.settings.goal) {
			d.met = true;
			session.goalJustMet = true;
			award(20);
			var s = currentStreak();
			if (s > state.stats.bestStreak) state.stats.bestStreak = s;
			if (s > 0 && s % 7 === 0 && state.freezeAwardedOn !== todayKey() && state.freezes < 2) {
				state.freezes++;
				state.freezeAwardedOn = todayKey();
				session.earnedFreeze = true;
			}
			var pi = proverbIndex(todayKey());
			if (state.proverbs.indexOf(pi) === -1) state.proverbs.push(pi);
		}
		cur.answered = true;
		cur.correct = correct;
		// a new level just opened?
		var lvlNow = currentLevel();
		if (lvlNow > (state.levelOpen || 1)) {
			state.levelOpen = lvlNow;
			session.levelUp = lvlNow;
			if (!goalNow) setTimeout(function () { sfx("levelup"); }, 350);
			toast("🎉 Taumata " + lvlNow + " is now part of Today's lesson!");
		}
		save();
	}

	function finishIntro() {
		var cur = session.current;
		var d = today();
		d.newCount++;
		session.newWords++;
		award(5);
		schedule(cur.card.id, 0); // creates the card state, due today
		state.cards[cur.card.id].wrong = 0;
		// quiz it a couple of items later (Māori → English, scheduled), then
		// drill it once more the other way near the end (practice only, so
		// the same-day repeat doesn't over-advance the schedule)
		session.queue.splice(Math.min(session.queue.length, session.pos + 3), 0, { id: cur.card.id, kind: "review", fresh: true });
		session.queue.push({ id: cur.card.id, kind: "practice", drill: true });
		session.total += 2;
		save();
		advance();
	}

	function advance() {
		session.pos++;
		nextItem();
	}

	function finishSession() {
		state.stats.sessions++;
		if (session.wrong === 0 && session.done >= 10) state.stats.perfect++;
		var s = currentStreak();
		if (s > state.stats.bestStreak) state.stats.bestStreak = s;
		session.newAchievements = checkAchievements();
		session.finished = true;
		save();
		pushNow();
		render();
		sfx(session.newAchievements.length ? "achievement" : session.levelUp ? "levelup" : "done");
	}

	function quitSession() {
		if (session && session.done > 0) {
			state.stats.sessions++;
			checkAchievements();
			save();
			pushNow();
		}
		session = null;
		render();
	}

	// ---------------------------------------------------------------------
	// UI: navigation
	// ---------------------------------------------------------------------
	var view = "home";
	var topicView = null;
	var root = document.getElementById("app");

	function toast(msg) {
		document.querySelectorAll(".toast").forEach(function (t) { t.remove(); });
		var el = document.createElement("div");
		el.className = "toast";
		el.textContent = msg;
		document.body.appendChild(el);
		setTimeout(function () { el.classList.add("show"); }, 10);
		setTimeout(function () { el.classList.remove("show"); setTimeout(function () { el.remove(); }, 300); }, 3200);
	}

	function render(keepScroll) {
		if (session) {
			root.innerHTML = session.finished ? renderSummary() : renderSession();
			document.body.classList.add("in-session");
		} else {
			document.body.classList.remove("in-session");
			var html = "";
			if (view === "home") html = renderHome();
			else if (view === "topics") html = koreroView ? renderKorero() : topicView ? renderTopic(topicView) : renderTopics();
			else if (view === "ropu") html = renderRopu();
			else if (view === "progress") html = renderProgress();
			else if (view === "more") html = renderMore();
			root.innerHTML = installStrip() + html + renderTabs();
		}
		if (!keepScroll) window.scrollTo(0, 0);
		// leave room under the content for the pinned feedback panel
		var fb = root.querySelector(".feedback"), body = root.querySelector(".s-body");
		if (fb && body) body.style.paddingBottom = (fb.offsetHeight + 16) + "px";
	}

	// "Save as a web app" strip: phones/tablets only, hidden once installed or dismissed
	var STRIP_KEY = "panana.installStripDismissed";
	function installStrip() {
		var mobile = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
		var installed = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
		var dismissed = false;
		try { dismissed = localStorage.getItem(STRIP_KEY) === "1"; } catch (e) {}
		if (!mobile || installed || dismissed) return "";
		return '<div class="install-strip" role="note"><span>📲 <b>Save as a web app</b> for the best experience. <a href="/panana/install">Learn more</a></span>' +
			'<button class="strip-close" data-action="strip-dismiss" aria-label="Dismiss">✕</button></div>';
	}

	function renderTabs() {
		var tabs = [
			["home", "🏠", "Kāinga"],
			["topics", "🗺️", "Kaupapa"],
			["ropu", "🏅", "Rōpū"],
			["progress", "🏆", "Ahunga"],
			["more", "⚙️", "Ētahi atu"],
		];
		return '<nav class="tabs">' + tabs.map(function (t) {
			return '<button class="tab' + (view === t[0] ? " active" : "") + '" data-action="tab" data-tab="' + t[0] + '"><span class="tab-icon">' + t[1] + '</span><span class="tab-label">' + t[2] + "</span></button>";
		}).join("") + "</nav>";
	}

	// ---------------------------------------------------------------------
	// UI: home
	// ---------------------------------------------------------------------
	// Full Māori day names, Monday first (the deck teaches these in Te Wā).
	var DAY_NAMES = ["Rāhina", "Rātū", "Rāapa", "Rāpare", "Rāmere", "Rāhoroi", "Rātapu"];
	var DAY_EN = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

	function ring(pct, label, sub) {
		var r = 52, c = 2 * Math.PI * r;
		var off = c * (1 - Math.min(1, pct));
		return '<svg class="ring" viewBox="0 0 120 120" aria-hidden="true">' +
			'<circle cx="60" cy="60" r="' + r + '" class="ring-bg"/>' +
			'<circle cx="60" cy="60" r="' + r + '" class="ring-fg" stroke-dasharray="' + c.toFixed(1) + '" stroke-dashoffset="' + off.toFixed(1) + '"/>' +
			'<text x="60" y="58" class="ring-label">' + label + "</text>" +
			'<text x="60" y="78" class="ring-sub">' + sub + "</text></svg>";
	}

	function weekRow() {
		var t = todayKey();
		var start = addDays(t, -dayOfWeek(t));
		var out = "";
		for (var i = 0; i < 7; i++) {
			var k = addDays(start, i);
			var cls = "day";
			var mark = "";
			if (state.days[k] && state.days[k].met) { cls += " met"; mark = "✓"; }
			else if (state.frozen.indexOf(k) !== -1) { cls += " frozen"; mark = "❄"; }
			if (k === t) cls += " today";
			if (k > t) cls += " future";
			out += '<div class="' + cls + '" title="' + DAY_NAMES[i] + " — " + DAY_EN[i] + '"><span class="day-dot">' + mark + '</span><span class="day-name">' + DAY_NAMES[i] + "</span></div>";
		}
		return '<div class="week">' + out + "</div>";
	}

	function renderHome() {
		var d = today();
		var streak = currentStreak();
		var lv = levelInfo(state.xp);
		var due = dueCards().length;
		var nNew = Math.min(newAllowance(), newCards().length);
		var c = counts(CARDS);
		var goal = state.settings.goal;
		var pi = proverbIndex(todayKey());
		var prov = DECK.proverbs[pi];

		var html = '<main class="page">';
		html += '<header class="home-head"><div><div class="app-name">Panana 🍌</div><h1>Kia ora!</h1><p class="muted">' + greetingLine(d, streak) + "</p></div>" +
			'<div class="level-chip" title="Level ' + lv.n + '"><span>' + esc(lv.lvl.mi) + "</span><small>" + state.xp + " XP</small></div></header>";

		if (freezeMessage) {
			html += '<div class="banner">' + esc(freezeMessage) + "</div>";
			freezeMessage = "";
		}
		if (offline) html += '<div class="banner warn">Offline — your progress is saved on this device and will sync when you reconnect.</div>';
		if (!storageOk) html += '<div class="banner warn">This browser isn\'t saving progress (private mode?). Export a backup from More.</div>';

		html += '<section class="card streak-card">' +
			'<div class="streak-top"><div class="streak-num' + (streak ? " lit" : "") + '">🔥 <strong>' + streak + "</strong> " + (streak === 1 ? "day" : "days") + "</div>" +
			'<div class="freezes" title="Streak freezes: earn one every 7 days in a row (max 2)">' + (state.freezes ? "❄️".repeat(state.freezes) : '<span class="muted">no freezes</span>') + "</div></div>" +
			weekRow() + "</section>";

		html += '<section class="card goal-card">' + ring(d.reviews / goal, Math.min(d.reviews, goal) + "/" + goal, d.met ? "done!" : "today") +
			'<div class="goal-side">';
		if (due || nNew) {
			html += "<h2>" + (d.met ? "Keep going?" : "Today's lesson") + "</h2>" +
				'<p class="muted">' + plural(due, "review") + " · " + plural(nNew, "new word") + "</p>" +
				'<button class="btn primary big" data-action="start" data-mode="daily">' + (d.reviews ? "Continue" : "Start") + "</button>";
		} else {
			html += "<h2>All caught up 🎉</h2><p class=\"muted\">Nothing due. Want more?</p>" +
				'<div class="btn-col"><button class="btn primary" data-action="start" data-mode="practice">Extra practice</button>' +
				(newCards().length ? '<button class="btn" data-action="start" data-mode="more">Learn 5 more words</button>' : "") + "</div>";
		}
		html += "</div></section>";

		html += standing();
		var kDue = koreroDueList();
		if (kDue.length) {
			html += '<button class="card standing" data-action="korero-open" data-id="' + esc(kDue[0].id) + '"><span class="standing-icon">📜</span>' +
				'<span><span class="eyebrow">Rehearse your kōrero</span><br>' + (kDue.length === 1 ? koreroLabel(kDue[0]).replace(/^\S+ /, "") : plural(kDue.length, "kōrero") + " to say from memory") + '</span><span class="chev">›</span></button>';
		}
		var mistakes = mistakeCards().length;
		if (mistakes) {
			html += '<button class="card standing mistakes-card" data-action="start" data-mode="mistakes"><span class="standing-icon">🎯</span>' +
				'<span><span class="eyebrow">Practise my mistakes</span><br>' + plural(mistakes, "word or sentence", "words and sentences") + " to fix</span><span class=\"chev\">›</span></button>";
		}

		html += '<section class="card proverb ' + (d.met ? "open" : "locked") + '"><div class="eyebrow">Whakataukī o te rā</div>';
		if (d.met) {
			html += '<p class="proverb-mi">' + esc(prov[0]) + '</p><p class="proverb-en">' + esc(prov[1]) + "</p>";
		} else {
			html += '<p class="muted">🔒 Reach today\'s goal to reveal the proverb of the day.</p>';
		}
		html += "</section>";

		html += '<section class="stat-row">' +
			stat(c.seen, "introduced") + stat(c.solid, "learned") + stat(c.mastered, "mastered") + "</section>";

		html += "</main>";
		return html;
	}

	function greetingLine(d, streak) {
		if (d.met) return "Goal done for today. Ka pai!";
		if (streak > 0) return "Keep your " + streak + "-day streak alive.";
		return "A few minutes a day adds up.";
	}

	function stat(n, label) {
		return '<div class="stat"><strong>' + n + "</strong><span>" + label + "</span></div>";
	}

	// ---------------------------------------------------------------------
	// Aku Kōrero: each person's own karakia, pepeha, waiata, mihi… kept in
	// their (private, synced) progress, with ways to rehearse and memorise
	// them and a spaced-repetition reminder for each one.
	// ---------------------------------------------------------------------
	var KORERO_KINDS = {
		karakia: { icon: "🙏", mi: "Karakia", en: "prayer / incantation" },
		pepeha: { icon: "⛰️", mi: "Pepeha", en: "where I'm from: maunga, awa, iwi…" },
		waiata: { icon: "🎵", mi: "Waiata", en: "song" },
		mihi: { icon: "👋", mi: "Mihi", en: "greeting / short speech" },
		other: { icon: "📜", mi: "Kōrero", en: "anything else to remember" },
	};
	// Taumata 2 asks for a karakia for each of these
	var KARAKIA_SLOTS = [
		{ id: "timatanga", icon: "🌅", mi: "Karakia tīmatanga", en: "to open / welcome" },
		{ id: "kai", icon: "🍽️", mi: "Karakia mō te kai", en: "before food" },
		{ id: "whakamutunga", icon: "🌙", mi: "Karakia whakamutunga", en: "to close" },
	];
	var KARAKIA_SOURCES = [
		["Te Puni Kōkiri", "https://www.tpk.govt.nz/mo-te-puni-kokiri/karakia/he-karakia"],
		["University of Otago", "https://www.otago.ac.nz/maori/world/te-reo-maori/karakia-prayers"],
		["Playcentre", "https://www.playcentre.org.nz/wp-content/uploads/2022/04/Karakia.pdf"],
	];
	var PEPEHA_OUTLINE = "Ko ___ te maunga\nKo ___ te awa\nKo ___ te waka\nKo ___ te iwi\nKo ___ te hapū\nKo ___ te marae\nNō ___ ahau\nKo ___ tōku ingoa";
	var KORERO_MAX = 40, KORERO_TEXT_MAX = 4000;

	var koreroView = null; // null | { mode: "edit"|"view", id, kind, slot } — shown inside the Kaupapa tab
	var kp = null;         // rehearsal state for the open kōrero

	function koreroList() { return (state.korero || []).filter(function (k) { return !k.deleted; }); }
	function koreroById(id) { return koreroList().filter(function (k) { return k.id === id; })[0] || null; }
	function koreroDue(k) { return !!k.text.trim() && (!k.due || k.due <= todayKey()); }
	function koreroDueList() { return koreroList().filter(koreroDue); }
	function koreroLines(k) { return k.text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean); }
	function slotOf(id) { return KARAKIA_SLOTS.filter(function (s) { return s.id === id; })[0] || null; }
	function koreroLabel(k) {
		var s = k.kind === "karakia" && slotOf(k.slot);
		return (s ? s.icon : (KORERO_KINDS[k.kind] || KORERO_KINDS.other).icon) + " " + esc(k.title || (s ? s.mi : (KORERO_KINDS[k.kind] || KORERO_KINDS.other).mi));
	}
	function inDays(n) { return n <= 0 ? "today" : n === 1 ? "tomorrow" : "in " + n + " days"; }
	function daysUntil(key) { var n = 0, k = todayKey(); while (k < key && n < 400) { k = addDays(k, 1); n++; } return n; }

	// Kaupapa: the Aku Kōrero section
	function renderKoreroSection() {
		var list = koreroList(), due = koreroDueList().length;
		var html = '<h2 class="section-title first">Aku Kōrero <span class="muted small">My karakia, pepeha &amp; waiata</span></h2>' +
			'<p class="muted small">Save your own kōrero and Panana helps you learn it by heart, reminding you to rehearse it. Only you can see them.</p>' +
			'<section class="card korero-list">';
		// the three karakia Taumata 2 asks for
		KARAKIA_SLOTS.forEach(function (s) {
			var k = list.filter(function (x) { return x.kind === "karakia" && x.slot === s.id; })[0];
			html += k ? koreroRow(k) :
				'<button class="korero-row empty" data-action="korero-new" data-kind="karakia" data-slot="' + s.id + '"><span class="kr-icon">' + s.icon + '</span>' +
				'<span class="kr-main"><strong>' + s.mi + '</strong><span class="muted small">' + s.en + " · Taumata 2 — tap to add yours</span></span><span class=\"chev\">＋</span></button>";
		});
		list.filter(function (x) { return !(x.kind === "karakia" && slotOf(x.slot) && list.filter(function (y) { return y.kind === "karakia" && y.slot === x.slot; })[0] === x); })
			.forEach(function (k) { html += koreroRow(k); });
		html += '<div class="korero-add">' + ["pepeha", "waiata", "mihi", "karakia", "other"].map(function (kind) {
			return '<button class="chip" data-action="korero-new" data-kind="' + kind + '">＋ ' + KORERO_KINDS[kind].mi + "</button>";
		}).join("") + "</div>" +
			(due ? '<p class="small center">📜 ' + plural(due, "kōrero") + " to rehearse today</p>" : "") + "</section>";
		return html;
	}
	function koreroRow(k) {
		var sub = !k.text.trim() ? "Not written yet" :
			koreroDue(k) ? '<b class="good-text">Rehearse today</b>' : "Next rehearsal " + inDays(daysUntil(k.due));
		return '<button class="korero-row" data-action="korero-open" data-id="' + esc(k.id) + '"><span class="kr-icon">' + koreroLabel(k).split(" ")[0] + "</span>" +
			'<span class="kr-main"><strong>' + esc(k.title || (slotOf(k.slot) || KORERO_KINDS[k.kind] || KORERO_KINDS.other).mi) + "</strong>" +
			'<span class="muted small">' + (KORERO_KINDS[k.kind] || KORERO_KINDS.other).mi + " · " + sub + (k.rehearsals ? " · rehearsed " + plural(k.rehearsals, "time") : "") + "</span></span><span class=\"chev\">›</span></button>";
	}

	function renderKorero() {
		var v = koreroView;
		var k = v.id ? koreroById(v.id) : null;
		if (v.mode === "edit") return renderKoreroEdit(k, v);
		if (!k) { koreroView = null; return renderTopics(); }
		return renderKoreroView(k);
	}

	function renderKoreroEdit(k, v) {
		var kind = k ? k.kind : v.kind || "other", slot = k ? k.slot : v.slot || "";
		var s = kind === "karakia" && slotOf(slot);
		var title = k ? k.title : s ? s.mi : "";
		var text = k ? k.text : kind === "pepeha" ? PEPEHA_OUTLINE : "";
		var html = '<main class="page korero-page"><button class="back" data-action="korero-back">‹ ' + (k ? "Back" : "Topics") + "</button>" +
			"<h1>" + (k ? "Edit" : "Add") + " " + (s ? s.mi : KORERO_KINDS[kind].mi.toLowerCase()) + "</h1>" +
			'<form id="korero-form" class="card mini-form korero-form">' +
			'<input type="hidden" name="kid" value="' + esc(k ? k.id : "") + '"><input type="hidden" name="slot" value="' + esc(slot) + '">' +
			'<label class="small">Type<select name="kind">' + Object.keys(KORERO_KINDS).map(function (x) {
				return '<option value="' + x + '"' + (x === kind ? " selected" : "") + ">" + KORERO_KINDS[x].mi + " — " + KORERO_KINDS[x].en + "</option>";
			}).join("") + "</select></label>" +
			'<label class="small">Title<input name="title" maxlength="80" value="' + esc(title) + '" placeholder="e.g. Whakataka te hau, My pepeha"></label>' +
			'<label class="small">The words <span class="muted">(one line per line — that\'s how you\'ll rehearse it)</span>' +
			'<textarea name="text" rows="9" lang="mi" spellcheck="false" maxlength="' + KORERO_TEXT_MAX + '" required>' + esc(text) + "</textarea></label>" +
			'<div class="macrons">' + ["ā", "ē", "ī", "ō", "ū"].map(function (m) { return '<button type="button" class="chip" data-action="korero-macron" data-m="' + m + '">' + m + "</button>"; }).join("") + "</div>" +
			'<label class="small">Meaning in English <span class="muted">(optional)</span><textarea name="en" rows="4" maxlength="' + KORERO_TEXT_MAX + '">' + esc(k ? k.en || "" : "") + "</textarea></label>" +
			'<label class="small">Notes <span class="muted">(optional — where it\'s from, when it\'s used)</span><input name="notes" maxlength="300" value="' + esc(k ? k.notes || "" : "") + '"></label>' +
			'<button class="btn primary big" type="submit">Save</button>' +
			(k ? '<button class="btn danger" type="button" data-action="korero-delete">Delete…</button>' : "") + "</form>";
		if (kind === "karakia") {
			html += '<section class="card"><h2>Choosing a karakia</h2><p class="small">Karakia differ between iwi, kura and kaiako, so the app doesn\'t supply one — <b>ask your kaiako which version your class uses</b>, or choose one from a trusted source:</p><ul class="small">' +
				KARAKIA_SOURCES.map(function (x) { return '<li><a href="' + x[1] + '" target="_blank" rel="noopener">' + x[0] + " ↗</a></li>"; }).join("") + "</ul></section>";
		} else if (kind === "pepeha") {
			html += '<section class="card"><h2>Your pepeha</h2><p class="small">Replace each ___ with your own maunga, awa, waka and so on, and remove any lines that don\'t fit you. If your ancestors are from overseas, a line like <b>Nō Kōtirana ōku tūpuna</b> (my ancestors are from Scotland) works well. Check it with your kaiako.</p></section>';
		} else if (kind === "waiata") {
			html += '<section class="card"><p class="small">Your waiata is saved privately for your own learning — it isn\'t shared with anyone.</p></section>';
		}
		return html + "</main>";
	}

	// Rehearsal modes
	var KP_MODES = [["read", "Pānui", "Read"], ["letters", "Reta tuatahi", "First letters"], ["fade", "Mimiti", "Fade out"], ["lines", "Rārangi", "Line by line"]];
	function kpReset(mode) { kp = { mode: mode || (kp && kp.mode) || "read", shown: {}, fade: 1, line: 0, en: false, revealed: false }; }
	// spread hidden words through the text instead of hiding them in a block
	function fadeHidden(i, level) { return level >= 4 || ((i * 7 + 3) % 4) < level; }

	function renderKoreroView(k) {
		if (!kp || kp.id !== k.id) { kpReset("read"); kp.id = k.id; }
		var lines = koreroLines(k), enLines = (k.en || "").split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
		var html = '<main class="page korero-page"><button class="back" data-action="korero-back">‹ Topics</button>' +
			'<h1 class="korero-title">' + koreroLabel(k) + "</h1>" +
			'<p class="muted small">' + (KORERO_KINDS[k.kind] || KORERO_KINDS.other).mi + (k.notes ? " · " + esc(k.notes) : "") +
			" · " + (koreroDue(k) ? '<b class="good-text">rehearse today</b>' : "next rehearsal " + inDays(daysUntil(k.due))) + "</p>" +
			'<div class="choices kp-modes">' + KP_MODES.map(function (m) {
				return '<button class="chip' + (kp.mode === m[0] ? " active" : "") + '" data-action="kp-mode" data-mode="' + m[0] + '">' + m[1] + ' <span class="muted small">' + m[2] + "</span></button>";
			}).join("") + "</div>";
		html += '<section class="card korero-text" lang="mi">';
		var wi = 0;
		var word = function (w) {
			var i = wi++;
			var hide = kp.mode === "letters" ? !kp.shown[i] : kp.mode === "fade" ? fadeHidden(i, kp.fade) && !kp.shown[i] : false;
			if (!hide) return '<span class="kw">' + esc(w) + "</span>";
			var shownPart = kp.mode === "letters" ? w.match(/^[^A-Za-zĀĒĪŌŪāēīōū]*[A-Za-zĀĒĪŌŪāēīōū]?/)[0] : "";
			var tail = w.match(/[.,;:!?—–-]+$/);
			return '<button class="kw hidden" data-action="kp-word" data-i="' + i + '">' + esc(shownPart) + '<span class="kw-gap">' + "_".repeat(Math.max(2, Math.min(8, w.length - shownPart.length))) + "</span>" + (tail ? esc(tail[0]) : "") + "</button>";
		};
		lines.forEach(function (line, li) {
			if (kp.mode === "lines" && li > kp.line) return;
			var hiddenLine = kp.mode === "lines" && li === kp.line && !kp.revealed;
			if (hiddenLine) {
				line.split(/\s+/).forEach(function () { wi++; });
				html += '<button class="k-line k-next" data-action="kp-reveal">' + (li === 0 ? "How does it start?" : "What comes next?") + ' <span class="muted small">Say it, then tap to check</span></button>';
				return;
			}
			html += '<p class="k-line">' + line.split(/\s+/).map(word).join(" ") + "</p>";
			if (kp.en && enLines[li]) html += '<p class="k-en">' + esc(enLines[li]) + "</p>";
		});
		if (kp.en && enLines.length > lines.length) enLines.slice(lines.length).forEach(function (l) { html += '<p class="k-en">' + esc(l) + "</p>"; });
		html += "</section>";
		// mode controls
		var ctl = [];
		if (k.en) ctl.push('<button class="btn" data-action="kp-en">' + (kp.en ? "Hide" : "Show") + " English</button>");
		if (kp.mode === "letters" || kp.mode === "fade") ctl.push('<button class="btn" data-action="kp-show-all">Show all</button>', '<button class="btn" data-action="kp-hide-all">Hide again</button>');
		if (kp.mode === "fade") ctl.unshift('<button class="btn primary" data-action="kp-fade-more"' + (kp.fade >= 4 ? " disabled" : "") + ">Fade more (" + kp.fade * 25 + "% hidden)</button>");
		if (kp.mode === "lines") {
			if (kp.revealed && kp.line < lines.length - 1) ctl.unshift('<button class="btn primary" data-action="kp-next-line">Next line ›</button>');
			if (kp.line > 0 || kp.revealed) ctl.push('<button class="btn" data-action="kp-restart">Start again</button>');
		}
		html += '<div class="btn-row kp-ctl">' + ctl.join("") + "</div>";
		html += '<p class="muted small">' + {
			read: "Read it aloud a few times, then try another mode.",
			letters: "Only the first letter of each word shows. Say the whole thing; tap a word if you're stuck.",
			fade: "Some words are hidden. Say the whole thing, then fade more until it's all from memory.",
			lines: "Say each line from memory, then tap to check it.",
		}[kp.mode] + "</p>";
		// finish: how did it go?
		html += '<section class="card korero-done"><h2>Finished rehearsing?</h2><p class="small">How well did you know it?</p><div class="grades">' +
			'<button class="grade g0" data-action="kp-grade" data-g="0">Not yet</button><button class="grade g1" data-action="kp-grade" data-g="1">Shaky</button>' +
			'<button class="grade g2" data-action="kp-grade" data-g="2">Good</button><button class="grade g3" data-action="kp-grade" data-g="3">By heart</button></div></section>' +
			'<div class="btn-row"><button class="btn" data-action="korero-edit">Edit</button></div></main>';
		return html;
	}

	// After a rehearsal: schedule the next one (like flashcards) and count it toward today's goal
	function koreroGrade(k, g) {
		var iv = k.interval || 0;
		if (g === 0) iv = 0;
		else if (g === 1) iv = Math.max(1, Math.round(iv * 1.2));
		else if (g === 2) iv = iv ? Math.round(iv * 2.2) : 1;
		else iv = iv ? Math.round(iv * 3) : 3;
		iv = Math.min(iv, 120);
		k.interval = iv;
		k.due = addDays(todayKey(), iv);
		k.rehearsals = (k.rehearsals || 0) + 1;
		k.last = todayKey();
		k.updated = Date.now();
		// a rehearsal is worth a few answers toward the daily goal
		var d = today(), xp = 15;
		state.xp += xp; d.xp += xp; d.reviews += 5;
		if (!d.met && d.reviews >= state.settings.goal) {
			d.met = true; state.xp += 20; d.xp += 20;
			var st = currentStreak();
			if (st > state.stats.bestStreak) state.stats.bestStreak = st;
			var pi = proverbIndex(todayKey());
			if (state.proverbs.indexOf(pi) === -1) state.proverbs.push(pi);
			sfx("goal");
			toast("🎯 Daily goal reached! Next rehearsal " + inDays(iv) + ".");
		} else {
			sfx("correct");
			toast("+" + xp + " XP · next rehearsal " + inDays(iv) + ".");
		}
		save();
	}

	function koreroSave(form) {
		var d = formData(form);
		var text = String(d.text || "").replace(/\r/g, "").slice(0, KORERO_TEXT_MAX);
		if (!text.trim()) { toast("Add the words first."); return; }
		state.korero = state.korero || [];
		var k = d.kid ? koreroById(d.kid) : null;
		if (!k) {
			if (koreroList().length >= KORERO_MAX) { toast("You can keep up to " + KORERO_MAX + " kōrero."); return; }
			k = { id: "k" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), created: todayKey(), due: todayKey(), interval: 0, rehearsals: 0 };
			state.korero.push(k);
		}
		k.kind = KORERO_KINDS[d.kind] ? d.kind : "other";
		k.slot = k.kind === "karakia" ? d.slot || "" : "";
		k.title = String(d.title || "").trim().slice(0, 80);
		k.text = text;
		k.en = String(d.en || "").replace(/\r/g, "").slice(0, KORERO_TEXT_MAX);
		k.notes = String(d.notes || "").trim().slice(0, 300);
		k.updated = Date.now();
		save();
		toast("Saved.");
		koreroView = { mode: "view", id: k.id };
		kpReset("read"); kp.id = k.id;
		render();
	}

	// Sync: keep every kōrero from both copies; the most recently changed version wins
	function mergeKorero(a, b) {
		var byId = {};
		(a || []).concat(b || []).forEach(function (k) {
			if (!k || !k.id) return;
			var cur = byId[k.id];
			if (!cur || (k.updated || 0) > (cur.updated || 0)) byId[k.id] = k;
		});
		return Object.keys(byId).map(function (id) { return byId[id]; });
	}

	// ---------------------------------------------------------------------
	// UI: topics
	// ---------------------------------------------------------------------
	function topicNode(t, i) {
		var c = counts(t.cards);
		var pct = c.total ? (c.seen + c.solid) / (2 * c.total) : 0;
		var done = c.solid === c.total;
		return '<button class="node' + (done ? " done" : c.seen ? " started" : "") + (i % 2 ? " right" : "") + '" data-action="topic" data-topic="' + t.id + '">' +
			'<span class="node-ring" style="--p:' + Math.round(pct * 100) + '"><span class="node-icon">' + t.icon + "</span></span>" +
			'<span class="node-text"><strong>' + esc(t.mi) + "</strong><span>" + esc(t.en) + "</span>" +
			'<small>' + c.seen + "/" + c.total + " introduced · " + c.solid + " learned</small></span></button>";
	}

	function renderTopics() {
		var path = TOPICS.filter(function (t) { return t.group === "path"; });
		var kupu = TOPICS.filter(function (t) { return t.group === "kupu"; });
		var levelled = TOPICS.filter(function (t) { return t.group === "levels"; });
		var html = '<main class="page"><h1>Kaupapa <span class="muted small">Topics</span></h1>' + renderKoreroSection();
		if (levelled.length) {
			html += '<h2 class="section-title">Ngā Taumata <span class="muted small">Levels</span></h2>' +
				'<p class="muted small">Words and sentences that build on each other. Today\'s lesson moves on to the next level once you\'ve practised ' + Math.round(LEVEL_UNLOCK * 100) + '% of the one before — but you can open any topic and study it now.</p>';
			for (var lvN = 1; lvN <= MAX_LEVEL; lvN++) {
				var ts = levelTopics(lvN);
				if (!ts.length) continue;
				var open = levelUnlocked(lvN), pctL = Math.round(levelProgress(lvN) * 100);
				html += '<div class="level-head"><h3 class="term-title">Taumata ' + lvN + "</h3>" +
					'<div class="bar small-bar"><span style="width:' + pctL + '%"></span></div><span class="muted small">' + pctL + "%</span></div>" +
					(open ? "" : '<p class="muted small">Joins Today\'s lesson when Taumata ' + (lvN - 1) + " is " + Math.round(LEVEL_UNLOCK * 100) + "% practised (now " + Math.round(levelProgress(lvN - 1) * 100) + "%). Tap a topic to start it early.</p>") +
					'<div class="path">';
				ts.forEach(function (t, i) { html += topicNode(t, i); });
				html += "</div>";
				if (lvN === 2) {
					var haveK = KARAKIA_SLOTS.filter(function (sl) { return koreroList().some(function (x) { return x.kind === "karakia" && x.slot === sl.id && x.text.trim(); }); }).length;
					html += '<p class="small korero-nudge">🙏 Taumata 2 also asks you to know a karakia to open, one for kai and one to close' +
						(haveK === 3 ? ' — all three are in Aku Kōrero. Ka pai!' : ' — <button class="link-btn" data-action="tab" data-tab="topics">add yours in Aku Kōrero</button> (' + haveK + "/3 so far).") + "</p>";
				}
			}
		}
		html += '<h2 class="section-title">Ngā Kaupapa <span class="muted small">Word topics</span></h2>' +
			'<p class="muted small">Everyday vocabulary. Tap a topic to focus on it.</p><div class="path">';
		path.forEach(function (t, i) { html += topicNode(t, i); });
		html += "</div>";
		if (kupu.length) {
			html += '<h2 class="section-title">Kupu <span class="muted small">Common words · from Tākaro!</span></h2>' +
				'<p class="muted small">Word sets from the Tākaro! game\'s reference cards. Tap one and choose "Study this topic".</p><div class="path">';
			kupu.forEach(function (t, i) { html += topicNode(t, i); });
			html += "</div>";
		}
		html += "</main>";
		return html;
	}

	function renderTopic(id) {
		var t = TOPIC_BY_ID[id];
		var c = counts(t.cards);
		var due = dueCards(id).length;
		var fresh = newCards(id).length;
		var html = '<main class="page"><button class="back" data-action="back">‹ Topics</button>' +
			'<h1>' + t.icon + " " + esc(t.mi) + ' <span class="muted small">' + esc(t.en) + "</span></h1>" +
			(t.source ? '<p class="source small">Source: ' + esc(t.source) + "</p>" : "") +
			(t.group === "levels" ? '<p class="source small">Taumata ' + t.level + "</p>" : "") +
			(topicLocked(t) ? '<p class="banner small">⏭️ Ahead of Today\'s lesson — it joins your daily lessons once Taumata ' + (t.level - 1) + " is " + Math.round(LEVEL_UNLOCK * 100) + "% practised. You can study it now.</p>" : "") +
			'<p class="muted">' + c.seen + "/" + c.total + " introduced · " + c.solid + " learned · " + c.mastered + " mastered</p>" +
			'<div class="btn-row">' +
			(due || fresh ? '<button class="btn primary" data-action="start" data-mode="topic" data-topic="' + id + '">Study this topic</button>' : "") +
			(c.seen ? '<button class="btn" data-action="start" data-mode="practice" data-topic="' + id + '">Practise</button>' : "") +
			"</div><ul class=\"word-list\">";
		var hasPics = t.cards.some(function (c) { return c.pic; });
		t.cards.forEach(function (card) {
			var st = cardStatus(card);
			var lock = card.gen ? genAvailable(card) : null;
			if (lock && !lock.ok && st === "new") {
				html += '<li class="word locked"><span class="status-dot"></span>' + (hasPics ? '<span class="word-pic">🔒</span>' : "") +
					'<div class="word-main"><span class="word-mi muted">' + blanks(card.mi) + '</span><span class="word-en">' + esc(lock.need) + "</span></div></li>";
				return;
			}
			html += '<li class="word ' + st + '"><span class="status-dot" title="' + st + '"></span>' +
				(card.pic ? '<span class="word-pic">' + card.pic + "</span>" : card.gen ? '<span class="word-pic">💬</span>' : hasPics ? '<span class="word-pic"></span>' : "") +
				'<div class="word-main"><span class="word-mi">' + (st === "new" ? '<span class="muted">' + blanks(card.mi) + "</span>" : blanks(card.mi)) + (card.gen || card.pattern ? "" : " " + sayIt(card.mi)) + "</span>" +
				'<span class="word-en">' + blanks(card.en) + "</span></div>" +
				(card.gen ? "" : '<a class="teaka" href="' + teAkaUrl(card) + '" target="_blank" rel="noopener" title="Look up in Te Aka">Te Aka ↗</a>') + "</li>";
		});
		html += '</ul><p class="legend"><span class="status-dot new"></span>new <span class="status-dot learning"></span>learning <span class="status-dot learned"></span>learned <span class="status-dot mastered"></span>mastered</p></main>';
		return html;
	}

	// ---------------------------------------------------------------------
	// UI: progress
	// ---------------------------------------------------------------------
	function renderProgress() {
		var lv = levelInfo(state.xp);
		var c = counts(CARDS);
		var acc = state.stats.answers ? Math.round(100 * state.stats.right / state.stats.answers) : 0;
		var html = '<main class="page"><h1>Ahunga <span class="muted small">Progress</span></h1>';
		html += '<section class="card level-card"><div class="eyebrow">Level ' + lv.n + "</div><h2>" + esc(lv.lvl.mi) + ' <span class="muted small">' + esc(lv.lvl.en) + "</span></h2>" +
			'<div class="bar"><span style="width:' + Math.round(lv.pct * 100) + '%"></span></div>' +
			'<p class="muted small">' + (lv.next ? state.xp + " / " + lv.next.xp + " XP to " + esc(lv.next.mi) + " (" + esc(lv.next.en) + ")" : state.xp + " XP — top level reached. Tino pai!") + "</p></section>";
		html += '<section class="stat-grid">' +
			stat(currentStreak(), "day streak") + stat(state.stats.bestStreak, "best streak") +
			stat(c.solid, "words learned") + stat(c.mastered, "mastered") +
			stat(state.stats.answers, "answers") + stat(acc + "%", "accuracy") + "</section>";

		html += '<h2 class="section-title">Ngā tohu <span class="muted small">Achievements</span></h2><div class="badges">';
		ACHIEVEMENTS.forEach(function (a) {
			var got = state.achievements[a.id];
			html += '<div class="badge' + (got ? " got" : "") + '"><span class="badge-icon">' + (got ? a.icon : "🔒") + "</span><strong>" + esc(a.mi) + "</strong><span>" + esc(a.en) + "</span></div>";
		});
		html += "</div>";

		html += '<h2 class="section-title">Whakataukī collected <span class="muted small">' + state.proverbs.length + "/" + DECK.proverbs.length + "</span></h2>";
		if (!state.proverbs.length) html += '<p class="muted">Hit your daily goal to collect one each day.</p>';
		html += '<div class="proverb-list">';
		state.proverbs.slice().reverse().forEach(function (i) {
			var p = DECK.proverbs[i];
			if (p) html += '<div class="card proverb open"><p class="proverb-mi">' + esc(p[0]) + '</p><p class="proverb-en">' + esc(p[1]) + "</p></div>";
		});
		html += "</div></main>";
		return html;
	}

	// ---------------------------------------------------------------------
	// UI: more (settings, guide, sources)
	// ---------------------------------------------------------------------
	function choice(name, values, current, suffix) {
		return '<div class="choices">' + values.map(function (v) {
			return '<button class="chip' + (v === current ? " active" : "") + '" data-action="setting" data-name="' + name + '" data-value="' + v + '">' + v + (suffix || "") + "</button>";
		}).join("") + "</div>";
	}

	function renderMore() {
		var s = state.settings;
		var synced = offline ? "Offline — will sync when you reconnect" : lastSync ? "Synced " + ago(lastSync) : "Not synced yet";
		var account = '<section class="card"><h2>Kia ora, ' + esc(user ? user.name : "") + '</h2>' +
			'<p class="muted small">Signed in as @' + esc(user ? user.username : "") + " · " + synced + "</p>" +
			'<div class="toggle-row"><span>Show me on leaderboards<br><span class="muted small">On by default, for your rōpū and Everyone. Rather practise privately? Turn it off — you\'ll still see the boards, others just won\'t see you. (The site admin can always see member activity.)</span></span>' +
			'<button class="chip' + (state.settings.hideFromBoard ? "" : " active") + '" data-action="toggle-board">' + (state.settings.hideFromBoard ? "Hidden" : "Shown") + "</button></div>" +
			'<details><summary>Change password</summary><form id="password-form" class="mini-form">' +
			'<input name="current" type="password" autocomplete="current-password" placeholder="Current password" required>' +
			'<input name="next" type="password" autocomplete="new-password" minlength="8" placeholder="New password (8+ characters)" required>' +
			'<button class="btn" type="submit">Change password</button></form>' +
			'<p class="muted small">Changing your password signs you out on every other device.</p></details>' +
			'<details><summary>Privacy & your data</summary>' +
			'<p class="muted small">What Panana stores and who can see it: <a href="/panana/privacy">privacy page</a>.</p>' +
			'<p class="muted small">Lost a phone, or signed in on a shared device? Sign out everywhere except here.</p>' +
			'<button class="btn" data-action="signout-others">Sign out other devices</button>' +
			(user && user.admin ? '<p class="muted small">Group admins can\'t delete their own account here.</p>' :
				'<p class="small"><b>Delete my account</b> — removes your account, progress, reminders and feedback for good.</p>' +
				'<button class="btn danger" data-action="delete-account">Delete my account…</button>') +
			'</details>' +
			'<button class="btn" data-action="logout">Sign out</button></section>';
		if (user && user.admin) account += renderAdmin();
		return '<main class="page"><h1>Ētahi atu <span class="muted small">More</span></h1>' + account +
			'<section class="card"><div class="toggle-row"><span><b>Sounds</b><br><span class="muted small">Chimes for right answers, goals and achievements' + (navigator.vibrate ? ", plus a little buzz" : "") + '</span></span>' +
			'<button class="chip' + (s.sound ? " active" : "") + '" data-action="toggle-sound">' + (s.sound ? "On" : "Off") + "</button></div></section>" +
			renderReminders() +
			renderFeedbackCard() +
			'<section class="card"><h2>Daily goal</h2><p class="muted small">Answers per day to keep your streak.</p>' + choice("goal", [5, 10, 20, 30], s.goal) +
			'<h2>New words per day</h2>' + choice("newPerDay", [3, 5, 8, 12], s.newPerDay) + "</section>" +

			'<section class="card"><h2>Pronunciation</h2><table class="pron">' +
			"<tr><td><b>a</b></td><td>like the u in <i>cut</i>; <b>ā</b> like <i>car</i></td></tr>" +
			"<tr><td><b>e</b></td><td>like <i>egg</i>; <b>ē</b> held longer</td></tr>" +
			"<tr><td><b>i</b></td><td>like the ee in <i>eat</i></td></tr>" +
			"<tr><td><b>o</b></td><td>like <i>or</i>, short; <b>ō</b> held longer</td></tr>" +
			"<tr><td><b>u</b></td><td>like the oo in <i>zoo</i></td></tr>" +
			"<tr><td><b>wh</b></td><td>usually like <i>f</i> (varies by region)</td></tr>" +
			"<tr><td><b>ng</b></td><td>like the ng in <i>singer</i>, also at the start of a word</td></tr>" +
			"<tr><td><b>r</b></td><td>a soft tap of the tongue, close to the d in <i>ladder</i></td></tr></table>" +
			'<p class="muted small">Every syllable ends in a vowel: wha-nau, Ao-te-a-ro-a. A macron (ā) means hold the vowel longer — it can change the meaning.</p>' +
			'<p class="muted small">For audio, tap "Te Aka ↗" on any word to hear it spoken in Te Aka Māori Dictionary.</p></section>' +

			'<section class="card"><h2>Your progress</h2><p class="muted small">Your progress syncs to your account automatically. You can also keep a backup file.</p>' +
			'<div class="btn-row"><button class="btn" data-action="export">Export backup</button>' +
			'<label class="btn">Import backup<input type="file" accept="application/json,.json" id="import-file" hidden></label></div>' +
			'<button class="btn danger" data-action="reset">Reset all progress…</button></section>' +

			'<section class="card"><h2>About the words</h2><p class="small">This deck is a hand-curated draft, not machine translation. Each word links to <a href="https://maoridictionary.co.nz" target="_blank" rel="noopener">Te Aka Māori Dictionary</a>, the authority. If something here disagrees with Te Aka, trust Te Aka. Spelling follows <a href="https://www.tetaurawhiri.govt.nz" target="_blank" rel="noopener">Te Taura Whiri i te Reo Māori</a> (Māori Language Commission) conventions.</p>' +
			'<p class="muted small">' + CARDS.length + " cards · " + TOPICS.length + " topics · " + DECK.proverbs.length + " whakataukī</p></section>" +
			'<p class="install-hint muted small">📲 <a href="/panana/install">How to install Panana on your phone</a> — it then opens like an app, works offline and syncs when you\'re back online.</p>' +
			"</main>";
	}

	// ---------------------------------------------------------------------
	// UI: session
	// ---------------------------------------------------------------------
	function sessionHeader() {
		var pct = session.total ? session.pos / session.total : 0;
		return '<header class="s-head"><button class="icon-btn" data-action="quit" aria-label="End lesson">✕</button>' +
			'<div class="bar"><span style="width:' + Math.round(pct * 100) + '%"></span></div>' +
			'<span class="s-xp">+' + session.xp + " XP</span></header>";
	}

	function detailBlock(card) {
		var html = '<div class="detail">';
		if (!card.gen && !card.pattern) html += '<div class="sayit-row">' + sayIt(card.mi, "How to say it") + "</div>";
		if (card.pic && !(session && session.current && session.current.ex === "intro")) html += '<div class="pic small-pic" aria-hidden="true">' + card.pic + "</div>";
		if (card.note) html += '<p class="note">' + esc(card.note) + "</p>";
		if (card.gen === "time" || card.gen === "timeRead") html += clockGuide();
		if (card.gen === "aoWhich" || card.gen === "aoCategory" || card.topic === "ao") html += aoGuide();
		if (card.gen === "demonstrative" || card.gen === "demoWhich" || /^hua-(tēnei|tēnā|tērā|ēnei|ēnā|ērā)$/.test(card.id)) html += demGuide();
		if (card.ex) html += '<p class="ex"><b>' + esc(card.ex) + "</b><br><span class=\"muted\">" + esc(card.exEn) + "</span></p>";
		if (!card.gen) html += '<a class="teaka" href="' + teAkaUrl(card) + '" target="_blank" rel="noopener">Look up “' + esc(card.lookup) + '” in Te Aka ↗</a>';
		html += "</div>";
		return html;
	}

	function renderSession() {
		var cur = session.current;
		var card = cur.card;
		var topic = TOPIC_BY_ID[card.topic];
		var html = sessionHeader() + '<main class="s-body">';
		var tag = '<div class="s-tag">' + topic.icon + " " + esc(topic.mi) + (cur.item.retry ? ' · <span class="retry">try again</span>' : "") + "</div>";

		if (cur.ex === "intro") {
			html += tag + '<div class="s-kicker new-kicker">✨ New word</div>' +
				(card.pic ? '<div class="pic" aria-hidden="true">' + card.pic + "</div>" : "") +
				'<div class="big-word">' + blanks(card.mi) + "</div>" +
				'<div class="big-en">' + blanks(card.en) + "</div>" + detailBlock(card) +
				'<div class="s-foot"><button class="btn primary big" data-action="intro-ok">Got it</button></div>';
		} else if (cur.ex === "mc_mi" || cur.ex === "mc_en" || cur.ex === "pic") {
			var prompt = cur.ex === "mc_mi" ? card.mi : card.en;
			var kicker = cur.ex === "mc_mi" ? "What does this mean?" : cur.ex === "pic" ? "What's this in te reo?" : "How do you say this in te reo?";
			html += tag + '<div class="s-kicker">' + kicker + "</div>" +
				(cur.ex === "pic" ? '<div class="pic quiz-pic" role="img" aria-label="picture">' + card.pic + "</div>" :
					'<div class="big-word' + (cur.ex === "mc_en" ? " en" : "") + '">' + blanks(prompt) + "</div>") +
				'<div class="options">';
			cur.options.forEach(function (o, i) {
				var cls = "option";
				if (cur.answered) {
					if (o === cur.answer) cls += " correct";
					else if (o === cur.chosen) cls += " wrong";
					else cls += " dim";
				}
				html += '<button class="' + cls + '" data-action="mc" data-i="' + i + '"' + (cur.answered ? " disabled" : "") + ">" + blanks(o) + "</button>";
			});
			html += "</div>";
			if (cur.answered) html += feedback(cur);
		} else if (cur.ex === "flash") {
			html += tag + '<div class="s-kicker">Do you remember?</div>' +
				'<div class="big-word">' + blanks(card.mi) + "</div>";
			if (!cur.revealed) {
				html += '<div class="s-foot"><button class="btn primary big" data-action="reveal">Show answer</button></div>';
			} else if (!cur.answered) {
				html += '<div class="big-en">' + blanks(card.en) + "</div>" + detailBlock(card) +
					'<div class="s-foot"><p class="muted small center">How well did you know it?</p><div class="grades">' +
					'<button class="grade g0" data-action="grade" data-g="0">Forgot</button>' +
					'<button class="grade g1" data-action="grade" data-g="1">Hard</button>' +
					'<button class="grade g2" data-action="grade" data-g="2">Good</button>' +
					'<button class="grade g3" data-action="grade" data-g="3">Easy</button></div></div>';
			}
		} else if (cur.ex === "gen") {
			var q = cur.q;
			html += tag + '<div class="s-kicker">' + (cur.tiles ? "Build the answer" : "Choose the answer") + "</div>" +
				'<div class="gen-visual' + (q.many ? " many" : "") + '" aria-hidden="true">' + q.visual + "</div>" +
				(q.cue ? '<div class="gen-cue">' + esc(q.cue) + "</div>" : "") +
				(q.text ? '<div class="gen-text" lang="mi">' + esc(q.text) + "</div>" : "") +
				'<div class="gen-ask">' + esc(q.ask) + "</div>";
			if (!cur.tiles) {
				html += '<div class="options">';
				q.options.forEach(function (o, i) {
					var cls = "option";
					if (cur.answered) cls += o === q.answer ? " correct" : o === cur.chosen ? " wrong" : " dim";
					html += '<button class="' + cls + '" data-action="gmc" data-i="' + i + '"' + (cur.answered ? " disabled" : "") + ">" + esc(o) + "</button>";
				});
				html += "</div>";
			} else {
				html += '<div class="tile-line' + (cur.answered ? (cur.correct ? " good" : " bad") : "") + '">' +
					(cur.built.length ? cur.built.map(function (bi, k) {
						return '<button class="tile placed" data-action="untile" data-k="' + k + '"' + (cur.answered ? " disabled" : "") + ">" + esc(cur.bank[bi]) + "</button>";
					}).join("") : '<span class="muted small">Tap the words in order</span>') + "</div>" +
					(cur.answered ? "" : '<div class="tile-bank">' + cur.bank.map(function (w, i) {
						var used = cur.built.indexOf(i) !== -1;
						return '<button class="tile' + (used ? " used" : "") + '" data-action="tile" data-i="' + i + '"' + (used ? " disabled" : "") + ">" + esc(w) + "</button>";
					}).join("") + "</div>");
				if (!cur.answered) html += '<div class="s-foot"><button class="btn primary big" data-action="tiles-check"' + (cur.built.length ? "" : " disabled") + ">Check</button></div>";
			}
			if (cur.answered) html += genFeedback(cur);
		} else if (cur.ex === "type") {
			html += tag + '<div class="s-kicker">Type it in te reo</div>' +
				'<div class="big-word en">' + blanks(card.en) + "</div>" +
				'<form class="type-form" data-action="type-submit"><input id="type-input" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" lang="mi" placeholder="Type your answer"' +
				(cur.answered ? ' disabled value="' + esc(cur.typed) + '"' : "") + ">" +
				(cur.answered ? "" : '<div class="macrons">' + ["ā", "ē", "ī", "ō", "ū"].map(function (m) { return '<button type="button" class="chip" data-action="macron" data-m="' + m + '">' + m + "</button>"; }).join("") + "</div>" +
					'<div class="s-foot"><button class="btn primary big" type="submit">Check</button><button type="button" class="btn ghost" data-action="type-skip">I don\'t know</button></div>') +
				"</form>";
			if (cur.answered) html += feedback(cur);
		}
		html += "</main>";
		return html;
	}

	// Answer feedback is a panel pinned to the bottom of the screen, so
	// Continue is always in reach without scrolling.
	function genFeedback(cur) {
		var q = cur.q;
		var msg = cur.correct ? (cur.praise || (cur.praise = pick(["Ka pai!", "Tika!", "Tino pai!", "Ka rawe!"]))) : "Not quite. The answer:";
		var anim = cur.fbAnimated ? "" : " anim";
		cur.fbAnimated = true;
		return '<div class="feedback ' + (cur.correct ? "good" : "bad") + anim + '" role="status">' +
			'<div class="fb-top"><div class="fb-msg">' + msg + "</div></div>" +
			'<div class="fb-answer"><span><b>' + esc(q.ask) + " " + esc(q.answer) + "</b></span></div>" +
			'<div class="sayit-row">' + sayIt(q.sayText || q.answer, "How to say the answer") + "</div>" +
			'<p class="fb-note">' + esc(q.en) + "</p>" +
			(q.alts && q.alts.length ? '<p class="fb-note">Also correct: ' + esc(q.alts[0]) + "</p>" : "") +
			(cur.correct ? "" : q.rule ? '<p class="fb-note"><b>How to tell:</b> ' + esc(q.rule) + "</p>" : '<p class="fb-note">Pattern: ' + esc(cur.card.mi) + "</p>") +
			reportBlock(cur) +
			'<button class="btn primary big" data-action="next">Continue</button></div>';
	}

	function feedback(cur) {
		var card = cur.card;
		var msg;
		if (cur.correct && cur.variantNote) msg = "Almost! " + esc(cur.variantNote) + ":";
		else if (cur.correct && cur.macronSlip) msg = "Almost! Watch the macrons:";
		else if (cur.correct) msg = cur.praise || (cur.praise = pick(["Ka pai!", "Tika!", "Tino pai!", "Ka rawe!", "Koia kei a koe!"]));
		else msg = "Not quite. The answer:";
		var anim = cur.fbAnimated ? "" : " anim";
		cur.fbAnimated = true;
		return '<div class="feedback ' + (cur.correct ? (cur.macronSlip ? "almost" : "good") : "bad") + anim + '" role="status">' +
			'<div class="fb-top"><div class="fb-msg">' + msg + "</div>" +
			'<a class="teaka" href="' + teAkaUrl(card) + '" target="_blank" rel="noopener">Te Aka ↗</a></div>' +
			(card.pattern ? "" : '<div class="sayit-row fb-say">' + sayIt(card.mi, "How to say it") + "</div>") +
			'<div class="fb-answer">' + (card.pic ? '<span class="fb-pic" aria-hidden="true">' + card.pic + "</span>" : "") +
			"<span><b>" + blanks(card.mi) + "</b> — " + blanks(card.en) + "</span></div>" +
			(card.note ? '<p class="fb-note">' + esc(card.note) + "</p>" : "") +
			(card.ex ? '<p class="fb-note"><b>' + esc(card.ex) + "</b> — " + esc(card.exEn) + "</p>" : "") +
			reportBlock(cur) +
			'<button class="btn primary big" data-action="next">Continue</button></div>';
	}

	function renderSummary() {
		var acc = session.done ? Math.round(100 * session.right / session.done) : 0;
		var d = today();
		var html = '<main class="s-body summary">';
		html += '<div class="celebrate">' + (session.wrong === 0 && session.done >= 10 ? "💎" : session.goalJustMet ? "🎉" : "🌿") + "</div>" +
			"<h1>" + (session.goalJustMet ? "Daily goal done!" : "Lesson done!") + "</h1>" +
			'<div class="stat-row">' + stat("+" + session.xp, "XP") + stat(acc + "%", "accuracy") + stat(session.newWords, "new words") + "</div>";
		if (session.goalJustMet) {
			html += '<div class="banner">🔥 Streak: ' + plural(currentStreak(), "day") + (session.earnedFreeze ? " · ❄️ You earned a streak freeze!" : "") + "</div>";
			var p = DECK.proverbs[proverbIndex(todayKey())];
			html += '<section class="card proverb open reveal"><div class="eyebrow">Whakataukī o te rā — unlocked</div><p class="proverb-mi">' + esc(p[0]) + '</p><p class="proverb-en">' + esc(p[1]) + "</p></section>";
		} else if (!d.met) {
			html += '<p class="muted center">' + (state.settings.goal - d.reviews) + " more answers to reach today's goal.</p>";
		}
		if (session.cleared) html += '<p class="center">🎯 ' + plural(session.cleared, "mistake") + " fixed!</p>";
		if (!session.goalJustMet && Math.random() < 0.25) {
			// an occasional whakataukī, just as a tip — not something to learn
			var tipI = Math.floor(Math.random() * DECK.proverbs.length), tip = DECK.proverbs[tipI];
			html += '<section class="card proverb open tip"><div class="eyebrow">💡 Whakataukī</div><p class="proverb-mi">' + esc(tip[0]) + '</p><p class="proverb-en">' + esc(tip[1]) + "</p></section>";
		}
		(session.newAchievements || []).forEach(function (a) {
			html += '<div class="card achievement-pop"><span class="badge-icon">' + a.icon + "</span><div><div class=\"eyebrow\">Achievement unlocked</div><strong>" + esc(a.mi) + "</strong><br><span class=\"muted\">" + esc(a.en) + "</span></div></div>";
		});
		html += '<div class="s-foot"><button class="btn primary big" data-action="done">Done</button></div></main>';
		return html;
	}

	// ---------------------------------------------------------------------
	// Events
	// ---------------------------------------------------------------------
	function onMc(i) {
		var cur = session.current;
		if (cur.answered) return;
		cur.chosen = cur.options[i];
		var correct = cur.chosen === cur.answer;
		record(correct, correct ? 2 : 0, correct ? 10 : 2);
		render();
	}

	function onType(skip) {
		var cur = session.current;
		if (cur.answered) return;
		var input = document.getElementById("type-input");
		var typed = skip ? "" : (input ? input.value : "");
		if (!skip && !typed.trim()) { if (input) input.focus(); return; }
		cur.typed = typed;
		var t = normalise(typed);
		var answers = [cur.card.mi].concat(cur.card.alt).map(normalise);
		var exact = answers.indexOf(t) !== -1;
		var loose = !exact && answers.map(stripMacrons).indexOf(stripMacrons(t)) !== -1;
		var variant = null;
		if (!exact && !loose) {
			Object.keys(cur.card.variants || {}).forEach(function (v) {
				if (stripMacrons(normalise(v)) === stripMacrons(t)) variant = cur.card.variants[v];
			});
		}
		if (variant) {
			cur.macronSlip = true;
			cur.variantNote = variant;
			record(true, 1, 8);
		} else if (exact) {
			state.stats.typedPerfect++;
			record(true, 2, 15);
		} else if (loose) {
			cur.macronSlip = true;
			record(true, 1, 8);
		} else {
			record(false, 0, 2);
		}
		render();
	}

	function exportData() {
		var blob = new Blob([JSON.stringify(state, null, 1)], { type: "application/json" });
		var a = document.createElement("a");
		a.href = URL.createObjectURL(blob);
		a.download = "panana-backup-" + todayKey() + ".json";
		document.body.appendChild(a);
		a.click();
		setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
	}

	function importData(file) {
		var reader = new FileReader();
		reader.onload = function () {
			try {
				var s = JSON.parse(reader.result);
				if (!s || typeof s !== "object" || !s.cards || !s.days) throw new Error("bad");
				if (!confirm("Replace your current progress with this backup?")) return;
				localStorage.setItem(STORE_KEY, JSON.stringify(s));
				state = load();
				save();
				pushNow();
				toast("Backup restored.");
				render();
			} catch (e) {
				toast("That file isn't a Panana backup.");
			}
		};
		reader.readAsText(file);
	}

	root.addEventListener("click", function (e) {
		var el = e.target.closest("[data-action]");
		if (!el || el.tagName === "FORM") return;
		var a = el.getAttribute("data-action");
		switch (a) {
			case "tab":
				view = el.getAttribute("data-tab");
				topicView = null;
				koreroView = null;
				render();
				if (view === "ropu") { loadGroups().then(function () { refreshBoard(true); if (!session && view === "ropu") render(true); }); }
				else if (view === "home") refreshBoard();
				if (view === "more" && user && user.admin) loadAdmin();
				if (view === "more") loadPush();
				break;
			case "board": boardMetric = el.getAttribute("data-metric"); render(true); break;
			case "toggle-board":
				state.settings.hideFromBoard = !state.settings.hideFromBoard;
				save();
				pushNow();
				render(true);
				break;
			case "logout": logout(); break;
			case "pick-board": setBoard(el.getAttribute("data-id")); break;
			case "share-group": if (currentGroup()) shareGroup(currentGroup()); break;
			case "group-close": {
				var gc = currentGroup();
				api("POST", "groups/close", { id: gc.id, closed: !gc.closed }).then(function (r) { if (groupDone(r, r.ok && r.data.group.closed ? "Not taking new members." : "Open to new members.")) afterGroupChange(gc.id); });
				break;
			}
			case "group-newcode": {
				var gn = currentGroup();
				api("POST", "groups/newcode", { id: gn.id }).then(function (r) { if (groupDone(r, "New invite code ready — the old one stops working.")) afterGroupChange(gn.id); });
				break;
			}
			case "group-remove": {
				var gr = currentGroup(), who2 = el.getAttribute("data-u");
				dangerConfirm({ title: "Remove @" + who2 + " from “" + gr.name + "”?", body: "They'll leave this rōpū's board. Their account and progress are untouched.", word: who2, button: "Remove from rōpū" },
					function (done, d, fail) {
						api("POST", "groups/remove", { id: gr.id, username: who2 }).then(function (r) { if (!r.ok) return fail(r.data.error || "Couldn't remove."); done(); toast("Removed @" + who2 + "."); afterGroupChange(gr.id); });
					});
				break;
			}
			case "group-delete": {
				var gd = currentGroup();
				dangerConfirm({ title: "Delete “" + gd.name + "”?", body: "The rōpū and its board are deleted for everyone in it. Members keep their accounts and progress.", word: gd.name, button: "Delete rōpū" },
					function (done, d, fail) {
						api("POST", "groups/delete", { id: gd.id, confirm: d.word }).then(function (r) { if (!r.ok) return fail(r.data.error || "Couldn't delete."); done(); toast("Rōpū deleted."); boardId = ""; afterGroupChange(); });
					});
				break;
			}
			case "group-leave": {
				var gl = currentGroup();
				dangerConfirm({ title: "Leave “" + gl.name + "”?", body: gl.owner ? (gl.count > 1 ? "Someone else in the rōpū will take over running it. You can rejoin with the invite code." : "You're the only member, so the rōpū will be deleted.") : "You'll stop seeing its board. You can rejoin with the invite code.", word: "LEAVE", button: "Leave rōpū" },
					function (done, d, fail) {
						api("POST", "groups/leave", { id: gl.id }).then(function (r) { if (!r.ok) return fail(r.data.error || "Couldn't leave."); done(); toast("You've left “" + gl.name + "”."); boardId = ""; afterGroupChange(); });
					});
				break;
			}
			case "admin-group-delete": {
				var gid = el.getAttribute("data-id"), gname = el.getAttribute("data-name");
				dangerConfirm({ title: "Delete rōpū “" + gname + "”?", body: "Site admin: removes this rōpū for everyone in it. Their accounts are untouched.", word: gname, button: "Delete rōpū" },
					function (done, d, fail) {
						api("POST", "groups/delete", { id: gid, confirm: d.word }).then(function (r) { if (!r.ok) return fail(r.data.error || "Couldn't delete."); done(); toast("Rōpū deleted."); loadAdmin(); afterGroupChange(); });
					});
				break;
			}
			case "signout-others":
				api("POST", "account/signout-others", {}).then(function (r) {
					toast(r.ok ? "Signed out on every other device." : r.data.error || "Couldn't do that.");
				}).catch(function () { toast("Can't reach the server."); });
				break;
			case "syll": {
				var panel = document.getElementById(el.getAttribute("data-target"));
				if (panel) { panel.hidden = !panel.hidden; el.setAttribute("aria-expanded", String(!panel.hidden)); el.classList.toggle("on", !panel.hidden); }
				break;
			}
			case "strip-dismiss":
				try { localStorage.setItem(STRIP_KEY, "1"); } catch (e) {}
				var stripEl = root.querySelector(".install-strip"); if (stripEl) stripEl.remove();
				break;
			case "fb-kind": fbKind = el.getAttribute("data-kind"); render(true); break;
			case "report-open":
				session.current.reporting = true; render(true);
				var ta = root.querySelector("#report-form textarea"); if (ta) ta.focus();
				break;
			case "report-cancel": session.current.reporting = false; render(true); break;
			case "admin-fb": adminFeedbackAction(el.getAttribute("data-id"), el.getAttribute("data-do")); break;
			case "push-toggle": if (pushInfo && pushInfo.subscribed) pushOff(); else pushOn(); break;
			case "push-streak": pushPrefs({ streak: !pushInfo.streak }); break;
			case "push-weekly": pushPrefs({ weekly: !pushInfo.weekly }); break;
			case "push-test":
				api("POST", "push/test", {}).then(function (r) { toast(r.ok ? "Sent! It should arrive in a moment." : r.data.error || "Couldn't send — try turning reminders off and on."); })
					.catch(function () { toast("Can't reach the server."); });
				break;
			case "toggle-sound":
				state.settings.sound = !state.settings.sound;
				save();
				pushNow();
				render(true);
				if (state.settings.sound) sfx("correct");
				break;
			case "admin-newcode":
				if (confirm("Make a new invite code? The current one stops working straight away (existing members aren't affected).")) adminConfig({ newInvite: true }, "New invite code ready.");
				break;
			case "admin-closed": {
				var closing = !adminData.config.closed;
				adminConfig({ closed: closing }, closing ? "Sign-ups closed." : "Sign-ups open.");
				break;
			}
			case "admin-max": adminConfig({ max: +el.getAttribute("data-max") }, "Member limit updated."); break;
			case "admin-remove": {
				var who = el.getAttribute("data-u");
				dangerConfirm({
					title: "Remove @" + who + "?",
					body: "This deletes their account and all their progress, and signs them out on every device.",
					word: who,
					button: "Remove member",
				}, function (done) { adminRemove(who); done(); });
				break;
			}
			case "topic": topicView = el.getAttribute("data-topic"); render(); break;
			case "korero-new": view = "topics"; koreroView = { mode: "edit", kind: el.getAttribute("data-kind"), slot: el.getAttribute("data-slot") || "" }; render(); break;
			case "korero-open": view = "topics"; koreroView = { mode: "view", id: el.getAttribute("data-id") }; kpReset("read"); kp.id = koreroView.id; render(); break;
			case "korero-edit": koreroView = { mode: "edit", id: koreroView.id }; render(); break;
			case "korero-back": koreroView = koreroView && koreroView.mode === "edit" && koreroView.id ? { mode: "view", id: koreroView.id } : null; render(); break;
			case "korero-macron": {
				var fld = lastKoreroField || document.querySelector("#korero-form textarea[name=text]");
				if (fld) {
					var m1 = el.getAttribute("data-m"), a1 = fld.selectionStart != null ? fld.selectionStart : fld.value.length, b1 = fld.selectionEnd != null ? fld.selectionEnd : a1;
					fld.value = fld.value.slice(0, a1) + m1 + fld.value.slice(b1);
					fld.focus(); fld.setSelectionRange(a1 + 1, a1 + 1);
				}
				break;
			}
			case "korero-delete": {
				var kd = koreroById(koreroView.id);
				if (!kd) break;
				dangerConfirm({ title: "Delete “" + (kd.title || "this kōrero") + "”?", body: "It's removed from all your devices.", word: "DELETE", button: "Delete" }, function (done) {
					// keep a blank tombstone so another device's copy doesn't bring it back
					kd.deleted = true; kd.text = ""; kd.en = ""; kd.title = ""; kd.notes = ""; kd.updated = Date.now();
					save(); done(); koreroView = null; toast("Deleted."); render();
				});
				break;
			}
			case "kp-mode": kpReset(el.getAttribute("data-mode")); kp.id = koreroView.id; render(true); break;
			case "kp-word": kp.shown[+el.getAttribute("data-i")] = true; render(true); break;
			case "kp-show-all": kp.shown = {}; for (var wi2 = 0; wi2 < 4000; wi2++) kp.shown[wi2] = true; render(true); break;
			case "kp-hide-all": kp.shown = {}; render(true); break;
			case "kp-fade-more": kp.fade = Math.min(4, kp.fade + 1); kp.shown = {}; render(true); break;
			case "kp-en": kp.en = !kp.en; render(true); break;
			case "kp-reveal": kp.revealed = true; render(true); break;
			case "kp-next-line": kp.line++; kp.revealed = false; render(true); break;
			case "kp-restart": kp.line = 0; kp.revealed = false; render(true); break;
			case "kp-grade": { var kg = koreroById(koreroView.id); if (kg) { koreroGrade(kg, +el.getAttribute("data-g")); koreroView = null; render(); } break; }
			case "back": topicView = null; render(); break;
			case "start": startSession(el.getAttribute("data-mode"), el.getAttribute("data-topic")); break;
			case "quit": quitSession(); break;
			case "done": session = null; render(); break;
			case "intro-ok": sfx("tap"); finishIntro(); break;
			case "mc": onMc(+el.getAttribute("data-i")); break;
			case "reveal": session.current.revealed = true; render(); break;
			case "grade": {
				var g = +el.getAttribute("data-g");
				record(g > 0, g, [2, 5, 10, 10][g]);
				advance();
				break;
			}
			case "next": advance(); break;
			case "gmc": {
				var gq = session.current;
				if (gq.answered) break;
				gq.chosen = gq.q.options[+el.getAttribute("data-i")];
				var gok = gq.chosen === gq.q.answer;
				if (gok) state.stats.sentences = (state.stats.sentences || 0) + 1;
				record(gok, gok ? 2 : 0, gok ? 12 : 2);
				render(true);
				break;
			}
			case "tile": sfx("tap"); session.current.built.push(+el.getAttribute("data-i")); render(true); break;
			case "untile": session.current.built.splice(+el.getAttribute("data-k"), 1); render(true); break;
			case "tiles-check": {
				var tq = session.current;
				if (tq.answered) break;
				var made = tq.built.map(function (i) { return tq.bank[i]; }).join(" ");
				var tok = [tq.q.answer].concat(tq.q.alts || []).some(function (a) { return made === words(a).join(" "); });
				if (tok) state.stats.sentences = (state.stats.sentences || 0) + 1;
				record(tok, tok ? 2 : 0, tok ? 15 : 2);
				render(true);
				break;
			}
			case "type-skip": onType(true); break;
			case "macron": {
				var input = document.getElementById("type-input");
				if (input) {
					var s = input.selectionStart || input.value.length, en = input.selectionEnd || s;
					input.value = input.value.slice(0, s) + el.getAttribute("data-m") + input.value.slice(en);
					input.focus();
					input.setSelectionRange(s + 1, s + 1);
				}
				break;
			}
			case "setting":
				state.settings[el.getAttribute("data-name")] = +el.getAttribute("data-value");
				save();
				pushNow();
				render(true);
				break;
			case "export": exportData(); break;
			case "reset":
				dangerConfirm({
					title: "Reset all progress?",
					body: "This wipes every word you've learned, your streak, XP and achievements, on all your devices. Your account and your saved kōrero stay. Tip: export a backup first.",
					word: "RESET",
					button: "Reset everything",
				}, function (done) {
					var keepKorero = state.korero || [];
					state = defaultState();
					state.korero = keepKorero;
					save();
					pushNow();
					done();
					toast("Progress reset.");
					render();
				});
				break;
			case "delete-account":
				dangerConfirm({
					title: "Delete your account?",
					body: "This permanently deletes your account, progress, reminders and feedback, and signs you out everywhere.",
					word: "DELETE",
					password: true,
					button: "Delete my account",
				}, deleteAccount);
				break;
		}
	});

	// remember which kōrero box the macron buttons should type into
	var lastKoreroField = null;
	root.addEventListener("focusin", function (e) { if (e.target.closest && e.target.closest("#korero-form") && /TEXTAREA|INPUT/.test(e.target.tagName)) lastKoreroField = e.target; });

	root.addEventListener("submit", function (e) {
		e.preventDefault();
		var form = e.target;
		if (form.id === "fb-form") {
			var fd = formData(form);
			sendFeedback({ kind: fbKind, message: fd.message, about: fd.about || "" }, form);
		} else if (form.id === "report-form") {
			var rd = formData(form), ctxR = reportContext(session.current);
			sendFeedback({ kind: "correction", message: rd.message, about: ctxR.about, card: ctxR.card }, form);
		} else if (form.id === "korero-form") koreroSave(form);
		else if (form.id === "password-form") changePassword(form);
		else if (form.id === "admin-form") adminReset(form);
		else if (form.id === "group-create") {
			api("POST", "groups/create", { name: formData(form).name }).then(function (r) { if (groupDone(r, "🎉 “" + r.data.group.name + "” is ready — share the invite to get people in.")) afterGroupChange(r.data.group.id); });
		} else if (form.id === "group-join") {
			api("POST", "groups/join", { code: formData(form).code }).then(function (r) { if (groupDone(r, r.data.already ? "You're already in “" + r.data.group.name + "”." : "🎉 You've joined “" + r.data.group.name + "”!")) afterGroupChange(r.data.group.id); });
		} else if (form.id === "group-rename") {
			var gRen = currentGroup();
			api("POST", "groups/rename", { id: gRen.id, name: formData(form).name }).then(function (r) { if (groupDone(r, "Renamed.")) afterGroupChange(gRen.id); });
		}
		else onType(false);
	});

	root.addEventListener("change", function (e) {
		if (e.target.id === "import-file" && e.target.files[0]) importData(e.target.files[0]);
		if (e.target.id === "remind-time") pushPrefs({ time: e.target.value });
	});

	// Enter to continue after answering
	document.addEventListener("keydown", function (e) {
		if (!session || session.finished || !session.current) return;
		var cur = session.current;
		if (e.key === "Enter" && cur.answered && cur.ex !== "flash" && !cur.reporting) {
			e.preventDefault();
			advance();
		} else if (!cur.answered && (cur.ex === "mc_mi" || cur.ex === "mc_en" || cur.ex === "pic") && /^[1-4]$/.test(e.key)) {
			onMc(+e.key - 1);
		}
	});

	// Re-check the date when the app comes back to the foreground (phones keep
	// PWAs alive for days).
	var lastDay = todayKey();
	document.addEventListener("visibilitychange", function () {
		if (document.visibilityState === "hidden") {
			if (dirty) pushNow(true);
			return;
		}
		// back in the foreground: pick up progress from other devices
		pull().then(function () {
			if (todayKey() !== lastDay) {
				lastDay = todayKey();
				reconcileFreezes();
			}
			if (!session) render(true);
			refreshBoard();
		});
	});
	window.addEventListener("online", function () { offline = false; pull().then(function () { if (!session) render(true); }); });

	// ---------------------------------------------------------------------
	// Account & sync
	// Progress is kept on this device (works offline) and synced to the
	// server under your account. If two devices both changed, the copies are
	// merged rather than one overwriting the other.
	// ---------------------------------------------------------------------
	var API = "/api/reo/";
	var user = null;
	var offline = false;
	var dirty = false;
	var serverSavedAt = 0;
	var lastSync = 0;
	var pushTimer = null;
	var pushing = false;
	var pushAgain = false;

	function AuthError() { this.message = "auth"; }

	function api(method, path, body, keepalive) {
		var opts = { method: method, credentials: "same-origin", headers: {} };
		if (body !== undefined) {
			opts.headers["Content-Type"] = "application/json";
			opts.body = JSON.stringify(body);
			if (keepalive && opts.body.length < 60000) opts.keepalive = true;
		}
		return fetch(API + path, opts).then(function (r) {
			return r.json().catch(function () { return {}; }).then(function (data) {
				if (r.status === 401) { location.href = "/panana/login"; throw new AuthError(); }
				return { status: r.status, ok: r.ok, data: data };
			});
		});
	}

	function mergeStates(a, b) {
		if (!a) return b;
		if (!b) return a;
		var newer = (a.savedAt || 0) >= (b.savedAt || 0) ? a : b;
		var older = newer === a ? b : a;
		var m = JSON.parse(JSON.stringify(newer));
		var oc = older.cards || {};
		Object.keys(oc).forEach(function (id) {
			var o = oc[id], n = m.cards[id];
			if (!n || (o.right + o.wrong) > (n.right + n.wrong)) m.cards[id] = o;
		});
		var od = older.days || {};
		Object.keys(od).forEach(function (k) {
			var o = od[k], n = m.days[k];
			if (!n || o.reviews > n.reviews) m.days[k] = o;
			else if (o.met) n.met = true;
		});
		m.xp = Math.max(a.xp || 0, b.xp || 0);
		m.created = (a.created || "9") < (b.created || "9") ? a.created : b.created;
		(older.frozen || []).forEach(function (k) { if (m.frozen.indexOf(k) === -1) m.frozen.push(k); });
		(older.proverbs || []).forEach(function (k) { if (m.proverbs.indexOf(k) === -1) m.proverbs.push(k); });
		var oa = older.achievements || {};
		Object.keys(oa).forEach(function (k) { if (!m.achievements[k] || oa[k] < m.achievements[k]) m.achievements[k] = oa[k]; });
		m.korero = mergeKorero(a.korero, b.korero);
		var os = older.stats || {};
		Object.keys(os).forEach(function (k) {
			if (typeof os[k] === "number") m.stats[k] = Math.max(m.stats[k] || 0, os[k]);
			else if (os[k] > (m.stats[k] || "")) m.stats[k] = os[k];
		});
		return m;
	}

	function weekStart(key) { return addDays(key, -dayOfWeek(key)); }

	// What the group leaderboard shows about you.
	function summary() {
		var t = todayKey(), wk = weekStart(t), pk = addDays(wk, -7);
		var wx = 0, px = 0;
		for (var i = 0; i < 7; i++) {
			var d = state.days[addDays(wk, i)], e = state.days[addDays(pk, i)];
			if (d) wx += d.xp;
			if (e) px += e.xp;
		}
		var lm = "";
		Object.keys(state.days).forEach(function (k) { if (state.days[k].met && k > lm) lm = k; });
		var la = "";
		Object.keys(state.days).forEach(function (k) { if (state.days[k].reviews > 0 && k > la) la = k; });
		var td = state.days[t];
		return { xp: state.xp, wk: wk, wx: wx, px: px, st: currentStreak(), lm: lm, lr: solidCount(), la: la, h: !!state.settings.hideFromBoard,
			dk: t, dr: td ? td.reviews : 0, g: state.settings.goal };
	}

	function stripped(s) {
		var c = JSON.parse(JSON.stringify(s));
		delete c.savedAt;
		return JSON.stringify(c);
	}

	function pull() {
		if (!user) return Promise.resolve();
		return api("GET", "progress").then(function (r) {
			if (!r.ok) return;
			offline = false;
			var remote = r.data.state;
			serverSavedAt = r.data.savedAt || 0;
			if (!remote) {
				if (state.xp || Object.keys(state.cards).length) return push();
				return;
			}
			if (session) return; // don't swap state mid-lesson; the next push will merge
			var merged = mergeStates(state, remote);
			state = merged;
			saveLocal();
			lastSync = Date.now();
			if (stripped(merged) !== stripped(remote)) return push();
			dirty = false;
		}).catch(function (e) {
			if (!(e instanceof AuthError)) offline = true;
		});
	}

	function push(keepalive) {
		if (!user) return Promise.resolve();
		if (pushing) { pushAgain = true; return Promise.resolve(); }
		pushing = true;
		clearTimeout(pushTimer);
		var attempt = function (tries) {
			return api("PUT", "progress", { state: state, base: serverSavedAt, summary: summary() }, keepalive).then(function (r) {
				if (r.status === 409 && tries > 0) {
					state = mergeStates(state, r.data.state);
					serverSavedAt = r.data.savedAt;
					saveLocal();
					return attempt(tries - 1);
				}
				if (r.ok) {
					serverSavedAt = r.data.savedAt;
					state.savedAt = state.savedAt || serverSavedAt;
					dirty = false;
					offline = false;
					lastSync = Date.now();
				}
			});
		};
		return attempt(2).catch(function (e) {
			if (!(e instanceof AuthError)) offline = true;
		}).then(function () {
			pushing = false;
			if (pushAgain) { pushAgain = false; return push(); }
		});
	}
	function pushNow(keepalive) { return push(keepalive); }
	// While you're answering questions, sync a minute after the last change.
	function schedulePush() {
		clearTimeout(pushTimer);
		pushTimer = setTimeout(push, 60000);
	}

	function logout() {
		var go = function () {
			api("POST", "logout", {}).catch(function () {}).then(function () {
				try {
					localStorage.removeItem(STORE_KEY);
					localStorage.removeItem("reo.lastUser");
				} catch (e) {}
				location.href = "/panana/login";
			});
		};
		if (dirty) push().then(go); else go();
	}

	function formData(form) {
		var d = {};
		new FormData(form).forEach(function (v, k) { d[k] = String(v); });
		return d;
	}

	function changePassword(form) {
		var d = formData(form);
		api("POST", "password", { current: d.current, next: d.next }).then(function (r) {
			toast(r.ok ? "Password changed." : r.data.error || "Couldn't change password.");
			if (r.ok) form.reset();
		}).catch(function () { toast("Can't reach the server."); });
	}

	// A bottom sheet for things that can't be undone: explain, then make the
	// person type a word (and, if asked, their password) before the button works.
	function dangerConfirm(o, onConfirm) {
		var old = document.querySelector(".danger-sheet");
		if (old) old.remove();
		var wrap = document.createElement("div");
		wrap.className = "danger-sheet";
		wrap.innerHTML = '<div class="ds-backdrop" data-ds="cancel"></div>' +
			'<form class="ds-panel card" role="dialog" aria-modal="true" aria-labelledby="ds-title" autocomplete="off">' +
			'<h2 id="ds-title">⚠️ ' + esc(o.title) + "</h2>" +
			'<p class="small">' + esc(o.body) + "</p>" +
			'<p class="small"><b>This can\'t be undone.</b></p>' +
			'<label class="small"><span>Type <b class="ds-word">' + esc(o.word) + '</b> to confirm</span>' +
			'<input name="word" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off" required></label>' +
			(o.password ? '<label class="small"><span>Your password</span><input name="password" type="password" autocomplete="current-password" required></label>' : "") +
			'<p class="ds-error small" role="alert"></p>' +
			'<button class="btn danger-fill big" type="submit" disabled>' + esc(o.button) + "</button>" +
			'<button class="btn" type="button" data-ds="cancel">Cancel</button></form>';
		document.body.appendChild(wrap);
		var form = wrap.querySelector("form"), word = form.word, pass = form.password, go = form.querySelector("[type=submit]"), err = wrap.querySelector(".ds-error");
		function ready() {
			go.disabled = word.value.trim() !== o.word || (pass && !pass.value);
		}
		function close() { wrap.remove(); document.removeEventListener("keydown", onKey); }
		function onKey(e) { if (e.key === "Escape") close(); }
		form.addEventListener("input", ready);
		wrap.addEventListener("click", function (e) { if (e.target.getAttribute("data-ds") === "cancel") close(); });
		document.addEventListener("keydown", onKey);
		form.addEventListener("submit", function (e) {
			e.preventDefault();
			ready();
			if (go.disabled) return;
			go.disabled = true;
			err.textContent = "";
			onConfirm(close, { password: pass ? pass.value : "", word: word.value.trim() }, function (msg) {
				err.textContent = msg;
				ready();
			});
		});
		setTimeout(function () { word.focus(); }, 50);
	}

	function deleteAccount(close, d, fail) {
		api("POST", "account/delete", { password: d.password, confirm: d.word }).then(function (r) {
			if (!r.ok) { fail(r.data.error || "Couldn't delete your account."); return; }
			close();
			dirty = false;
			clearTimeout(pushTimer);
			try {
				localStorage.removeItem(STORE_KEY);
				localStorage.removeItem("reo.lastUser");
			} catch (e) {}
			unsubscribeLocalPush().then(function () { location.href = "/panana/login?deleted=1"; });
		}).catch(function () { fail("Can't reach the server."); });
	}

	// drop this browser's push subscription (the server copy is already gone)
	function unsubscribeLocalPush() {
		if (!("serviceWorker" in navigator) || !window.PushManager) return Promise.resolve();
		return Promise.race([
			navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); })
				.then(function (sub) { return sub && sub.unsubscribe(); }),
			new Promise(function (r) { setTimeout(r, 1500); }),
		]).catch(function () {});
	}

	function adminReset(form) {
		var d = formData(form);
		api("POST", "admin/reset", { username: d.username.trim().toLowerCase(), password: d.password }).then(function (r) {
			toast(r.ok ? "Password reset for " + d.username + "." : r.data.error || "Couldn't reset.");
			if (r.ok) form.reset();
		}).catch(function () { toast("Can't reach the server."); });
	}

	// ---------------------------------------------------------------------
	// Feedback & corrections
	// ---------------------------------------------------------------------
	var fbKind = "correction";
	var FB_KINDS = [["correction", "✏️ A word or answer is wrong"], ["bug", "🐞 Something's not working"], ["idea", "💡 An idea"]];

	function renderFeedbackCard() {
		return '<section class="card" id="feedback"><h2>💬 Feedback & corrections</h2>' +
			'<p class="muted small">Spotted a mistake, something broken, or have an idea? Tell us. Tip: you can also tap ⚑ Report after any answer.</p>' +
			'<div class="choices">' + FB_KINDS.map(function (k) {
				return '<button class="chip' + (fbKind === k[0] ? " active" : "") + '" data-action="fb-kind" data-kind="' + k[0] + '">' + k[1] + "</button>";
			}).join("") + "</div>" +
			'<form id="fb-form" class="mini-form">' +
			(fbKind === "correction" ? '<input name="about" maxlength="200" placeholder="Which word or question? (e.g. kerepi)">' : "") +
			'<textarea name="message" maxlength="1000" rows="4" required placeholder="' +
			(fbKind === "correction" ? "What's wrong, and what should it be?" : fbKind === "bug" ? "What happened, and what did you expect?" : "What would make Panana better?") + '"></textarea>' +
			'<button class="btn primary" type="submit">Send</button></form></section>';
	}

	function sendFeedback(data, form) {
		api("POST", "feedback", data).then(function (r) {
			if (!r.ok) return toast(r.data.error || "Couldn't send — try again.");
			toast("Ngā mihi! Thanks for helping improve Panana.");
			if (form) form.reset();
			if (session && session.current) { session.current.reporting = false; session.current.reported = true; render(true); }
		}).catch(function () { toast("Can't reach the server — try again when you're online."); });
	}

	// what the in-lesson ⚑ Report is about
	function reportContext(cur) {
		if (cur.q) return { about: cur.q.ask + " → " + cur.q.answer, card: cur.card.id };
		return { about: cur.card.mi + " — " + cur.card.en, card: cur.card.id };
	}
	function reportBlock(cur) {
		if (cur.reported) return '<p class="fb-note">⚑ Reported — ngā mihi!</p>';
		if (!cur.reporting) return '<button class="link-btn" data-action="report-open">⚑ Report a problem</button>';
		return '<form id="report-form" class="mini-form report-form"><textarea name="message" maxlength="1000" rows="3" required placeholder="What\'s wrong with this question or answer?"></textarea>' +
			'<div class="btn-row"><button class="btn" type="submit">Send report</button><button class="btn ghost" type="button" data-action="report-cancel">Cancel</button></div></form>';
	}

	// ---------------------------------------------------------------------
	// Reminders (push notifications)
	// ---------------------------------------------------------------------
	var pushInfo = null;   // server's view: { subscribed, time, streak, weekly }
	var pushBusy = false;
	function pushSupported() { return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }
	function isIOS() { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); }
	function isStandalone() { return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true; }
	function b64uToBytes(s) {
		s = s.replace(/-/g, "+").replace(/_/g, "/");
		while (s.length % 4) s += "=";
		var raw = atob(s), out = new Uint8Array(raw.length);
		for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
		return out;
	}
	function myTimeZone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Pacific/Auckland"; } catch (e) { return "Pacific/Auckland"; } }

	function loadPush() {
		if (!user || offline) return;
		api("GET", "push/status").then(function (r) {
			if (r.ok) { pushInfo = r.data; if (!session && view === "more") render(true); }
		}).catch(function () {});
	}

	function pushOn() {
		if (pushBusy) return;
		pushBusy = true;
		render(true);
		var prefs = { time: (pushInfo && pushInfo.time) || "19:30", streak: pushInfo ? !!pushInfo.streak : false, weekly: pushInfo ? !!pushInfo.weekly : false };
		// asking permission must start straight from the tap
		Notification.requestPermission().then(function (perm) {
			if (perm !== "granted") throw new Error(perm === "denied" ? "blocked" : "dismissed");
			return Promise.all([navigator.serviceWorker.ready, api("GET", "push/key")]);
		}).then(function (res) {
			var reg = res[0], key = res[1].data.publicKey;
			return reg.pushManager.getSubscription().then(function (sub) {
				return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
			});
		}).then(function (sub) {
			return api("POST", "push/subscribe", Object.assign({ subscription: sub.toJSON(), tz: myTimeZone() }, prefs));
		}).then(function (r) {
			if (!r.ok) throw new Error(r.data.error || "server");
			pushInfo = Object.assign({ subscribed: true }, prefs);
			toast("🔔 Reminders on. We'll nudge you at " + prettyTime(prefs.time) + ".");
		}).catch(function (e) {
			toast(e.message === "blocked" ? "Notifications are blocked for Panana — allow them in your phone's settings." :
				e.message === "dismissed" ? "No worries — reminders stay off." : "Couldn't turn reminders on on this device.");
		}).then(function () { pushBusy = false; render(true); });
	}

	function pushOff() {
		pushBusy = true;
		render(true);
		navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
			var endpoint = sub ? sub.endpoint : null;
			return (sub ? sub.unsubscribe() : Promise.resolve()).then(function () { return api("POST", "push/unsubscribe", endpoint ? { endpoint: endpoint } : {}); });
		}).catch(function () {}).then(function () {
			pushInfo = { subscribed: false };
			pushBusy = false;
			toast("Reminders off.");
			render(true);
		});
	}

	function pushPrefs(change) {
		Object.assign(pushInfo, change);
		render(true);
		api("POST", "push/prefs", Object.assign({ tz: myTimeZone() }, change)).catch(function () { toast("Can't reach the server."); });
	}

	function prettyTime(t) {
		var hm = (t || "19:30").split(":"), h = +hm[0];
		return ((h + 11) % 12 + 1) + ":" + hm[1] + (h < 12 ? "am" : "pm");
	}

	function renderReminders() {
		var html = '<section class="card"><h2>🔔 Reminders</h2>';
		if (!pushSupported()) {
			html += isIOS() && !isStandalone()
				? '<p class="small">To get practice reminders on iPhone, add Panana to your Home Screen first: tap <b>Share</b> → <b>Add to Home Screen</b>, then open Panana from that icon and come back here.</p>'
				: '<p class="muted small">This browser can\'t show notifications.</p>';
			return html + "</section>";
		}
		if (Notification.permission === "denied") {
			return html + '<p class="small">Notifications are blocked for Panana. Allow them in your phone\'s settings to turn reminders on.</p></section>';
		}
		var on = pushInfo && pushInfo.subscribed;
		html += '<div class="toggle-row"><span><b>Daily reminder</b><br><span class="muted small">Only if you haven\'t reached your goal yet</span></span>' +
			'<button class="chip' + (on ? " active" : "") + '" data-action="push-toggle"' + (pushBusy || !pushInfo ? " disabled" : "") + ">" + (pushBusy ? "…" : on ? "On" : "Off") + "</button></div>";
		if (on) {
			var opts = "";
			for (var h = 6; h <= 22; h++) ["00", "30"].forEach(function (m) { var v = String(h).padStart(2, "0") + ":" + m; opts += '<option value="' + v + '"' + (v === pushInfo.time ? " selected" : "") + ">" + prettyTime(v) + "</option>"; });
			html += '<div class="toggle-row"><span>Remind me at</span><select id="remind-time" class="time-select">' + opts + "</select></div>" +
				'<div class="toggle-row"><span>Streak at risk <span class="muted small">(9pm)</span></span><button class="chip' + (pushInfo.streak ? " active" : "") + '" data-action="push-streak">' + (pushInfo.streak ? "On" : "Off") + "</button></div>" +
				'<div class="toggle-row"><span>Weekly league result <span class="muted small">(Mon 9am)</span></span><button class="chip' + (pushInfo.weekly ? " active" : "") + '" data-action="push-weekly">' + (pushInfo.weekly ? "On" : "Off") + "</button></div>" +
				'<button class="btn" data-action="push-test">Send a test notification</button>';
		}
		return html + "</section>";
	}

	// ---------------------------------------------------------------------
	// Group admin (only shown to usernames listed in REO_ADMINS)
	// ---------------------------------------------------------------------
	var adminData = null; // { members, config }
	var adminError = "";

	var adminFb = null;
	function loadAdminFeedback() {
		api("GET", "admin/feedback").then(function (r) {
			if (r.ok) { adminFb = r.data.items; if (!session && view === "more") render(true); }
		}).catch(function () {});
	}
	function adminFeedbackAction(id, what) {
		if (what === "delete" && !confirm("Delete this report?")) return;
		api("POST", "admin/feedback", { id: id, action: what }).then(function (r) {
			if (!r.ok) return toast(r.data.error || "Couldn't update.");
			loadAdminFeedback();
		}).catch(function () { toast("Can't reach the server."); });
	}
	function renderAdminFeedback() {
		if (!adminFb) return '<p class="muted small">Loading feedback…</p>';
		var open = adminFb.filter(function (x) { return !x.done; }).length;
		var html = '<h3 class="members-title">Feedback <span class="muted small">' + open + " open · " + adminFb.length + " total</span></h3>";
		if (!adminFb.length) return html + '<p class="muted small">No reports yet.</p>';
		var label = { correction: "✏️ correction", bug: "🐞 problem", idea: "💡 idea" };
		html += '<ul class="members fb-list">';
		adminFb.slice(0, 30).forEach(function (x) {
			html += '<li class="member' + (x.done ? " done" : "") + '"><div class="member-main">' +
				'<div class="small"><span class="pill' + (x.kind === "bug" ? " warn" : "") + '">' + (label[x.kind] || x.kind) + "</span> <b>" + esc(x.n || x.u) + '</b> <span class="muted">· ' + esc((x.at || "").slice(0, 10)) + "</span></div>" +
				(x.about ? '<div class="small muted">About: ' + esc(x.about) + "</div>" : "") +
				'<div class="fb-msg-text">' + esc(x.message) + "</div>" +
				'<div class="btn-row tight">' + (x.done ? '<button class="btn danger-sm" data-action="admin-fb" data-do="reopen" data-id="' + esc(x.id) + '">Reopen</button>'
					: '<button class="btn danger-sm" data-action="admin-fb" data-do="done" data-id="' + esc(x.id) + '">✓ Done</button>') +
				'<button class="btn danger-sm" data-action="admin-fb" data-do="delete" data-id="' + esc(x.id) + '">Delete</button></div></div></li>';
		});
		return html + "</ul>";
	}

	var adminGroups = null;
	function loadAdmin() {
		loadAdminFeedback();
		api("GET", "admin/groups").then(function (r) { if (r.ok) { adminGroups = r.data.groups; if (!session && view === "more") render(true); } }).catch(function () {});
		api("GET", "admin/members").then(function (r) {
			if (!r.ok) { adminError = r.data.error || "Couldn't load members."; }
			else { adminData = r.data; adminError = ""; user.invite = r.data.config.invite; }
			if (!session && view === "more") render(true);
		}).catch(function () { adminError = "Can't reach the server."; if (view === "more") render(true); });
	}

	function adminConfig(change, okMsg) {
		api("POST", "admin/config", change).then(function (r) {
			if (!r.ok) return toast(r.data.error || "Couldn't save.");
			adminData.config = r.data.config;
			user.invite = r.data.config.invite;
			toast(okMsg);
			render(true);
		}).catch(function () { toast("Can't reach the server."); });
	}

	function adminRemove(username) {
		api("POST", "admin/remove", { username: username }).then(function (r) {
			if (!r.ok) return toast(r.data.error || "Couldn't remove.");
			toast("Removed @" + username + ".");
			if (board) board = board.filter(function (e) { return e.u !== username; });
			loadAdmin();
		}).catch(function () { toast("Can't reach the server."); });
	}

	function daysAgo(key) {
		if (!key) return "never";
		var t = todayKey();
		if (key === t) return "today";
		if (key === addDays(t, -1)) return "yesterday";
		var n = 0, k = key;
		while (k < t && n < 400) { k = addDays(k, 1); n++; }
		return n >= 400 ? "over a year ago" : n + " days ago";
	}

	function renderAdmin() {
		var html = '<section class="card admin"><h2>Group admin</h2>';
		if (!adminData) {
			html += '<p class="muted small">' + (adminError ? esc(adminError) : "Loading members…") + "</p></section>";
			return html;
		}
		var c = adminData.config, m = adminData.members;
		html += '<div class="admin-row"><div><div class="eyebrow">Invite code</div>' +
			(c.closed ? '<span class="muted">Sign-ups closed</span>' : c.invite ? '<code class="invite">' + esc(c.invite) + "</code>" : '<span class="muted">None set</span>') + "</div>" +
			'<button class="btn" data-action="admin-newcode">New code</button></div>' +
			'<p class="muted small">The site invite code: people who sign up with it join “Our class”. Any rōpū\'s own invite code also lets new people sign up. If a code gets shared too widely, make a new one — existing members keep their accounts.</p>' +
			'<div class="toggle-row"><span>Allow new sign-ups</span><button class="chip' + (c.closed ? "" : " active") + '" data-action="admin-closed">' + (c.closed ? "Closed" : "Open") + "</button></div>" +
			'<div class="toggle-row"><span>Member limit</span><span class="choices tight">' + [10, 25, 50].map(function (n) {
				return '<button class="chip' + (c.max === n ? " active" : "") + '" data-action="admin-max" data-max="' + n + '">' + n + "</button>";
			}).join("") + (([10, 25, 50].indexOf(c.max) === -1) ? '<button class="chip active">' + c.max + "</button>" : "") + "</span></div>";

		html += '<h3 class="members-title">Members <span class="muted small">' + m.length + " of " + c.max + "</span></h3>";
		if (m.length >= c.max) html += '<p class="banner warn small">The group is full — new sign-ups are blocked until you remove someone or raise the limit.</p>';
		html += '<ul class="members">';
		m.forEach(function (x) {
			var active = x.lastActive === todayKey();
			html += '<li class="member">' +
				'<span class="avatar">' + esc((x.name || x.username).charAt(0).toUpperCase()) + "</span>" +
				'<div class="member-main"><strong>' + esc(x.name) + "</strong> <span class=\"muted small\">@" + esc(x.username) + "</span>" +
				(x.admin ? ' <span class="pill">admin</span>' : "") + (x.hidden ? ' <span class="pill warn">hidden</span>' : "") +
				'<div class="muted small">Joined ' + (x.joined ? esc(x.joined.slice(0, 10)) : "?") + " · Last practised " + (active ? '<b class="good-text">today</b>' : daysAgo(x.lastActive)) + "</div>" +
				'<div class="muted small">' + x.xp + " XP · " + x.words + " words · 🔥 " + (x.lastMet >= addDays(todayKey(), -1) ? x.streak : 0) + "</div></div>" +
				(x.admin || x.username === user.username ? "" : '<button class="btn danger-sm" data-action="admin-remove" data-u="' + esc(x.username) + '">Remove</button>') +
				"</li>";
		});
		html += "</ul>";
		html += renderAdminFeedback();
		html += '<details><summary>All rōpū <span class="muted small">(' + (adminGroups ? adminGroups.length : "…") + ")</span></summary>" +
			(adminGroups ? '<ul class="members">' + adminGroups.map(function (g) {
				return '<li class="member"><div class="member-main"><strong>' + esc(g.name) + '</strong><div class="muted small">' + plural(g.count, "member") + " · owner @" + esc(g.owner) + "</div></div>" +
					'<button class="btn danger-sm" data-action="admin-group-delete" data-id="' + esc(g.id) + '" data-name="' + esc(g.name) + '">Delete</button></li>';
			}).join("") + "</ul>" : "") + "</details>";
		html += '<p class="small"><a href="/panana/voice-test/">🔊 Voice test (experimental)</a> — try a computer voice for te reo, no AI.</p>';
		html += '<details><summary>Reset a member\'s password</summary><form id="admin-form" class="mini-form">' +
			'<input name="username" autocapitalize="none" autocorrect="off" placeholder="Their username" required>' +
			'<input name="password" type="text" minlength="8" placeholder="New password (8+ characters)" required>' +
			'<button class="btn" type="submit">Reset password</button></form></details></section>';
		return html;
	}

	// ---------------------------------------------------------------------
	// Group leaderboard
	// ---------------------------------------------------------------------
	var board = null;      // the chosen board's member summaries from the server
	var boardAt = 0;
	var boardMetric = "week";
	var groups = null;     // rōpū this person is in
	var groupLimits = {};
	var BOARD_KEY = "panana.board";
	var boardId = (function () { try { return localStorage.getItem(BOARD_KEY) || ""; } catch (e) { return ""; } })();

	function currentGroup() { return (groups || []).filter(function (g) { return g.id === boardId; })[0] || null; }
	function setBoard(id) {
		boardId = id;
		try { localStorage.setItem(BOARD_KEY, id); } catch (e) {}
		board = null;
		refreshBoard(true);
		render(true);
	}
	function loadGroups() {
		if (!user || offline) return Promise.resolve();
		return api("GET", "groups").then(function (r) {
			if (!r.ok) return;
			groups = r.data.groups || [];
			groupLimits = r.data.limits || {};
			// default to your first rōpū; fall back to Everyone if you left the chosen one
			if (!boardId || (boardId !== "all" && !currentGroup())) {
				var nb = groups.length ? groups[0].id : "all";
				if (nb !== boardId) { boardId = nb; board = null; boardAt = 0; }
			}
		}).catch(function () {});
	}
	function refreshBoard(force) {
		if (!user || (!force && Date.now() - boardAt < 60000)) return;
		boardAt = Date.now();
		var ready = groups ? Promise.resolve() : loadGroups();
		ready.then(function () {
			var id = boardId || "all";
			return api("GET", "leaderboard" + (id === "all" ? "" : "?group=" + encodeURIComponent(id))).then(function (r) {
				if (id !== (boardId || "all")) return; // switched while loading
				if (!r.ok) { if (r.status === 404) { boardId = "all"; boardAt = 0; refreshBoard(true); } return; }
				board = r.data.members || [];
				checkWeekWin();
				if (!session && (view === "home" || view === "ropu")) render(true);
			});
		}).catch(function () {});
	}
	function boardName() { var g = currentGroup(); return g ? g.name : "Everyone"; }

	function boardRows() {
		var t = todayKey(), wk = weekStart(t), pwk = addDays(wk, -7), yest = addDays(t, -1);
		var mine = summary();
		mine.u = user.username;
		mine.n = user.name;
		var all = (board || []).filter(function (e) { return e.u !== user.username; }).concat([mine]);
		return all.map(function (e) {
			return {
				u: e.u,
				n: e.n || e.u,
				me: e.u === user.username,
				week: e.wk === wk ? e.wx : 0,
				last: e.wk === wk ? e.px : e.wk === pwk ? e.wx : 0,
				streak: e.lm && e.lm >= yest ? e.st : 0,
				words: e.lr || 0,
				xp: e.xp || 0,
				today: e.lm === t,
			};
		});
	}

	function ranked(metric) {
		return boardRows().sort(function (a, b) { return b[metric] - a[metric] || (a.me ? -1 : b.me ? 1 : 0); });
	}

	function lastWeekWinner() {
		var rows = ranked("last");
		if (rows.length < 2 || !rows[0].last || rows[0].last === rows[1].last) return null;
		return rows[0];
	}

	function checkWeekWin() {
		var w = lastWeekWinner();
		var pwk = addDays(weekStart(todayKey()), -7);
		if (w && w.me && state.stats.wonWeek !== pwk) {
			state.stats.weeksWon++;
			state.stats.wonWeek = pwk;
			checkAchievements();
			save();
			toast("🏆 You topped the group last week!");
		}
	}

	// One line for the home screen: where you stand this week.
	function standing() {
		if (!board) return "";
		var rows = ranked("week");
		if (rows.length < 2) return "";
		var i = 0;
		while (!rows[i].me) i++;
		var me = rows[i];
		var line;
		if (i === 0) {
			var gap = me.week - rows[1].week;
			line = gap > 0 ? "You're leading by " + gap + " XP over " + esc(rows[1].n) : "You're tied for first with " + esc(rows[1].n);
		} else {
			var ahead = rows[i - 1];
			line = "#" + (i + 1) + " of " + rows.length + " · " + (ahead.week - me.week || "a few") + " XP behind " + esc(ahead.n);
		}
		return '<button class="card standing" data-action="tab" data-tab="ropu"><span class="standing-icon">' + (i === 0 ? "🥇" : "🏅") + '</span><span><span class="eyebrow">' + esc(boardName()) + ' · this week</span><br>' + line + '</span><span class="chev">›</span></button>';
	}

	function joinLink(g) { return location.origin + "/panana/join/" + encodeURIComponent(g.code); }
	function renderGroupCard() {
		var g = currentGroup();
		if (!g) return '<section class="card"><h2>🌏 Everyone</h2><p class="muted small">Everyone using Panana who hasn\'t hidden themselves. For a private league with people you know, make a rōpū and share its invite.</p></section>';
		var html = '<section class="card group-card"><h2>' + esc(g.name) + '</h2><p class="muted small">' + plural(g.count, "member") + (g.owner ? " · you run this rōpū" : " · run by @" + esc(g.ownerName)) + (g.closed ? " · not taking new members" : "") + "</p>";
		if (!g.closed) {
			html += '<div class="invite-box"><div><div class="eyebrow">Invite code</div><code class="invite">' + esc(g.code) + '</code></div>' +
				'<button class="btn primary" data-action="share-group">📨 Share invite</button></div>' +
				'<p class="muted small">Friends tap the link, sign up (or sign in) and land in this rōpū. They can also type the code in the Join box.</p>';
		}
		if (g.owner) {
			html += '<details><summary>Manage rōpū</summary>' +
				'<form id="group-rename" class="mini-form"><input name="name" maxlength="40" value="' + esc(g.name) + '" required><button class="btn" type="submit">Rename</button></form>' +
				'<div class="toggle-row"><span>Taking new members</span><button class="chip' + (g.closed ? "" : " active") + '" data-action="group-close">' + (g.closed ? "Closed" : "Open") + "</button></div>" +
				'<div class="toggle-row"><span>Invite code shared too widely?</span><button class="btn" data-action="group-newcode">New code</button></div>' +
				'<h3 class="members-title">Members</h3><ul class="members">' + (g.members || []).map(function (u) {
					return '<li class="member"><span class="avatar">' + esc(u.charAt(0).toUpperCase()) + '</span><div class="member-main"><strong>@' + esc(u) + "</strong>" + (u === user.username ? ' <span class="pill">you</span>' : "") + "</div>" +
						(u === user.username ? "" : '<button class="btn danger-sm" data-action="group-remove" data-u="' + esc(u) + '">Remove</button>') + "</li>";
				}).join("") + "</ul>" +
				'<button class="btn danger" data-action="group-delete">Delete rōpū…</button></details>';
		}
		html += '<button class="btn" data-action="group-leave">Leave rōpū</button></section>';
		return html;
	}
	function renderGroupForms() {
		return '<section class="card"><h2>Ō rōpū <span class="muted small">Your rōpū</span></h2>' +
			'<form id="group-join" class="mini-form"><label class="small">Join with a code<input name="code" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="e.g. KAHA-7Q2M" required></label><button class="btn" type="submit">Join</button></form>' +
			'<form id="group-create" class="mini-form"><label class="small">Start a new rōpū<input name="name" maxlength="40" placeholder="e.g. Te Reo Tuesday, Whānau" required></label><button class="btn primary" type="submit">＋ Create rōpū</button></form>' +
			'<p class="muted small">Only people in a rōpū see its board. You can be in up to ' + (groupLimits.joined || 20) + " and run up to " + (groupLimits.owned || 5) + "; each holds " + (groupLimits.members || 50) + " people.</p></section>";
	}
	function groupDone(r, msg) {
		if (!r.ok) { toast(r.data.error || "Couldn't do that."); return false; }
		if (msg) toast(msg);
		return true;
	}
	function afterGroupChange(selectId) {
		groups = null;
		loadGroups().then(function () { if (selectId) setBoard(selectId); else { board = null; refreshBoard(true); render(true); } });
	}
	function shareGroup(g) {
		var link = joinLink(g), text = "Join my rōpū “" + g.name + "” on Panana and practise te reo Māori with me! " + link;
		if (navigator.share) { navigator.share({ title: "Panana · " + g.name, text: text, url: link }).catch(function () {}); return; }
		(navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () { toast("Invite link copied."); })
			.catch(function () { prompt("Copy this invite link:", link); });
	}
	// Arriving from an invite link: /panana/?join=CODE
	function handleJoinLink() {
		var m = /[?&]join=([A-Za-z0-9-]+)/.exec(location.search);
		if (!m || offline) return;
		var code = m[1];
		try { history.replaceState(null, "", location.pathname); } catch (e) {}
		api("POST", "groups/join", { code: code }).then(function (r) {
			if (!r.ok) { toast(r.data.error || "Couldn't join that rōpū."); return; }
			toast(r.data.already ? "You're already in “" + r.data.group.name + "”." : "🎉 You've joined “" + r.data.group.name + "”!");
			view = "ropu";
			afterGroupChange(r.data.group.id);
		}).catch(function () {});
	}

	function renderRopu() {
		var metrics = [["week", "This week"], ["streak", "Streaks"], ["words", "Words"], ["xp", "All-time"]];
		var units = { week: "XP", streak: "days", words: "words", xp: "XP" };
		var html = '<main class="page"><h1>Rōpū <span class="muted small">Your groups</span></h1>';
		// which board: each rōpū, then Everyone
		html += '<div class="choices board-pick" role="tablist">' + (groups || []).map(function (g) {
			return '<button class="chip' + (boardId === g.id ? " active" : "") + '" data-action="pick-board" data-id="' + esc(g.id) + '">' + esc(g.name) + "</button>";
		}).join("") + '<button class="chip' + (boardId === "all" || !boardId ? " active" : "") + '" data-action="pick-board" data-id="all">🌏 Everyone</button></div>';
		var w = lastWeekWinner();
		if (w) html += '<div class="banner">🏆 Last week: <b>' + esc(w.n) + "</b> won with " + w.last + " XP" + (w.me ? " — that's you!" : "") + "</div>";
		html += '<div class="choices">' + metrics.map(function (m) {
			return '<button class="chip' + (boardMetric === m[0] ? " active" : "") + '" data-action="board" data-metric="' + m[0] + '">' + m[1] + "</button>";
		}).join("") + "</div>";

		if (!board) {
			html += '<p class="muted">' + (offline ? "You're offline — the leaderboard will load when you reconnect." : "Loading…") + "</p>";
		} else {
			var rows = ranked(boardMetric);
			html += '<ol class="board">';
			rows.forEach(function (r, i) {
				var rank = r[boardMetric] > 0 && i < 3 ? ["🥇", "🥈", "🥉"][i] : String(i + 1);
				html += '<li class="row' + (r.me ? " me" : "") + '"><span class="rank">' + rank + "</span>" +
					'<span class="avatar">' + esc(r.n.charAt(0).toUpperCase()) + "</span>" +
					'<span class="who"><strong>' + esc(r.n) + (r.me ? ' <span class="muted small">(you)</span>' : "") + "</strong>" +
					(r.today ? '<span class="pill">✓ practised today</span>' : r.streak ? '<span class="pill warn">🔥 streak at risk</span>' : "") + "</span>" +
					'<span class="score"><strong>' + r[boardMetric] + "</strong><small>" + units[boardMetric] + "</small></span></li>";
			});
			html += "</ol>";
			if (rows.length < 2) html += '<p class="muted">It\'s just you so far. Share your rōpū invite below to get a league going.</p>';
			if (boardMetric === "week") {
				var left = 7 - dayOfWeek(todayKey());
				html += '<p class="muted small center">The weekly league resets on Monday · ' + (left === 1 ? "last day!" : left + " days left") + "</p>";
			}
		}
		html += state.settings.hideFromBoard
			? '<p class="muted small center">🙈 You\'re hidden from every board — others can\'t see you. <button class="link-btn" data-action="toggle-board">Show me again</button></p>'
			: '<p class="muted small center">Rather practise privately? <button class="link-btn" data-action="toggle-board">Hide me from the boards</button></p>';
		html += renderGroupCard() + renderGroupForms();
		html += "</main>";
		return html;
	}

	// ---------------------------------------------------------------------
	// Start-up: who's signed in, load their progress, then sync.
	// ---------------------------------------------------------------------
	function boot() {
		api("GET", "me").then(function (r) {
			if (!r.ok) throw new Error("server");
			return r.data;
		}).catch(function (e) {
			if (e instanceof AuthError) throw e;
			offline = true; // no connection: carry on with what's on this device
			var cached = null;
			try { cached = JSON.parse(localStorage.getItem("reo.lastUser")); } catch (x) {}
			if (!cached) throw new Error("offline");
			return cached;
		}).then(function (me) {
			user = me;
			try { localStorage.setItem("reo.lastUser", JSON.stringify(me)); } catch (x) {}
			STORE_KEY = "reo.v1." + me.username;
			try {
				// adopt progress saved before accounts existed
				if (!localStorage.getItem(STORE_KEY) && localStorage.getItem("reo.v1")) {
					localStorage.setItem(STORE_KEY, localStorage.getItem("reo.v1"));
					localStorage.removeItem("reo.v1");
				}
			} catch (x) {}
			state = load();
			return offline ? null : pull();
		}).then(function (r) {
			if (!state.levelOpen) state.levelOpen = currentLevel();
			return r;
		}).then(function () {
			reconcileFreezes();
			render();
			loadGroups().then(function () { refreshBoard(true); handleJoinLink(); });
		}).catch(function (e) {
			if (e instanceof AuthError) return;
			root.innerHTML = '<main class="page"><h1>Panana</h1><p>You\'re offline and haven\'t signed in on this device yet. Connect to the internet and try again.</p></main>';
		});
	}

	// ---------------------------------------------------------------------
	// Boot
	// ---------------------------------------------------------------------
	boot();

	if ("serviceWorker" in navigator && location.protocol !== "file:") {
		window.addEventListener("load", function () {
			navigator.serviceWorker.register("sw.js").catch(function () {});
		});
	}

	// test hook
	window.__reo = { state: function () { return state; }, syllables: syllableText, mistakes: function () { return mistakeCards().map(function (c) { return c.id; }); }, lastSound: function () { return sfx.last; }, generate: function (id) { return generate(CARD_BY_ID[id]); }, genAvailable: function (id) { return genAvailable(CARD_BY_ID[id]); }, pickExercise: function (id, item) { return pickExercise(CARD_BY_ID[id], item || { kind: "review" }); }, distractors: function (id, f) { return distractors(CARD_BY_ID[id], f); }, mergeStates: mergeStates, summary: summary, pushNow: pushNow, CARDS: CARDS, schedule: schedule, addDays: addDays, currentStreak: currentStreak };
})();
