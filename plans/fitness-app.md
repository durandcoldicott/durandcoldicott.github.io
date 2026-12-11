# Training app plan: durand.nz/train

A private, phone-first training app on durand.nz. It reads Garmin data automatically, plans training toward key events, adjusts the plan as the body responds, and charts real fitness markers over time. It costs nothing to run (no Strava Premium, no TrainingPeaks).

Goal: build it over Dec 2026 to Jan 2027 so that 2027 training runs on it from the first base block.

---

## 1. The big decisions

### 1.1 Getting Garmin data: use intervals.icu as the bridge

| Option | Auto-sync on upload | HRV / sleep / RHR | Cost | Verdict |
|---|---|---|---|---|
| **intervals.icu** (Garmin is an official partner; has a personal API key) | Yes. Garmin pushes to intervals.icu within minutes | Yes (wellness sync) | Free (optional supporter tier) | **Use this** |
| Garmin Connect Developer Program (Activity/Health API) | Yes (push to your URL) | Yes | Free, but needs an approved business application. Individuals are often turned down | Apply in parallel; switch later if approved |
| Unofficial `garminconnect` Python library | No (you have to poll with your Garmin password) | Yes | Free | Breaks when Garmin changes its login, grey area under Garmin's terms, needs a machine that's always on. Avoid |
| Strava free API | Yes (webhook) | No | Free | Loses HRV and sleep, which the adaptive part needs. Skip |

intervals.icu also does two jobs we'd otherwise have to build:
- It computes fitness (CTL), fatigue (ATL), form (TSB), eFTP, pace and power curves, and decoupling for every activity.
- **Planned workouts written to its calendar sync to Garmin Connect and onto the watch.** So the app plans the session and it appears on the wrist the next morning.

The app is still your own: intervals.icu is only the data pipe. Every activity and wellness record is copied into your own database, so the history and the plan logic don't depend on it.

> Check first (Phase 0): confirm the intervals.icu API still offers activities, wellness and events with a personal API key, and whether webhooks are available to personal keys. If they aren't, poll every 15 minutes. The site already has a 15-minute cron for Panana, so polling is free and simple.

### 1.2 Hosting: a separate Worker, like We Hungry

The site already sends `/wehungry` to its own Worker (`recipe-vault`) through a service binding. Do the same here:

- New Worker **`train`** in its own **private** GitHub repo, e.g. `Desktop\train-app`. This website repo is **public**, so training data, health notes and the plan logic shouldn't live in it.
- `durand.nz/train/*` → service binding `TRAIN` → `train` Worker. That's about 5 lines in `_worker.js` and `wrangler.toml`.
- Storage: **Cloudflare D1** (SQLite) rather than KV. This is time-series data you'll want to query by date range, and the free tier covers it easily.
- Front end: a PWA (installable from Safari or Chrome to the home screen), the same approach as Panana.

### 1.3 Password protection: Cloudflare Access in front, app login behind

Two layers:

