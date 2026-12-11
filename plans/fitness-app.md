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
| `session_matches` | planned_session_id, activity_id (or manual log id), credit 0-1 per bucket (aerobic, intensity, sport-specific, strength), how it was matched (`auto`, `confirmed`, `manual`) |
| `manual_logs` | date, activity (golf, surf, gym, garden...), duration, RPE 1-10, notes. For things done without the watch |
| `xp_ledger` | date, points, reason, source (session, check-in, streak, badge). Append-only, so totals can always be recomputed |
| `badges` | badge id, earned date, the activity or marker that earned it |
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
- **Missed sessions:** never "make up" volume. Re-plan the rest of the week to the remaining load target. Anything else you did that day counts toward it (see 3.5).
- **Under-loaded** (ACWR below 0.8 for 10+ days, not in taper): add volume back gradually.
- **Illness or injury toggle:** freeze the plan, then return-to-training ramp at 50% → 75% → 100% over about 2 weeks.
- **Plateau detection:** if markers (eFTP, threshold pace, efficiency factor) are flat for 6+ weeks in build, change the stimulus (e.g. swap VO2 work for threshold-heavy work) rather than adding more of the same.

### 3.4 Optional AI weekly review

Each Sunday, send the week's numbers and the `adjustments` log to Claude, using the API key the site already has for the concierge. Get back a short plain-English review and suggestions for next week. **The rules engine stays in charge.** The AI explains and suggests; it doesn't change the plan without you tapping "accept".

### 3.5 Life happens: substitutions and partial credit

You'll miss sessions and do other things instead. The plan should treat **any** movement as training that counts for something, not as a missed session plus an unrelated extra.

**Every activity has a load, whatever the sport.** Garmin records heart rate for golf, walks, hikes, surfing, gym and so on, and intervals.icu turns that into a training load. Done without the watch? A 10-second manual log (activity, minutes, RPE) gives a session-RPE load (minutes × RPE), the standard way to measure training without data.

**Each planned session is split into what it's for**, and a substitute earns credit only for the parts it actually trains:

| Bucket | Example sessions | What can stand in for it |
|---|---|---|
| Aerobic volume | easy run, endurance ride, long session | almost anything sustained: walking golf, hike, gravel or MTB ride |
| Intensity | threshold, VO2, hill reps | only hard efforts of a similar length. A punchy MTB ride or a steep, fast hike counts in part |
| Sport-specific | run time on feet, bike time in the saddle | only that sport, except that hiking gives partial run credit (time on feet, descending) |
| Strength | gym, core | gym; steep hiking with a pack, in part |

**Worked example: planned 30 min easy run, actually played 4 h of golf, walking.**
- About 4 h of low-intensity walking at a raised heart rate: roughly 1.5-2.5× the run's load, depending on your heart rate.
- Aerobic volume: **100% credit** (capped at 100%).
- Run-specific: **0%**. The engine notes a small run-volume gap and adds 5-10 min to an easy run later in the week if readiness allows. It never doubles up.
- Fatigue: the extra load counts toward ATL, so if your legs are tired tomorrow, tomorrow's readiness reflects it.
- Gamification: the session counts as **done (substituted)**, the streak holds, and you get a *Life Happens* credit (section 5).

**Matching is automatic, with one tap to fix.** An activity on the same day as a planned session (or the day after) is matched to it. If it's a different sport, the app asks "Did this replace your run?" with yes as the default, and a wrong guess is one tap to undo.

**Rules that stop this being gamed:**
- A substitute can't stand in for a **key session** (the week's 1-2 intensity sessions or the long session). Those are moved, not ticked off.
- Credit is capped at 100% per session. Four hours of golf doesn't pay off next week's sessions too.
- In the last 3 weeks before an A event, sport-specific sessions can't be substituted at all.
- Weekly totals come from what you actually did, so the plan always reflects reality whatever's been ticked.

### 3.6 Your sports: running, hiking, golf, cycling (MTB / gravel)

How each one fits in:

| Sport | Role in the plan | How its load is measured | Planned by the app? |
|---|---|---|---|
| **Running** | Main sport for specific fitness. Also the most injury-prone, because of impact | Pace-based load (rTSS from threshold pace), falling back to heart rate on trails | Yes: easy, long, strides, tempo, threshold, hills, VO2 |
| **Cycling** (gravel / MTB) | The biggest aerobic engine with low impact, so most extra volume can come from here | Power if there's a power meter, otherwise heart rate | Yes: endurance gravel rides, sweet spot or tempo, MTB rides counted as mixed intensity |
| **Hiking** | Long, low-intensity days with lots of climbing. Builds legs and durability for trail running | Heart rate, plus vertical metres | Yes: as the "long day" option in base and build, especially before hilly events |
| **Golf** | Life, not training, but walking 18 holes is real aerobic volume | Heart rate (or manual log if no watch) | No. **Enter regular golf as fixed commitments** (e.g. Saturday mornings) and the plan builds around it: golf counts as aerobic volume and isn't placed right before a key session |
| **Gym** | Strength and durability: protects against running injuries and keeps power on the bike | Garmin strength activity (heart rate), or session RPE × minutes. Sets and reps come through if recorded on the watch | Yes. **Your existing gym days become fixed slots**, and the plan sets their focus by phase (see below) |

**Run-specific safety rule:** run volume gets its own ramp limit (about 10% a week, with a "long run at most 30-35% of weekly run time" check), separate from total load. When you want more fitness, it comes from bike and hike volume first, so total load can climb faster than run load without the injury risk.

**Gym / strength:** built around the gym days you already have rather than adding new ones.
- **Base:** 2-3 sessions a week. Heavier lifting (squat or trap-bar deadlift, split squats, step-ups, calf raises, hip and core work), plus upper body as you like.
- **Build:** 2 sessions. Keep the heavy lifts but with less volume, and add plyometrics (hops, bounds, box jumps) for running economy.
- **Peak:** 1 maintenance session. **Taper:** 1 light session early in race week, or none.
- **Scheduling:** heavy leg days go on the same day as a hard run or ride (hard days hard, easy days easy), or the day after an easy one. Never the day before a key session or long run.
- **Fatigue:** gym load counts toward fatigue (ATL) and readiness, so a big leg day shows up in the next morning's numbers.
- Gym sessions get points and a weekly *Strength* tick but are never substituted, and a missed one is never rescheduled on top of a key day.

---

## 4. Fitness markers to track and chart

Chart each over time with event dates marked as vertical lines, so it's clear whether a block worked:

- **Load:** CTL (fitness), ATL (fatigue), TSB (form) as the classic performance chart, plus weekly hours and load by sport.
- **Aerobic engine:** efficiency factor on easy sessions (run pace per heartbeat; ride power per heartbeat, or speed per heartbeat on a repeat gravel loop without power), aerobic decoupling on long sessions (under 5% means aerobically fit for that duration), and the Garmin VO2max estimate.
- **Thresholds:** threshold pace or critical speed (run), eFTP (bike, if there's a power meter), threshold HR in both.
- **Hiking:** climbing rate (vertical metres per hour) at a given heart rate. It rises as uphill fitness improves, and it's a good marker for trail running too.
- **Golf:** just the steps and load it adds each week, as context.
- **Best efforts:** power- and pace-duration curves, this season against last season and all-time.
- **Recovery:** HRV with its normal band, resting HR, sleep. Weight if you want it.
- **Benchmark tests:** a test every 6-8 weeks (e.g. 20-min FTP, 5k time trial, 30-min run test). Scheduled automatically at the end of recovery weeks, and the results update zones automatically.
- **Races:** result against goal, and against predicted (from markers).

### 4.1 The two signature views (from the Strava Premium screens you liked)

Built in our own style. These are the two views to get right first.

**A. Fitness line: the cumulative effect of training**
- A smooth fitness (CTL) line over time, with range tabs: **1M / 3M / 6M / 1Y / 2Y / All**.
- A big headline number for the selected range: "**+86 pts (+573%) over 6 months**", green up or amber down.
- Small markers on the line for key moments: races, benchmark tests, PBs, the start of each block. Tap one to see the activity.
- Drag or tap anywhere for that day's fitness value and what you did.
- Toggles to overlay **fatigue (ATL)** and **form (TSB)** as a fitness-and-freshness chart, and a dashed **projection to each A event** if you follow the plan.
- A sport filter (all, run, ride, hike) so the run-only trend is visible too.
- Event dates are drawn as vertical lines, so it's clear whether each block worked.

**B. Training log: bubble calendar**
- One row per week, Mon-Sun columns, scrolling back through every year of history.
- **One bubble per session, sized by load** (option: by duration or distance). Several sessions on one day are shown as small bubbles side by side.
- **Colour by sport:** run, ride, hike, gym and golf each get their own colour. **Races in a strong accent colour.** Intensity sessions get a hatched or darker fill so the hard days stand out.
- The session name under each bubble ("6x8 min @ threshold", "Easy 45 with strides").
- **On the left of each row:** that week's total (load, plus hours and km per sport) and a progress bar against the week's target. The bar fills green past 100%.
- **Future weeks show the plan in the same layout.** Planned sessions are hollow outlines; done ones are filled. A substituted session shows the planned outline with the actual sport's fill inside (e.g. a run outline filled with golf colour). A missed one stays as a faint outline, with no red, in line with the "never shame" rule.
- Tap a bubble for the activity or session details, or long-press to move a planned session.
- The week rows double as the weekly streak: a small tick on weeks that counted.

The plain line charts for each marker (HRV, resting HR, threshold pace and so on) sit under these two as a third tab.

Optional later: activity route maps (Leaflet with OpenStreetMap tiles) and a heatmap of everywhere you've trained.

---

## 5. Gamification: reward consistency, not just effort

The aim is to make turning up rewarding, including on easy and rest days. A typical fitness app rewards doing more, which is exactly what this app should stop you doing on a red day. So **points follow the plan, not the volume.**

### 5.1 Points (XP)

| Action | XP |
|---|---|
| Planned session done as prescribed | 10 per 30 min, up to 50 |
| Key session hit (intervals completed, RPE about as planned) | +20 |
| Adjusted session done as adjusted (e.g. easy instead of threshold on an amber day) | **full points** plus a *Listened to your body* bonus of +10 |
| Planned rest day taken as rest | 10 |
| Substitute activity (3.5) | points × credit, plus +5 *Life Happens* |
| Morning check-in | 3 |
| Benchmark test done | 50 |
| Going well over the plan (over 120% of the day's load), or training hard on a red day | **0 extra**. A gentle note instead |

### 5.2 Streaks that forgive

- **Weekly streak, not daily.** A week counts if you hit **at least 80% of its load target, or at least 80% of its sessions** (substitutes included). Daily streaks punish rest days and illness, so there are none.
- **One "Life Happens" pass per 4 weeks**, earned automatically. It saves a streak when a week falls short. Unused passes stack up to 2.
- Illness or injury mode pauses the streak instead of breaking it.

### 5.3 Levels and badges tied to real fitness

- **Level = your fitness (CTL).** It goes up as you get fitter and slips if you stop, so it can't be farmed with points. XP is the day-to-day reward; level is the honest one.
- **Badges** for real things:
  - Markers: new eFTP, threshold pace PB, a 5k or 10k PB, aerobic decoupling under 5% on a long run, HRV baseline up 5%.
  - Consistency: 4 / 12 / 26 / 52-week streaks, a full block completed, a recovery week actually taken easy.
  - Sports: *Summit* (1,000 m climbed hiking in a day), *Everest month* (8,848 m climbed across all sports in a month), *Gravel century* (100 km ride), *18 and done* (walked a round, still hit the weekly target).
  - Life Happens: *All four* (run, ride, hike and golf in one week), *Weekend Warrior* (golf and still hit the weekly target), *Comeback* (back to full training after illness).
  - Events: finished, beat the goal, beat the predicted time.

### 5.4 Every week and every season

- **Three weekly rings** on the Today screen: *Train* (load against target), *Key* (key sessions hit), *Recover* (sleep plus check-ins). Close all three for a perfect week.
- **Season path to each A event:** a progress bar from today to race day, with each completed block as a milestone and a projected fitness (CTL) on the day.
- **Monthly challenge** from your own data, e.g. "3 long runs over 90 min" in base, or "a check-in every day this month".
- **Sunday summary push:** rings, XP, streak, any new badges, and one line on next week.

### 5.5 What to avoid

- Never shame a miss ("you broke your streak!"). Misses are shown neutrally, and the plan just re-flows.
- Never reward overtraining, junk volume, or ignoring a red day.
- No leaderboard with strangers. A friends group, like Panana's, could come later if you want it.

---

## 6. Phone screens

1. **Today:** readiness (green/amber/red with the reason), today's session (already on the watch), the 10-second check-in, weekly rings, streak, and a "did something else" quick log.
2. **Week:** 7-10 days ahead. Drag to swap days. Shows the load target against what's planned.
3. **Season:** timeline of events and phases, CTL projection toward each A event.
4. **Trends:** the fitness line (4.1 A), then the marker charts.
   The **Week** screen opens on the bubble training log (4.1 B), with the current week at the top and future planned weeks above it.
5. **Events:** add or edit A/B/C races and goals.
6. **Log:** every automatic plan change and why.

Morning push notification (reusing Panana's web-push code): "Amber today, HRV is low. Threshold swapped to an easy 45 min."

---

## 7. Build phases (on the home PC)

Each phase ends with something usable on the phone.

| # | Phase | Done when |
|---|---|---|
| 0 | **Setup (~1 hour, by hand):** intervals.icu account already exists. Check in its Settings: Garmin is connected with activities **and wellness** (HRV, sleep, resting HR) syncing; the option to send planned workouts to Garmin is on; history goes back at least a year (request an older Garmin import if not); zones and thresholds are roughly right. Then copy the API key and athlete ID (Settings → Developer Settings). Cloudflare: create the D1 database `train`, create the Access application for `durand.nz/train*`. Create the private GitHub repo `train-app`. Apply to the Garmin Developer Program (optional, in parallel). | Wellness and a year of history visible in intervals.icu; API key saved |
| 1 | **Skeleton:** `train` Worker plus the service binding from durand.nz, Access JWT check, empty PWA, D1 schema and migrations. | `durand.nz/train` asks you to log in, then shows "hello" |
| 2 | **Ingest:** backfill all history, then the 15-minute cron sync for activities and wellness. Compute `daily_load`. | New ride or run appears within 15 min of the Garmin upload |
| 3 | **Trends:** the fitness line and the bubble training log first (4.1), then the marker charts. | Scroll back a year in the bubble log, and see 6 months of fitness with the % change |
| 4 | **Events and macro:** add events, auto phases, weekly targets, season view. | 2027 A/B/C events entered and phases shown |
| 5 | **Sessions:** session library (templates per sport and phase) → generate the 7-10 day window → push to intervals.icu → watch. | Tomorrow's workout is on the watch |
| 5b | **Substitutions and basic game:** match activities to sessions, bucket credits, manual log, XP, weekly streak, rings. Built straight after phase 5 so it's live from the first week of the plan. | Golf instead of a run shows as substituted and the streak holds |
| 6 | **Adaptive:** morning check-in, readiness scoring, rules, adjustment log, morning push. | A low-HRV morning automatically softens the day |
| 7 | **Polish:** badges, levels, monthly challenges, Sunday summary push, benchmark-test scheduling, plateau detection, AI weekly review, maps. | |

Phases 0-3 alone are already more useful than free Strava. Aim to have 0-5 done before January base training starts and 6 within the first month, when there's enough baseline data to calibrate it.

### Progress

- **Phases 1-3 built** (Dec 2026) in the private `train-app` repo: sign-in check, D1 schema, intervals.icu history import and 15-minute sync, Today tiles, the fitness line, the bubble training log and the marker charts. Its README has the deploy steps. This repo's `_worker.js` and `wrangler.toml` now hand `/train` to it (deploy `train` first).
- Next: phase 0 setup on the PC and the first deploy, then phase 4 (events).

### Prompt to start on the home PC

> Read `plans/fitness-app.md` in my durandcoldicott.github.io repo. Create a new private repo `train-app` (a Cloudflare Worker named `train` with D1) and do Phase 1, following how `recipe-vault` / We Hungry is wired to durand.nz.

---

## 8. Things to decide before Phase 4

1. ~~Sports~~ Decided: running, hiking, golf, cycling (MTB / gravel). See 3.6. Still to check: **is there a power meter on either bike?** If not, cycling load uses heart rate, which works fine.
2. **2027 events:** which ones, and which are A races? (Trail run, road run, gravel race, MTB event or multi-day hike?) Also: what golf do you play regularly, on which days?
3. **Time available:** typical hours per week, which days are long-session days, and fixed rest days.
4. **Watch model:** check it supports HRV Status / overnight HRV and structured workouts.
5. **Gym:** which days do you usually go, and what kind of training (free weights, machines, classes)? Is the watch used to record sets and reps?
6. **Current baselines:** a recent 5k or 10k time, threshold pace, or FTP? If not, Phase 5 schedules a test week first (a 30-min run test, plus a 20-min ride test if there's power).

## 9. Costs and risks

- **Cost:** $0. Cloudflare Workers, D1 and Access free tiers, intervals.icu free tier. The optional AI review costs cents a month on the existing API key.
- **intervals.icu changes or goes away:** every record is stored in D1, so only the pipe would need replacing (Garmin Developer API, or FIT file upload).
- **Medical:** the rules are conservative by design, but they're heuristics and not medical advice. Chest pain or a fever means rest, whatever the app says.
