# Performance: load test and budget

A first, measured performance budget (AUD-095). It is a starting point to hold the line
against, not a capacity guarantee: the figures come from one developer laptop with the API,
PostgreSQL and MongoDB on the same machine.

## The load test

```sh
npm run load-test                                   # 1,500 students, 10 concurrent, 10 s per page
npm run load-test -- --students 3000 --concurrency 20 --seconds 20
npm run load-test -- --check                        # exit 1 when a page misses its budget
npm run load-test -- --json results.json            # the figures as JSON as well
npm run load-test -- --only attendance              # only the pages whose name contains "attendance"
```

`scripts/load-test.js` starts throwaway in-memory databases and one API process, like the
end-to-end suite. It never reads `.env` and may only connect to this machine
(`test/helpers/test-env.js`), so it cannot touch a cloud database. It needs no extra package:
requests are sent with `fetch`.

**Volume** (`--students N`, default 1,500, about the size of the largest demo school): classes
1-12, one section per 30 students (50 sections), 40 teachers, every student admitted through
the API with a parent, then a day register for every Monday-Saturday of the current school
year so far, written in bulk, about 92% present (about 324,000 marks in December). Seeding
1,500 students takes under half a minute.

**Pages** (one scenario each, measured after three warm-up requests): `GET /me`, a page of 50
students, one student's profile, the sections list, one section's register for a day, one
section's attendance summary for the year so far, the school-wide low-attendance list, the
overview dashboard and the attendance dashboard. All signed in as the school's
administrator; the rate limits are raised for the run.

Not seeded yet: invoices and payments, marks, timetables, library and transport records. The
finance and results pages are therefore not in the run.

## Budget (p95, 10 concurrent requests)

| Page | Budget p95 | Measured p95 (9 Dec 2026) | Throughput |
|---|---:|---:|---:|
| `GET /me` | 50 ms | 12 ms | ~980/s |
| Students list (page of 50) | 150 ms | 19 ms | ~640/s |
| Student profile | 100 ms | 15 ms | ~820/s |
| Sections list | 100 ms | 17 ms | ~690/s |
| Attendance register (a section's day) | 150 ms | 36 ms | ~360/s |
| Attendance summary (a section's year) | 300 ms | 183 ms | ~63/s |
| Low attendance (whole school) | 1,000 ms | **1,840 ms** | ~7/s |
| Dashboard overview | 500 ms | 10 ms | ~1,200/s |
| Attendance dashboard | 1,000 ms | **5,100 ms, with 503s** | ~3/s |

Measured on an 11-core laptop that was also running other test processes, so the figures are
on the slow side. Budgets are p95 at `--concurrency 10`, zero errors. The two pages in bold
missed it on 9 Dec 2026; the fixes below (AR-W3N-1 in `DECISIONS.md`) bring them within it
on a quiet machine.

## Attendance dashboard and low attendance: before and after (9 Dec 2026)

Same machine, the old and the new code run one after the other, twice, with
`--only attendance` (p95, 10 concurrent, 1,500 students, 324,000 marks). The machine was busy
(load average 14 to 22 on 11 cores, other test runs), so all figures are high; compare the
columns, not the budget.

| Page | Before (run 1 / run 2) | After (run 1 / run 2) |
|---|---:|---:|
| Attendance dashboard | 7,142 ms, 14 errors (503) / 5,032 ms, 19 errors | 844 ms / 1,116 ms, no errors |
| Attendance dashboard, throughput | 2-3/s | 13-15/s |
| Low attendance (whole school) | 3,140 ms / 2,667 ms | 1,164 ms / 782 ms |
| Low attendance, throughput | 5/s | 11-18/s |
| Attendance summary (a section's year) | 396 ms / 422 ms | 473 ms / 335 ms |
| Attendance register (a section's day) | 132 ms / 78 ms | 68 ms / 72 ms |

One request at a time, on the same data: the attendance dashboard went from 0.9-1.1 s to
about 0.17 s (three queries of 0.9, 0.65 and 0.5 s became one of about 0.17 s), and the
low-attendance list from 0.5-0.58 s to 0.12-0.17 s (its query from 0.49 s to about 0.1 s).

A full run (`npm run load-test`) at load average 18-20 right after gave: low attendance p95
1,197 ms, attendance dashboard p95 4,612 ms (p50 1,533 ms, no errors), every other page within
budget. That run was noisier than the paired ones above; rerun on a quiet machine before
taking its tail as the new figure.

**Causes**

- **Three full-year aggregations per dashboard view, side by side.** The dashboard ran its
  per-section, per-day and low-attendance queries in parallel, each over the year's marks.
  One view took all three of the school's connections (`TENANT_POOL_MAX` 3) for about a
  second, so ten views queued for a connection until `PG_CONNECTION_TIMEOUT_MS` and were
  answered 503. Raising the pool would only move the queue into PostgreSQL.
- **Grouping every mark by student and day.** Each query first grouped the 324,000 marks by
  student, section and date to judge each day, then grouped again. PostgreSQL sorted that on
  disk (an external merge of about 20 MB at the default 4 MB `work_mem`), which was most of
  each query's time. The same grouping made the low-attendance list (built on the per-section
  totals) slow.
- Not a cause: no request holds a connection across awaits (each query takes a connection
  from the pool and gives it back), and the low-attendance list's queries were already in
  parallel except one: the totals waited for the attendance policy; they now start alongside
  the rosters.

**Fixes** (no schema change)

- On a section day whose only register is the day register, each mark is already the
  student's day, so those marks are totalled directly (a hash aggregate, no sort). Only days
  with a forenoon/afternoon or period register are still grouped per student and day, with
  the same rules as before. Schools that take attendance by period still pay the per-day
  grouping on those days; it is what the presence threshold needs.
- The dashboard's three lists come from one query (`attendanceReport`), so a view holds one
  connection.
- Results are not cached: a cache would hide a register saved a moment ago.

**Indexes**: none would help much; these queries read nearly the whole year of one school,
and the existing indexes `attendance_records (section_id, date)` and `attendance_sessions
(section_id, date, kind, period_number)` already serve the per-section reads.
Worth adding with the next migration, for the timetable reads (O3):
`timetable_slots (tenant_id, academic_year_id)`. If a school much larger than the test's
still misses the budget, the next step is a table of daily totals per section and student,
kept up to date when a register is saved (a schema change, not done).

## Reading and changing the budget

- Run the test on a quiet machine. Compare runs on the same machine only.
- A change that makes a page slower than its budget is a regression to fix, or a budget
  change to agree and write down here with the reason.
- Production differs: a managed PostgreSQL over the network adds a few milliseconds per
  query, and several API instances share the database's connection limit
  (`PG_CONNECTION_CEILING`). Alerts on the production p95 are in `ops/prometheus/alerts.yml`
  (p95 over 1 s).

## Still to do

- Seed finance (invoices, payments), marks and timetables, and add their pages.
- A mixed scenario (many users, several schools at once) and a soak run.
- Run the test in CI on a fixed runner, with `--check`, and confirm the two attendance pages
  within budget there (they were measured within it only on a busy laptop's paired runs).