1. **Cloudflare Access** (Zero Trust, free up to 50 users) on `durand.nz/train*`. Only your email gets in, with a one-time PIN or Google login, and a session that lasts up to a month. The request never reaches the Worker unless it passes, so the app code can't leak data through a bug.
2. Inside the Worker, verify the `Cf-Access-Jwt-Assertion` header (Access's signed token) and reject anything without it. That covers someone hitting the Worker's `*.workers.dev` URL directly. Turn `workers_dev = false` too.

Fallback if Access is annoying in a home-screen PWA: copy Panana's login (PBKDF2 password hash plus an HttpOnly session cookie, `worker/panana.js` lines ~160-205) and keep only a single user. Either way: `noindex`, and leave it out of `sitemap.xml`.

---

## 2. Architecture

```
Garmin watch ──► Garmin Connect ──► intervals.icu ──(API: poll every 15 min, or webhook)──► train Worker (cron)
                                          ▲                                                    │
                                          │ planned workouts                                   ▼
                                          └──────────────────────────── plan engine ◄──── D1 database
                                                                             │
Phone (PWA at durand.nz/train) ◄── Cloudflare Access ◄── durand.nz Worker ◄──┘  + morning push notification
```

### 2.1 Data model (D1)

| Table | What's in it |
|---|---|
| `activities` | id, date, sport, duration, distance, elevation, avg/max HR, avg/NP power, pace, training load (TSS-like), intensity factor, decoupling %, efficiency factor, RPE, notes, raw JSON |
| `wellness` | date, HRV (rMSSD, overnight), resting HR, sleep hours and score, weight, Body Battery or stress if available, plus subjective: soreness, fatigue, mood, motivation (1-5) |
| `daily_load` | date, CTL, ATL, TSB, ramp rate, ACWR, monotony, strain |
| `markers` | date, marker, value, source (`test`, `race`, `derived`, `garmin`). Examples: FTP, threshold pace, CSS, VO2max estimate, 5k time |
| `events` | name, date, sport, priority **A/B/C**, distance, goal (time or finish), notes |
| `phases` | event_id, phase (`base`/`build`/`peak`/`taper`/`race`/`recovery`), start, end, weekly load target range |
| `planned_sessions` | date, sport, type (easy, long, tempo, threshold, VO2, strength, rest), target load, duration, structured steps (JSON), status (`planned`/`done`/`missed`/`swapped`), pushed_to_garmin_at |
| `adjustments` | date, rule fired, inputs (readiness numbers), what changed, reason in plain English. **This is the audit trail, so you can always see why the plan changed.** |
| `settings` | zones, thresholds, available days/hours per week, sports, rest-day preference |

### 2.2 Worker routes

- `GET /train/` the app shell (PWA)
- `GET /train/api/today` today's session plus readiness and why
- `GET /train/api/dashboard?from&to` chart data
- `GET|POST /train/api/events` add or edit A/B/C events (this regenerates the phases)
- `POST /train/api/checkin` morning subjective check-in (10 seconds: 4 sliders)
- `POST /train/api/sessions/:id` mark done, swap, skip, add RPE
- `POST /train/api/sync` manual "sync now"
- `scheduled()` every 15 min: pull new activities and wellness → recompute load → run the adaptive rules → push changed sessions to intervals.icu → Garmin

---

## 3. The planning engine: rolling, not rigid

### 3.1 Three layers

1. **Macro (from events).** For each A event, work backward from race day: taper (1-3 weeks, by distance), peak, build, base. B events get a mini-taper (3-5 days); C events are trained through. Overlapping events are merged by priority. This layer only sets **phases and weekly load ranges**, never fixed daily sessions.
2. **Meso (blocks).** 3:1 or 2:1 load:recovery weeks (2:1 if recovery markers say you need it). The weekly load target ramps by about 5-8% of CTL per week, capped by a max ramp rate.
3. **Micro (the next 7-10 days only).** Concrete sessions are generated for a short rolling window and regenerated every night, so the plan always reflects your actual fitness and fatigue.

### 3.2 Daily readiness (each morning, after the overnight wellness sync)

Score each signal against your **own** baseline, not population norms:

| Signal | "Fine" | Amber | Red |
|---|---|---|---|
| HRV (7-day rolling mean of ln rMSSD vs 60-day normal range) | inside range | below by about 0.5 SD | below by 1 SD or more, or 3+ days trending down |
| Resting HR vs 30-day mean | within +3 bpm | +3 to +5 | +5 or more |
| Sleep (3-night average) | at or above your target | -1 h | -2 h, or a poor score 2 nights running |
| ACWR (7-day / 28-day load) | 0.8-1.3 | 1.3-1.5 | above 1.5 |
| TSB / form | above -20 | -20 to -30 | below -30 |
| Subjective (soreness, fatigue, mood) | 3 or better | a 2 | any 1, or "niggle" ticked |
| Recent session RPE vs planned | matches | harder than planned twice | harder than planned 3 times, or failed intervals |

The thresholds live in `settings` so they can be tuned once real data shows what's normal for you.

### 3.3 Adjustment rules (each one logged to `adjustments`)

- **All green:** run the plan. If green for 2+ weeks and key sessions were hit at or under the planned RPE, **progress**: +5% load next week or raise the interval targets.
- **One amber:** keep the session but cap intensity (threshold becomes tempo, VO2 becomes threshold).
- **Two or more amber, or one red:** today becomes easy aerobic or rest. Move the key session up to 2 days later. If it can't fit, drop it and don't cram it in.
- **Red for 3+ days, or ACWR above 1.5:** insert an unplanned recovery week, shift the block back, and recompute the macro. Warn you if an A event is now at risk.
- **Missed sessions:** never "make up" volume. Re-plan the rest of the week to the remaining load target.
- **Under-loaded** (ACWR below 0.8 for 10+ days, not in taper): add volume back gradually.
- **Illness or injury toggle:** freeze the plan, then return-to-training ramp at 50% → 75% → 100% over about 2 weeks.
- **Plateau detection:** if markers (eFTP, threshold pace, efficiency factor) are flat for 6+ weeks in build, change the stimulus (e.g. swap VO2 work for threshold-heavy work) rather than adding more of the same.

### 3.4 Optional AI weekly review

Each Sunday, send the week's numbers and the `adjustments` log to Claude, using the API key the site already has for the concierge. Get back a short plain-English review and suggestions for next week. **The rules engine stays in charge.** The AI explains and suggests; it doesn't change the plan without you tapping "accept".

---

## 4. Fitness markers to track and chart

Chart each over time with event dates marked as vertical lines, so it's clear whether a block worked:

- **Load:** CTL (fitness), ATL (fatigue), TSB (form) as the classic performance chart, plus weekly hours and load by sport.
- **Aerobic engine:** efficiency factor (pace or power per heartbeat) on easy sessions, aerobic decoupling on long sessions (under 5% means aerobically fit for that duration), and the Garmin VO2max estimate.
- **Thresholds:** eFTP (bike), threshold pace or critical speed (run), CSS (swim, if relevant).
- **Best efforts:** power- and pace-duration curves, this season against last season and all-time.
- **Recovery:** HRV with its normal band, resting HR, sleep. Weight if you want it.
- **Benchmark tests:** a test every 6-8 weeks (e.g. 20-min FTP, 5k time trial, 30-min run test). Scheduled automatically at the end of recovery weeks, and the results update zones automatically.
- **Races:** result against goal, and against predicted (from markers).

Optional later: activity route maps (Leaflet with OpenStreetMap tiles) and a heatmap of everywhere you've trained.

---

## 5. Phone screens

1. **Today:** readiness (green/amber/red with the reason), today's session (already on the watch), and the 10-second check-in.
2. **Week:** 7-10 days ahead. Drag to swap days. Shows the load target against what's planned.
3. **Season:** timeline of events and phases, CTL projection toward each A event.
4. **Trends:** the marker charts above.
5. **Events:** add or edit A/B/C races and goals.
6. **Log:** every automatic plan change and why.

Morning push notification (reusing Panana's web-push code): "Amber today, HRV is low. Threshold swapped to an easy 45 min."

---

## 6. Build phases (on the home PC)

Each phase ends with something usable on the phone.

| # | Phase | Done when |
|---|---|---|
| 0 | **Setup (~1 hour, by hand):** intervals.icu account already exists. Check in its Settings: Garmin is connected with activities **and wellness** (HRV, sleep, resting HR) syncing; the option to send planned workouts to Garmin is on; history goes back at least a year (request an older Garmin import if not); zones and thresholds are roughly right. Then copy the API key and athlete ID (Settings → Developer Settings). Cloudflare: create the D1 database `train`, create the Access application for `durand.nz/train*`. Create the private GitHub repo `train-app`. Apply to the Garmin Developer Program (optional, in parallel). | Wellness and a year of history visible in intervals.icu; API key saved |
| 1 | **Skeleton:** `train` Worker plus the service binding from durand.nz, Access JWT check, empty PWA, D1 schema and migrations. | `durand.nz/train` asks you to log in, then shows "hello" |
| 2 | **Ingest:** backfill all history, then the 15-minute cron sync for activities and wellness. Compute `daily_load`. | New ride or run appears within 15 min of the Garmin upload |
| 3 | **Trends:** dashboard charts for section 4. | You can see a year of CTL, HRV and EF |
| 4 | **Events and macro:** add events, auto phases, weekly targets, season view. | 2027 A/B/C events entered and phases shown |
| 5 | **Sessions:** session library (templates per sport and phase) → generate the 7-10 day window → push to intervals.icu → watch. | Tomorrow's workout is on the watch |
| 6 | **Adaptive:** morning check-in, readiness scoring, rules, adjustment log, morning push. | A low-HRV morning automatically softens the day |
| 7 | **Polish:** benchmark-test scheduling, plateau detection, AI weekly review, maps. | |

Phases 0-3 alone are already more useful than free Strava. Aim to have 0-5 done before January base training starts and 6 within the first month, when there's enough baseline data to calibrate it.

### Prompt to start on the home PC

> Read `plans/fitness-app.md` in my durandcoldicott.github.io repo. Create a new private repo `train-app` (a Cloudflare Worker named `train` with D1) and do Phase 1, following how `recipe-vault` / We Hungry is wired to durand.nz.

---

## 7. Things to decide before Phase 4

1. **Sports:** run only, bike only, triathlon, or mixed (e.g. trail plus MTB)? This decides which load model and session library to build first.
2. **2027 events:** which ones, and which are A races?
3. **Time available:** typical hours per week, which days are long-session days, and fixed rest days.
4. **Watch model:** check it supports HRV Status / overnight HRV and structured workouts.
5. **Strength or mobility:** plan it too, or just log it?
6. **Current baselines:** any recent FTP or 5k / 10k time? If not, Phase 5 schedules a test week first.

## 8. Costs and risks

- **Cost:** $0. Cloudflare Workers, D1 and Access free tiers, intervals.icu free tier. The optional AI review costs cents a month on the existing API key.
- **intervals.icu changes or goes away:** every record is stored in D1, so only the pipe would need replacing (Garmin Developer API, or FIT file upload).
- **Medical:** the rules are conservative by design, but they're heuristics and not medical advice. Chest pain or a fever means rest, whatever the app says.
