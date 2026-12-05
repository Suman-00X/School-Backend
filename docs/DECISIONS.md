# Decisions for review

Only **open** items are here: things that need your decision, or that you may want to change. Everything already settled (decided, answered or built) is in [DECISION_LOG.md](DECISION_LOG.md), with its reasoning.

**Legend:** 🔴 needs your decision · 🟡 worth a look (it stays as built unless you say otherwise)

## Start here

| | Item |
|---|---|
| 🟡 | D-89: the helpdesk (queries, requests, complaints, grievances, suggestions; HR case-management style) now has a Helpdesk manager role, FAQs and staff raising for a student, and no SLA, as you asked; choices to confirm |
| 🟡 | D-88: behaviour log book upgrades (severity, the school's own categories, merit points, follow-ups, private notes, trends) are built; choices to confirm |
| 🟡 | D-87: report cards now print from an HTML + CSS format in the certificates' style, editable and versioned like certificate formats; choices to confirm |
| 🟡 | D-84: parents apply for their child's leave; the class teacher approves it; choices to confirm |
| 🟡 | D-86: the daily diary (classwork, homework, reminders, notes; signed by parents each day) is built; choices to confirm |
| 🟡 | D-85: below-75% attendance alerts to teachers and parents, with a home highlight and warning box; choices to confirm |
| 🟡 | D-83: bonafide, character and transfer certificates are built, printed from versioned HTML formats; choices to confirm |
| 🟡 | D-82: NEP 2020 options are built: the Holistic Progress Card and UDISE+ / APAAR exports, opted into per school; files now follow the DCF 2025-26 and APAAR mandatory fields; HPC terms and SDMS header text to confirm |
| 🟡 | D-81: behaviour log book (remarks seen by teachers, the student and parents) is built; choices to confirm |
| 🟡 | D-80: substitution planning for absent teachers is built; choices to confirm |
| 🟡 | D-79: exam eligibility (attendance, fee dues) and admit cards are built; choices to confirm |
| 🟡 | D-78: timetable generation (classes and exams) and AI agent tools are built; choices to confirm, and agent sign-in to decide |
| 🟡 | D-77: teacher assessment buckets are built; choices to confirm |
| 🟡 | D-76: exams can be removed while nothing depends on them |
| 🟡 | D-75: subjects are added per class, required or optional; choices to confirm |
| 🟡 | D-74: generated admission numbers and roll-number rules are built; choices to confirm |
| 🟡 | D-73: formats for academic years, classes and other names are built; choices to confirm |
| 🟡 | D-72: sign-in without a school code is built; choices to confirm |
| 🟡 | D-64 hostel; the fee and result choices to confirm (D-17 to D-21, D-09/D-10) |
| 🟡 | D-71: free periods and the school-wide mode are built; small choices to confirm |
| 🟡 | D-70: attendance as you answered D-66 is built; small choices to confirm |
| 🟡 | D-69: owners, handovers and activity logs are built; small choices to confirm |
| 🟡 | AR-W3O-3: recovery targets are now defaults (RPO 15 min managed PostgreSQL / 24 h portable; RTO 1 h per school, 4 h platform) and the restore drill is done (46/46, MongoDB included); change them if you want |
| 🔴 | AR-W3O-6 / D-42: choose the host; recommended AWS Mumbai with managed PostgreSQL, Atlas Mumbai, staging and production as separate accounts (docs/HOSTING.md); Neon has no Indian region |

**Before go-live** (checklist; details in OPERATIONS.md):
- **Configuration:** `DATA_ENCRYPTION_KEY`, `REDIS_URL` (you will provide it), `TRUST_PROXY_HOPS`, `METRICS_TOKEN`, `WEB_APP_URL` + SMTP, and the MongoDB app role (`npm run mongo:app-role -- --all --dry-run`, then create it in Atlas).
- **Databases:** `DATABASE_URL` = the **pooled** string to `school_platform` as the runtime role `school_app` (`node scripts/db-roles.js --create`); `POSTGRES_ADMIN_URL` = the owner's **direct** string, for operator jobs only (migrations, school creation, backups), never in the API's environment; `MONGO_URI` = the Atlas string to `school_platform`. Mark each environment's database (`npm run db:environment -- --set <env>`). See docs/HOSTING.md.
- **Backups and releases:** the backup and restore-drill workflows' secrets (OPERATIONS.md › Backups), branch protection after the first push (docs/RELEASE.md).
- **Razorpay:** each school's keys and webhooks. The test-mode run is yours (D-20).
- **Hosting:** host and registry (D-42). Try Sentry on staging if you use it.

---

## Needs your decision

---

## Worth a look

### 🟡 D-89: Helpdesk (queries, complaints, grievances): choices to confirm
Built in the style of common HR case-management tools, and changed as you asked after the first review: a **Helpdesk manager** role, only admins remove categories (creating amended by the owner on 2026-12-05, AR-INT2-6), **no SLA**, **FAQs**, and staff can raise a case about a student. Anyone signed in raises a **ticket** (a query, request, complaint, grievance or suggestion) in a **category**; the category's **handlers** work it. Staff find it in the **Helpdesk** module (HD-01 to HD-08: My tickets, FAQs, Queue, Dashboard, Categories, Activity); students and parents in My school › **Helpdesk** (PO-16: their tickets and the FAQs). API: API.md › Helpdesk; migrations 0054 and 0055.
- **Helpdesk manager:** a new built-in role, `HELPDESK_MANAGER`, the helpdesk's owner like the HR manager is HR's. It sees and works every ticket, sets up the categories' handlers, writes the FAQs, and reads the dashboard and the activity log; admins can do all of that too. Like the other modules' owners, it can give helpers an operator role in Admin › Access control. The **principal is no longer a manager** by role: make them a category's handler, or give them the module (owner or operator) in Access control. A category with nobody handling it sends its new tickets to the helpdesk managers and admins. Say if the principal should be a manager by role after all.
- **Categories:** every school starts with eleven: Fees & payments, Transport, Academics, Exams & results, Hostel, Facilities & maintenance, Portal & login, Staff conduct, Bullying & safety, HR & payroll and Other. **Only an admin removes** a category (the helpdesk manager can't, even as the module's owner). The helpdesk manager and admins create them (owner decision 2026-12-05, AR-INT2-6) and edit them: handlers, who may raise, anonymity, order, and disabling. A category that has tickets can only be **disabled** (no new tickets; its old ones stay).
- **Who may raise where:** each category lists the groups that may use it: parents, students, teachers and non-teaching staff (office, accounts, the principal and the module managers count as staff). Fees, Academics, Exams and Hostel start as families only; HR & payroll as teachers and staff only; the rest for everyone. Say if any default should change.
- **Handlers:** any member of staff or teacher can be a category's handler. Handlers see the tickets of their categories (and any ticket assigned to them). A handler takes a ticket ("Assign to me") or assigns it to another handler of the same category; only handlers of a category can be assigned its tickets. A handler who raises a ticket in a category they handle also sees it in their queue.
- **About a student:** a parent picks one of their own children (optional); a student's tickets are always about themselves. **Staff can now raise a case about a student too**, with a searchable picker: a teacher, about the students of the sections they teach this year; admins, the helpdesk manager and every other member of staff, about any student enrolled this year. Only the person who raised a ticket sees it among their own: the other parent does not. Say if both parents should see tickets about their child, or if office staff should be limited too.
- **Anonymous tickets:** only in categories that allow it (Staff conduct and Bullying & safety to start with). The raiser still sees and answers their ticket, but handlers, the helpdesk manager and admins never see who raised it: not in the queue, the ticket, its replies, files, timeline, notices, search or the activity log (the raiser's own actions on an anonymous ticket are not written to it). An anonymous ticket can't name a student. The person is still stored in the database so they can follow their ticket. Say if the raiser's group (parent, student, staff) should be shown on anonymous tickets: it helps handling but narrows down who it is.
- **No SLA:** as you asked, there are no response or resolution times, no due dates, no overdue flags, view or dashboard figures, and on hold no longer pauses anything. The code is kept, switched off (marked "SLA disabled (D-89)"), and the database columns stay, unused, so it can be brought back later without losing anything.
- **Statuses:** Open, In progress, On hold (waiting for the raiser), Resolved, Closed, plus Reopened and Withdrawn. The first public reply moves an open ticket to In progress; the raiser's reply moves an on-hold ticket back. Resolving needs a resolution note, putting a ticket on hold needs a note saying what is needed, and closing without resolving needs a reason; the raiser sees these notes. The raiser can **reopen** a resolved ticket within **7 days** (with a reason); after that it **closes by itself** (checked every hour). The raiser can **withdraw** a ticket while it is still open. Say if 7 days should be different.
- **Rating:** after it is resolved or closed, the raiser rates it once, 1 to 5 stars, with an optional comment. Reopening clears the rating, so they rate the final outcome.
- **Conversation:** public replies between the raiser and the handlers, with files, and **internal notes** only handlers and managers see (the raiser's views and notices never include them, nor their files). Files: up to 10 on the ticket itself, up to 5 per reply; PDF, Office documents and images up to 10 MB each. Handlers see the whole timeline; the raiser sees the public part.
- **Transfer:** a handler or manager moves a ticket to another category; its handlers take over and are told. The assignee stays only if they handle the new category too.
- **FAQs (knowledge base):** the helpdesk manager and admins write FAQs: a question, an answer in plain text (paragraphs, no formatting such as bold or links yet), an optional category, who reads it (parents, students, teachers, non-teaching staff), draft or published, and an order. Everyone reads the published ones meant for them, with a search, grouped by category, in the staff Helpdesk (FAQs tab) and the portal. While someone raises a ticket, FAQs matching the category and the words of the subject are shown first ("Check these articles first"). Each FAQ asks "Was this helpful?" (yes or no, once per person; they can change it); managers see the counts. Every school starts with eight published FAQs (paying fees, receipts, forgotten password, bus route, leave, payslips, anonymity, what happens after raising); please check their wording for your school. Say if you want formatting in answers (bold, lists, links), pictures, or FAQs that only some classes see.
- **Notices (in-app):** a new ticket tells the category's handlers; an assignment tells the assignee; a handler's public reply or status change tells the raiser; the raiser's reply, reopening or withdrawal tells the assignee (or the handlers when nobody has it); a transfer tells the new category's handlers. Nobody is told of their own action.
- **Reports (helpdesk managers and admins):** open tickets by status and unassigned now; for a date range (the last 12 months by default): tickets raised, resolved, closed and withdrawn, satisfaction (average and stars), by category, type and priority, and per month. Handlers don't get a dashboard of their own categories. Say if they should.
- **Not built yet:** email and WhatsApp/SMS notices, escalation to a manager, automatic assignment (round robin), canned replies, custom fields per category, merging duplicate tickets, and (switched off for now) the SLA. Say which you want next.

### 🟡 D-88: Behaviour log book upgrades: choices to confirm
Built as you asked, on top of D-81: **severity**, **categories each school edits**, **merit points**, **follow-up actions**, **private notes** and **trends**. Teachers find it in Academics › Behaviour (AC-18: Log, Follow-ups, Trends, Leaderboard, and Categories for the principal and admins), on the student profile's Behaviour tab, and families in My school › Behaviour (PO-12). API: API.md › Behaviour log book; migration 0053.
- **Severity:** Low, Moderate, High, Critical. A concern or a serious incident must have one; appreciation and notes never do. The concerns and incidents already written were set to **Moderate** and **High**. A **High** or **Critical** entry also tells the principal(s) and the section's class teacher in-app (not the deputy, not admins, not whoever wrote it). Say if the deputy or admins should hear too, or if Moderate should already tell them.
- **Categories:** each school starts with the ten it had, and a new school gets them on first use. The principal or an admin adds, renames, reorders and deactivates them, and sets their default points. A category that entries use can only be **deactivated**: old entries keep it, new ones can't pick it. Names are unique (ignoring capitals). Each category says what it suits: **Kindness & teamwork** and **Leadership** start as praise only; the rest fit any entry. Teachers can't add categories. Say if they should.
- **Merit points:** every entry carries points: earned for appreciation (0 to 50), lost for a concern or an incident (0 to −50), none for a note. The teacher's default is the category's points (for example Punctuality 1, Kindness 3), so a serious incident costs the same as a concern in that category unless the teacher types more. The entries already written got their category's default. Leaderboards (net points per student, per section or class) are **for staff only**; families see their own child's points, never a rank. Staff totals include staff-only entries; the family's totals don't. Say if incidents should cost more by default, or if families should see a rank.
- **Follow-ups:** anyone who can read an entry can add a follow-up (parent call, meeting, counselling, detention, warning letter, suspension, or their own words), assigned to any member of staff (themselves by default), with a due date. The person it is assigned to hears in-app. It is closed as **done** (with an outcome) or **cancelled**, and can be reopened. A follow-up can be **shared with the family**: they see the action, the due date and whether it is done, never the note or the outcome. There are no reminders for overdue ones yet: they are listed first and marked overdue. Say if the family should see the note too, or if overdue ones should send reminders.
- **Private notes:** every entry has a staff-only notes thread. Everyone on the staff who can read the entry can read and add notes; the writer, the principal or an admin removes one; notes can't be edited. The portal never returns them.
- **Staff-only entries:** a teacher can mark a whole entry **staff only**. The student and the parents don't see it anywhere (log, counts, charts), get no notice and aren't asked to acknowledge it. Every member of staff who can read the section's entries sees it. Turning it off later notifies the family then. Say if staff-only entries should be limited to the principal and the class teacher.
- **Trends:** one academic year at a time (a date range inside it), for the school, a class, a section or a student: entries per month by kind, net points per month, by category and by severity. **Students to watch** lists the 10 with the most concerns and incidents in the last 30 days, rising (against the 30 days before) first. Teachers' trends count only what they may read. Families see their child's own months and points.
- **Removing an entry** also removes its follow-ups and notes.

### 🟡 D-87: Report card PDFs from an HTML format (certificate style): choices to confirm
Built as you asked: report cards are no longer drawn in code (pdfkit). They print like certificates, from an **HTML + CSS format** filled with the student's results and turned into a PDF by headless Chrome. The standard format uses the certificates' house style: the same letterhead, double blue frame and Georgia type, with the marks table, a co-scholastic table, summary tiles (percentage, grade, GPA/CGPA, ranks, section average, result) and signature lines. Every report card PDF uses it: staff (Student tab), weighted (assessment schemes), published copies, and the portal.
- **Where it's edited (my choice):** a fourth tab, **Report card**, in Academics › Certificates › Formats, with the same editor, live preview, versions and restore. The Student tab of results has a **PDF format** link to it. Formats share one table: migration 0050 (`document_format_type` enum, adding `REPORT_CARD`), already applied to the DEMO cloud database. Say if the report card's format should live under Exams & results instead.
- **Loops in formats:** the placeholder language now has `{{#each list}}…{{else}}…{{/each}}`, for subjects, their parts (theory, practical…), a weighted card's exams and co-scholastic areas. Unknown fields are still refused on save, inside loops too. Certificates can use it as well.
- **Columns follow the result policy:** `report.showMarks`, `showGrades`, `showGradePoints`, `showResultOnly` and `isScheme` switch columns in the standard format, so a card never shows what families aren't shown (marks on a pass/fail policy, ranks when hidden). A school editing its format could still remove a flag check. Say if that should be refused.
- **Published cards print with the format version in use when they were published** (like certificates keep theirs), so a later edit doesn't change an old card. The live card always uses the newest version. Say if published cards should follow the newest format instead.
- **Changes from the old PDF:** a "Parent" signature line next to "Class teacher" and "Principal", the printed date, and a coloured result tile. Without Chrome/Chromium on the server, report card PDFs now answer 503 (before, pdfkit worked everywhere). The Dockerfile already installs Chromium.
- **Not built yet:** attendance and teacher remarks on the card (they aren't part of the report body today), and several report card formats (for example one per stage or class).

### 🟡 D-84: Student leave applied by parents: choices to confirm
Built: in the portal, a child's **Leave** page (PO-14), where a parent applies for one or more days or half a day, with a reason, and can cancel. Staff use Academics › Attendance › **Leave requests** (AC-09c), the approval queue. The register shows "On leave" / "Leave requested" on each student, and **Mark all present** marks students on approved leave as Excused. API.md › Attendance, step 9; migration 0048.
- **Who approves:** the class teacher **or the deputy** of the child's section, the principal or an admin. Subject teachers of the section see the requests but can't decide. Say if only the class teacher should decide, or if leave of more than N days should go to the principal.
- **Approval changes attendance:** absences already marked on the leave's school days become **Excused**, which leaves them out of the attendance percentage, as Excused does today. This includes locked registers, because the leave request records why. Days not yet marked aren't written ahead: the register shows the leave, and the teacher marks Excused (one tap with Mark all present). Say if approved leave should instead count as absent in the percentage (some boards count it), or if it should pre-mark the days.
- **Half days** excuse only that session's register (two-session mode). In daily or period-wise mode a half-day leave is shown on the register but changes no marks; the teacher decides (for example Half day).
- **Past days:** a parent can apply for days already gone (the common "leave letter after the absence") only within the attendance edit window (`editWindowDays`, 2 days by default). For earlier days, they speak to the class teacher. One request covers at most 60 days and stays in one academic year.
- **Cancelling:** the parent can cancel a pending request, or an approved one before its first day (the class teacher is told). Once it has started it can't be withdrawn or shortened. Staff can't cancel a leave, only reject a pending one. Say if staff should be able to revoke approved leave.
- **No absence alert** goes to parents for a register covered by their approved leave.
- **Not built:** attaching a medical certificate (the files module has no parent uploads yet), the office entering leave on a parent's behalf (paper letters, phone calls), applying for several children at once, and email/SMS notices (in-app only, like behaviour remarks).

### 🟡 D-86: Daily diary: choices to confirm
Built: each section has a **daily diary** for the year (Academics › Diary, AC-20; My school › Diary, PO-15). Teachers write lines for a day: **Classwork** and **Homework** for a subject, **Reminders** (something to bring or remember) and **Notes**, to the whole section or to one student's family. Online homework set that day (AC-16) shows in the diary beside the written lines. A parent **signs** each day, optionally with a note to the class teacher, and the class teacher sees who signed and every note. API: `/academics/diary`, `/me/students/:studentId/diary`; migration 0051.
- **Who writes:** a subject teacher writes lines for the subjects they teach in the section. The class teacher reaches every subject. Lines without a subject (reminders and notes for the class) are for the class teacher or the deputy. ADMIN and PRINCIPAL write anywhere. Only the author, PRINCIPAL or ADMIN can edit or remove a line.
- **Dates:** a line is written for today or an earlier day of the year, never ahead. Write tomorrow's reminder on today's page. Archived years are read-only (database guard).
- **Notifications (in-app):** reminders and notes notify the families who read them (the whole section, or the one family). Classwork and homework lines don't notify, because families read them when they open the day. A parent's note notifies the class teacher, the deputy and any teacher who wrote to that family that day. Say if families want one evening digest of the whole day instead.
- **Signing:** one signature per student per day. Either parent may sign, and signing again replaces the earlier signature and note. A parent can sign a day with nothing written, to send the class teacher a note. If a line is added or changed after signing, the day shows **"changed since signed"** to the family and to the teacher, and asks to be signed again. The student reads the diary but doesn't sign.
- **Not built:** attachments on diary lines (photos of the board, circulars), the teacher answering a parent's note in the diary (today they get the notification and reply outside it), and a student who changes section mid-year seeing their old section's diary (families read their current section's diary).

### 🟡 D-85: Low-attendance alerts (below 75%): choices to confirm
Built: a student whose attendance for the year so far is below the school's threshold is flagged to teachers and parents. API.md › Attendance step 10. Migration 0049 adds two columns to `attendance_policies`.
- **Threshold and start:** 75% by default, set in Setup › Attendance policy › *Low attendance alert*. It counts only after **10 school days with a mark**, so one absence in the first week doesn't flag a child at 80%. **Only days the child was marked count.** A register nobody took is the school's gap, so it doesn't count against the child here. The summary pages still count it (D-07), so on such days their figure can be lower. Without this, a school that hadn't taken registers yet would alert every parent (DEMO showed all 1301 students at 0%). In a period-wise year it is the period percentage. It isn't per subject. Say if you want a subject-wise rule for period-wise schools.
- **Teachers' home:** a red highlight, "N students are below 75% attendance". It opens a list by section: name, percentage, and how many full days in a row bring the student back. Each student opens their attendance drawer. A teacher sees every section they **lead or teach**, their own class first, so a subject teacher sees it too. It is shown to TEACHER only; ADMIN and PRINCIPAL already have the dashboard's low-attendance list, though the endpoint serves them too.
- **Parents' home:** an amber warning box, one line per child below, linking to the child's attendance. A **student** signing in sees the same box about themselves. Say if it should be parents only.
- **Notifications:** checked **every evening** (20:00 India). Parents get **one** in-app + SMS notice when their child **falls** below, then nothing more while the child stays below. If the child recovers and falls again, they are alerted again. The class teacher and deputy get one in-app list per evening of their students who fell. Subject teachers get no notice, only the home highlight. There are **no repeat reminders** while a child stays below; say if you want, for example, a weekly or monthly reminder. Email and WhatsApp can be added once those channels exist.
- **No switch** turns the alerts off separately from the home boxes. Say if a school should be able to keep the boxes but mute the notices.

### 🟡 D-83: Certificates (bonafide, character, TC): choices to confirm
Built: Academics › **Certificates** (AC-19). The list of issued certificates is newest first, with **Generate certificate** (choose the type and the student). The **Formats** tab edits each certificate's HTML + CSS with a live preview. Formats are stored in the database (`certificate_format_versions`); every save is a new version, and old versions can be opened or restored. API.md › Certificates; migration 0047 (already applied to the DEMO cloud database).
- **Reprints match the original.** Issuing freezes the student's details and what was entered with the format version in use. Editing a format later doesn't change certificates already issued. A cancelled certificate stays listed and prints with CANCELLED across it.
- **PDF engine:** HTML can't become a PDF in Node alone, so the server drives a headless **Chrome/Chromium** (`puppeteer-core`, new dependency). It uses Chrome on this Mac; the Dockerfile now installs Chromium and Noto fonts. Without a browser, PDFs answer 503 and the rest works. For safety, school-written HTML renders **with JavaScript off and no network access**: images and fonts must be embedded (data: URLs) or use `{{school.logo}}`. Say if you'd rather allow, for example, Google Fonts.
- **Placeholders** are `{{student.name}}`-style, with `{{#if …}}…{{else}}…{{/if}}`; nothing else runs. Unknown placeholders are refused on save, so a typo doesn't print a blank. Pronoun helpers (`{{student.heShe}}`, `{{student.sonDaughter}}`) come from gender; without one they print "He/She", "son/daughter".
- **Numbers:** `BC/2026-27/0001`, `CC/…`, `TC/…`: per type, restarting each academic year. Say if your school numbers TCs continuously or wants its own prefix.
- **TC rules (my choices):** one TC in force per student (cancel it to issue another). Issuing can **mark the student as left** (on by default while enrolled), which releases their bus seat and hostel bed like any leaving. The account is not deactivated, so parents keep portal access for fees. Cancelling a TC doesn't re-enroll the student. Fee dues don't block a TC. Say if they should ("no dues" check, as in D-79).
- **TC and promotion (fixed 2026-10-21):** "mark as left" closes the student's live enrollment wherever it is. If they were already promoted into next year, that enrollment is closed and their bus seat and hostel bed are released; the certificate still speaks of the current year. Issuing is all-or-nothing: if the student can't be marked left (for example an archived year), no TC or number is taken. A student with a TC in force is not promoted: bulk promotion skips them with the reason, single promotion refuses. Mark them as left, or cancel the TC, to promote them. Say if a TC should instead mark them left automatically at promotion.
- **What the forms ask:** bonafide: purpose, remarks. Character: conduct (Excellent / Very good / Good / Satisfactory), remarks. TC (the CBSE-style fields): date of leaving, reason, date of application, last exam and result, promotion, fees paid up to, working days and days present (prefilled from attendance), nationality (default Indian), conduct, remarks. The rest comes from the student's record (parents, date of birth in words, first admission and class, subjects of the section, PEN).
- **Who:** office STAFF, PRINCIPAL and ADMIN issue and print. Only PRINCIPAL and ADMIN cancel and edit formats; staff can read formats. Teachers have no access.
- **Families (added 2026-10-21, as you agreed):** the student and their parents see the student's certificates in the portal (My school › Certificates, PO-13): every year's, newest first, to view on screen and download as the same PDF the office prints. **Cancelled certificates are hidden** from families, and a TC shows **as soon as it is issued**, with no separate "release". Families aren't notified when one is issued. Say if they should be (in-app, like behaviour remarks), or if a TC should wait for the office to release it, for example after a "no dues" check.
- **Not built yet:** signature or seal images uploaded per school (today they can be embedded as data: URLs in the HTML), several formats per type (for example a state-board TC beside a CBSE one), and bulk issue for a section.

### 🟡 D-82: NEP 2020 (Holistic Progress Card, UDISE+, APAAR): choices to confirm
Built as you asked: a school **opts in** under Setup › Policy › NEP 2020 (`academics/nep-policy`), and only then do the features appear, in Exams & results › Report cards & publishing (tabs **Holistic progress** and **UDISE+ / APAAR**). Everything is off by default, so schools that don't opt in see nothing new. API.md › NEP 2020.
- **Where it lives (my choice):** one school-wide NEP policy (like the roll-number rule), not a setting of each result policy, because the exports concern every student and the card goes by NEP stage, not by exam. Say if you want the card switched per result policy instead.
- **Stages:** the school picks the stages the card is used for: Foundational (Nursery to Class 2), Preparatory (3–5), Middle (6–8), Secondary (9–12). The default is the first three, the ones PARAKH has published cards for. Other classes keep the usual report card only, and the HPC tab says why.
- **What the card records (my reading of the PARAKH cards; please check against the official templates):** per subject the exam has, a level for each of **awareness, sensitivity and creativity**, plus a **self** and a **peer** assessment, and a teacher's note. Then the student's interests ("All about me"), strengths, areas to work on, the teacher's feedback and the parents' feedback. Levels are Beginner / Proficient / Advanced, shown as **Stream / Mountain / Sky** on the Foundational card. I couldn't confirm those labels from an official source, so check them. The card also shows the exam's result (what families see) and attendance up to the exam.
- **Who fills it:** the class teacher (as for report cards; subject teachers and deputies can't), the principal and administrators. Office staff can read it. Self and peer levels are entered by the teacher from the students' sheets, since students don't sign in to fill them. Say if students or parents should fill their parts in the portal.
- **One card per student per exam (term).** It is not part of the published report-card snapshot and isn't in the portal yet. Say if families should see it after publication.
- **National ids on the student profile:** PEN (11 digits), APAAR id (12 digits), the date the parents consented to APAAR, and mother tongue. PEN and APAAR id are unique in a school. **Aadhaar is not stored** (it is regulated data); the portals' Aadhaar fields stay for the school to fill there. Disability (CWSN), BPL and similar UDISE+ fields are not collected yet. The CSV student import takes PEN and APAAR ID columns (spaces are dropped), and an emptied field clears an id (2026-10-21).
- **Result on the card and in UDISE+ 4.5.1 (fixed 2026-10-21):** once an exam (or scheme) is published, both use the published report card families see (its current version), so marks edited later don't change them. Before publishing, or for a student the publication has no card for, they show the live result marked provisional (HPC `resultSource: PROVISIONAL` and a PDF note; a note in the UDISE+ check column). A published card that fails its integrity check gives no result on either, and the school is alerted as for the portal.
- **Annual result for UDISE+:** `schemeId` puts an assessment scheme's weighted result in 4.5.1, only once that scheme is published. Say if a provisional scheme result is needed before publication.
- **The files (matched to the official formats on 2026-10-21):** the SDMS bulk template itself sits behind the school's UDISE+ login, so I matched the published sources instead.
  - **UDISE+:** the file follows the Ministry of Education's **Data Capture Format 2025-26**, Part B "Student details". I used the copy the Delhi Directorate of Education circulated (edudel.nic.in, Annexure A of 13-05-2025).
    - **Order:** the header block (Academic Year, UDISE Code of School, Grade/Class, Section, Section Roll No., Student National Code), then **4.1.1–4.1.20** (general profile), **4.2.1–4.2.6** (enrolment) and **4.5.1–4.5.2** (result and days attended). Each header carries its DCF field number.
    - **Values:** coded fields hold the DCF codes, not text: gender 1/2/3; social category 1 General, 2 SC, 3 ST, 4 OBC (state BC lists count as OBC, EWS counts as General and also sets 4.1.16); minority group 1–7 from the religion; mother tongue as the DCF two-digit language code. Grades are PP3/PP2/PP1 for Nursery/LKG/UKG, then 1–12. Dates are DD/MM/YYYY and names are in capitals.
    - **4.2.5 previous year:** taken from last year's enrolment here. For a promoted student new to the system it is "same school" and the class below; for a repeater, the same class.
    - **4.5:** comes from the picked exam (Pass 1, Fail 3) plus the days attended so far.
    - **Blank columns:** fields the system doesn't hold stay blank so the columns line up: Aadhaar, BPL/AAY, CWSN, nationality, out-of-school, medium/language group, stream, RTE 12(1)(c).
    - **Left out:** 4.3 (facility profile) and 4.4 (vocational), since there is no data for them.
    - **Last column:** "To check before upload" lists missing fields and values with no code (e.g. a category "BC-A1" spelling the matcher doesn't know).
  - **APAAR:** the portal's mandatory fields in its order (apaar.education.gov.in, FAQ 6): PEN, student name, DOB, gender, mobile, mother's name, father's name, name as per Aadhaar, Aadhaar number (the last two blank). Then consent, consent date, APAAR ID and status. **PEN is now required for "ready for APAAR"**, as the portal generates the id against it.
  - **To confirm:**
    - (1) Whether your SDMS template's header text and order match the DCF. If you download it from SDMS and send it, I'll align the headers exactly.
    - (2) **Mother tongue codes:** the DCF prints one language list, but an older SDMS Excel used other numbers (Malayalam 98, not 08). Check a couple in SDMS.
    - (3) The 2026 consent form has an explicit **refusal** option ("Denied" in UDISE+). We only record a consent date, so refusal shows as "Consent pending". Say if you want a consent status (given/refused) on the profile.
    - (4) Free-text category/religion/mother tongue on the profile: should these become pick-lists, so every value has a code?
- **Who downloads:** ADMIN, PRINCIPAL, STAFF (personal data for the office), not teachers. A readiness view shows what is missing per student, linked to their profiles.
- **UDISE code:** kept in the NEP policy and required before the UDISE+ export can be switched on. It prints on the files and the card.

### 🟡 D-81: Behaviour log book: choices to confirm
Built: each student has a **behaviour log book** for the year. Teachers write entries; the student and the parents read them in the portal (My school › Behaviour, PO-12), and the student's teachers on the student profile (Behaviour tab) and in Academics › Behaviour (AC-18). A new entry notifies the student and the parents in-app. A parent **acknowledges** each entry, like signing the school diary. API: `/academics/behaviour-remarks`, `/me/students/:studentId/behaviour-remarks`; migration 0046.
- **Kinds:** Appreciation, Note, Concern, Serious incident. **Categories** started as a fixed list (discipline, punctuality, uniform, classwork, participation, respect, kindness, leadership, safety, other). **Answered:** each school now edits its own list (D-88).
- **Any teacher can write** about any student enrolled this year, for example a duty teacher in the corridor. Teachers **read** entries from the sections they teach, plus the ones they wrote. ADMIN and PRINCIPAL see everything. Office STAFF can't see the log book. Say if they should.
- **Only the author, PRINCIPAL or ADMIN** can edit or remove an entry. An edit clears the parent's acknowledgement, so the parent sees the changed text and acknowledges again. Editing doesn't send a second notification.
- **Answered:** teachers can now mark an entry staff only and keep private notes on any entry (D-88).
- **Only parents acknowledge**, not the student. Entries can't be dated in the future or outside the academic year. Archived years are read-only (database guard).

### 🟡 D-72: Sign-in without a school code: choices to confirm
Built: people sign in with email and password only. If the password is right in more than one school, they pick the school from a list. API.md › Signing in without a school code has the details.
- **The list comes after the password.** Only schools where the password was right are listed. Listing them for any typed email would tell a stranger which schools an email belongs to.
- **Where the server looks:** a login directory in the platform database holds one row per account with a keyed hash of the email (not the email itself) and the school. Every account creation writes it; email changes and deactivations update it; `npm run directory:rebuild` rebuilds it.
- **Deactivated accounts** are removed from the directory (they can't sign in, and there is no reactivation yet).
- **Wrong passwords count in every school with that email.** A person with different passwords in two schools adds a failure in the other school each time; 5 within 15 minutes lock that school's account for 15 minutes. *Option:* count only where an account exists and the password failed everywhere.
- **Locked anywhere and no match:** the answer is "too many attempts" (429), so a lock is never hidden behind "wrong password".
- **Forgot password without a code:** every school with that email sends its own link, each naming its school.
- **Reworded message:** "The email or password is incorrect" (no school code).

### 🟡 D-75: Subjects per class: choices to confirm
Built (2026-10-20, at your request): Academics › Subjects is class-wise. Pick a class, then add a subject to it, either one the school already has or a new one typed in (its code is suggested). There is no separate school-wide subject list any more. `class_subjects` (migrations 0036, 0037) holds them per year; `/api/v1/academics/class-subjects` lists, adds, edits and removes them.
- **Required** (the default): every section of the class gets it, including sections created later. A section can be taken off by clicking its chip in the table.
- **Optional:** only the sections picked get it, in the add dialog or by ticking chips later.
- **Switching optional → required** gives it to the sections that lack it. Switching required → optional leaves the sections as they are.
- **Classes a week and the note** set on the class are copied to its sections, also when edited.
- **Removing a class subject** takes it off every section of the class.
- **Section subjects stay** the record that timetable, teacher assignments, exams and homework use.
- **Old API kept:** `POST /section-subjects` still works (the seed, tests and the By section tab use it). A subject the section's class lacks becomes an optional subject of that class. The By section tab only offers the class's subjects.
- **Existing data backfilled (0037):** each subject already in sections became a class subject, required when every section of the class had it, optional otherwise.
- **Required/optional lives on the class subject** now, so a subject can be optional in Class 9 and required in Class 5. The subject's own `isOptional` is only the default when it is added to another class.
- **Editing a subject's name or code** from a class changes it in every class.
- *Open:* a subject not in any class can't be seen or edited in the UI any more (the API still lists it).

### 🟡 D-80: Substitution planning: choices to confirm
Built: when teachers are away, the **home page** shows ADMIN and PRINCIPAL a highlighted count of the periods still to plan today. Clicking it opens the **Substitutions** overlay: every absent teacher with the periods they miss. For each period, ADMIN chooses a **substitute teacher**, an **activity** (extra or co-curricular, with a teacher in charge or none), or **leisure**. The highlight goes away once every period is planned. A period nobody plans is a **leisure period**. API: API.md › Attendance › Substitution planning; page AC-10b.
- **Who is away comes from Staff attendance:** ABSENT, LEAVE or HALF_DAY. Approved leave marks its days in advance, so tomorrow can be planned too. ON_DUTY counts as present. Say if on-duty teachers should need cover.
- **Half days:** with a check-in time, the teacher misses the periods that start before it. With a check-out time, the ones that end after it. With neither (a half-day leave doesn't say which half), every period is listed, and ADMIN can mark the ones the teacher still takes ("Teacher takes it").
- **Only ADMIN plans** (other roles by grant); PRINCIPAL sees the plan read-only. Say if PRINCIPAL should plan too.
- **Today and later dates only.** A past day's plan stays as it was. A period still unplanned when it ends was a leisure period.
- **Suggested teachers,** best first:
  - free in that period (not away, not teaching, not already covering)
  - teaches the section, then teaches the subject
  - fewest lessons and covers that day

  A new plan starts with the best one picked. A substitute may teach their own subject instead of the timetabled one.
- **Activities** are picked from a list (Library, Games / PE, Art & craft, Music, Dance, Yoga, Quiz, Story telling, Debate, Computer lab, Study period, Moral science), or any other can be typed. Say if you want a fixed list per school.
- **Attendance follows the plan.** The planned substitute (or the activity's teacher in charge) can open and take that period's register, even if they don't teach the section, and the register takes their subject. The cover screen lists the sections they cover today. In missing registers, a covered period is answered for by the substitute. A leisure period (unplanned, LEISURE, or an activity with no teacher) is listed apart, as no register due, and is never a missing register.
- **Notifications:** the substitute gets an in-app notice (`SUBSTITUTION`) when assigned, and another when taken off the period. None go to students or parents.
- **If the absence is withdrawn** (leave cancelled, teacher marked present) or the lesson moves, the plan is listed under "Plans no longer needed" for ADMIN to remove. It is not removed automatically, because the substitute was already told. Until then attendance ignores it: the timetabled teacher takes the register with their own subject, and the old substitute can't (fixed 2026-10-21).
- **If a lesson is removed from the timetable** (by hand, or by applying a REPLACE timetable), its plans for today and later are cancelled at once and each substitute gets the "taken off" notice; the response says how many. Past days' plans stay as history (fixed 2026-10-21: they used to block the substitute from the replacement lesson).
- **Not built:** automatic assignment of the whole day in one click, limits on covers per teacher per week, and a report of who covered how much.

### 🟡 D-79: Exam eligibility and admit cards: choices to confirm
Built: **Academics › Setup › Policy › Exam eligibility** holds two rules, each switched on or off: a minimum attendance %, and a limit on overdue fees. Each exam has an **Admit cards** tab that shows every student of the sections sitting it, with their attendance, overdue fees and verdict, and a **Generate admit cards** button. Only eligible students get a card. Students and parents see it under **Admit cards** in the portal (with a PDF to print) and get an in-app notification.
- **Both rules start off**, so every student is eligible until an administrator turns them on. Only ADMIN changes the rules.
- **Attendance** is the percentage the attendance pages already show (days or periods, by the school's mode). It counts from the start of the year to the day before the exam starts, or to today if that is earlier. Days with no register count as absent. A year with no working day yet never blocks.
- **Dues** are fees past their due date and still unpaid on the day the cards are generated, from **any year** (arrears count). The limit is an amount, and 0 means everything due must be paid. Fees not yet due never block.
- **Exemptions (my addition):** ADMIN or PRINCIPAL can allow one student to sit one exam despite the rules, with a reason (for example a medical case or a fee arrangement). Say if you'd rather have no override.
- **Generating again makes the cards match today.** Newly eligible students get a card, existing cards get the current date sheet, and a card is **withdrawn** from a student who is no longer eligible or has left the section (the reason is kept). So a student who pays their dues gets a card on the next generation. Once the exam has started, attendance stops changing.
- **Issued cards follow the timetable (fixed 2026-10-21):** when a paper is rescheduled, moves room, or is added or removed (on the exam, in the calendar's exam timetable, or by applying a generated exam timetable), issued cards show the papers as they are now, without generating again. Who holds a card still changes only on generation.
- **Archived years are read-only for cards and exemptions too (fixed 2026-10-21):** migration 0052 adds the archive trigger to `admit_cards`, and granting or removing an exemption in an archived year answers 409.
- **Who sees what:** ADMIN, PRINCIPAL and STAFF see eligibility and print cards; teachers don't. ADMIN and PRINCIPAL generate cards and grant exemptions. Removing an exam removes its cards and exemptions.
- **The card** shows the letterhead, the student's name, admission no., class and roll no., the section's papers (date, time, subject, room) and signature lines. It has no photo (students have none) and no hall-ticket number; the admission no. identifies the student. A section's cards print together as one PDF.
- **Notifications are in-app only for now.** When email and WhatsApp are ready, add them to the channels in `communication/subscribers/admitCards.subscriber.js`. The email channel already exists and is a one-word change.
- **Not built:** blocking marks entry for students without a card (a teacher can still record marks for them), and partial eligibility per paper.

### 🟡 D-78: Generated timetables and AI agent tools: choices to confirm
Built: class and exam timetables are generated as **drafts** that someone applies (API.md › Generating timetables). The same features are offered as **agent tools** over REST and MCP (API.md › AI agent tools). The solvers are pure code with no database (`academics/scheduling/solvers`). In tests they fill a 48-of-48-period week, and a teacher teaching 48 of 48, within a second, without breaking a rule.
- **Drafts first (my choice):** generating never changes the timetable or an exam. Applying writes everything at once, applies only once, and is refused if the bell schedule, sections, subjects, teacher assignments, timetable, the exam's papers or other exams changed since the draft was made ("generate again"). An agent can explore freely and only `apply` changes anything.
- **FILL is the default mode:** lessons already on the timetable stay, and only what is missing is placed. REPLACE plans the sections' week again and removes their current lessons when applied.
- **Incomplete drafts:** a class draft with classes left over applies only with `allowIncomplete` (the rest added by hand). An exam draft must be complete, because the exam's calendar timetable needs every paper.
- **Defaults:** a subject's classes are spread over the days its teacher and section are available, at most `ceil(classes a week ÷ days)` a day (2 with a double). Doubles count in the classes a week and never span a break. Teachers have no daily or in-a-row limit unless one is set. Exams: one paper a day per section, one 09:30–12:30 sitting, a subject sat at the same time by every section of a class, spread evenly over the window.
- **Rules are sent with each request**, not stored as school settings. Each draft keeps its rules, and the screen starts from the last draft's. Say if you want saved school-wide rules (teacher availability, labs, half-day Saturdays) instead.
- **Rooms:** only shared rooms named in a subject rule (a lab) are checked. Sections have no home rooms and there is no room list.
- **Not built:** invigilator duties for exams, teacher preferences beyond unavailability, and combined classes (two sections taught together).
- **Changing the timetable mid-year:** missing-register reports for past days use the timetable as it is now, as they already do after a hand edit. An effective-from date on timetables would fix it if that matters to you.
- **Drafts are kept** (they are small). Tell me if old ones should be cleaned up.
- **Agent access (your decision, later):** an agent uses the signed-in person's access token, so it is limited to what they can do. A new permission, `administration.agentTools.use`, gates connecting at all (every employee role by default; each tool also needs its own permission). Access tokens are short-lived, which is fine for trying it with Claude Code. For agents that run unattended you would need long-lived **agent keys** (per person, revocable, perhaps read-only by default) or OAuth for MCP. Tell me which you want when you get there.
- **MCP:** stateless HTTP with JSON responses (no event stream, sessions or batches). That is enough for tools; prompts and resources can come later.

### 🟡 D-77: Teacher assessment buckets: choices to confirm
Built as you asked. An admin gives an assessment scheme one or more **buckets**, e.g. Unit Test 1 20% + Half-Yearly 60% + **Teacher assessments 20%**; exam and bucket weights add up to 100. Teachers add any number of tests, assignments, projects and other items to a bucket for a subject and section they teach, and enter marks. Homework counts too: set its bucket ("Counts toward") when you give it, and its graded submissions are its marks.
- **The average (your choice):** per subject, a student's counted items are averaged, each item's percentage counting equally (a 10-mark homework weighs as much as a 50-mark project). The average fills the bucket's weight.
- **Missed items (your choice):** a missing entry or ABSENT counts 0%. EXEMPT and MEDICAL leave the item out of that student's average. Homework not handed in counts 0% unless the teacher marks the student exempt.
- **Counting (your choice):** each item has a "counts toward the final result" switch, on by default.
- **An item nobody has marks for yet is left out**, so adding a test doesn't drop everyone to 0 until marks are entered.
- **No items:** a subject with no marked items in a bucket leaves the bucket out, and its exams share the weight (as with an exempt exam). A student exempt from every item is treated the same way.
- **Pass marks** come from the exams only; a bucket has none.
- **Same weight for every subject:** a bucket's weight, like an exam's, is the same for all subjects of the scheme.
- **Who:** the subject teacher (a class teacher: every subject of their section), ADMIN and PRINCIPAL. Item types are labels only.
- **Locking:** once the scheme's results are published, its bucket items, their marks and their switches are locked; withdraw the results to change them. Grading a counted homework is not blocked: it changes the live results, not the published version.
- **Buckets are kept** while they have items: renaming or reweighing keeps them; removing one (or the scheme) is refused until its items are moved or deleted.
- Co-scholastic subjects (graded, not marked) don't take buckets.

### 🟡 D-76: Removing an exam
`DELETE /academics/exams/:examId` (ADMIN, PRINCIPAL) removes an exam with its papers and its exam-specific result-policy assignments. It is refused while the exam has published results, recorded marks, or a place in an assessment scheme. The exam's name can then be used again in the year (the unique name now counts active exams only).
- **Clearing marks (2026-10-21):** `DELETE /academics/marks/:marksId` clears one entry. The rules are the same as for recording it, so a cleared entry is allowed after results are published, as an edit is (the published snapshot does not change). Once every entry is cleared, the exam or paper can be removed. Say if clearing should be refused once results are published.
- **Bulk marks save (2026-10-21):** it stays all or nothing, like the other bulk endpoints. Every entry is checked first, and the refusal lists every refused entry, so nothing is saved until all of them are fixed.

### 🟡 D-74: Admission numbers and roll numbers: choices to confirm
Built: the server generates admission numbers, and roll numbers follow the school's rule. API.md › Roll numbers has the workflow.
- **Admission number format:** `ADM26-0001` = the admitting academic year's start year + a counter per school and year (4 digits, grows past 9999). Nobody can type or change it, not even in a CSV import. Existing students keep their numbers. *Option:* let an import carry old numbers when moving from another system.
- **Roll-number rule** (one per school, ADMIN and PRINCIPAL change it): **alphabetical** by first, middle, then last name; or **by last year's result**, best percentage first, students without a result after them alphabetically.
- **"Last year's result"** is the student's published final result of the previous academic year (from the assessment scheme, else the FINAL exam). Failed students are still ranked; withdrawn or incomplete results count as none.
- **When numbers change:** only when someone runs "Assign roll numbers" (a section, a class or the whole year; a preview shows the new order first). New admissions after that get the next number at the end; nothing is renumbered silently. Promotion into a new year numbers the new sections by the rule.
- **Students who left** a section are numbered after the current ones (so their old numbers change). *Option:* keep their numbers and leave gaps.
- **Published report cards** keep the roll number they were published with; the next version shows the new one.
- **A number already used** (2026-10-21): typing one in (new enrollment, edit, or moving a student to another section with their number) is refused with a message that names the section and the student holding it ("Roll number 6A-012 is already used in Class 6-A, by Asha Rao"). Students who left keep their numbers, so they still count. A removed row is not named. Automatic numbering skips a number typed in ahead of the series instead of failing.

### 🟡 D-73: Formats for academic years, classes and names: choices to confirm
Built so the same thing can't be entered twice in two spellings. API.md › Names and codes has the rules.
- **Academic year name** comes from the dates: 2026-06-01 to 2027-03-31 is "2026-27"; a year inside one calendar year is "2026". At most 13 months and two calendar years. Years can't overlap, archived ones included. Existing names stay as they are; the format applies to new years and edited dates.
- **Classes are levels:** Nursery, LKG, UKG, Class 1 … Class 12. Typing "Grade 1", "Std 1", "I" or "class-1" finds Class 1. A class's level can change only while it has no sections. *Open:* do you need Pre-KG/Playgroup, or streams for Classes 11–12 (Science, Commerce)? Today streams would be sections.
- **Sections** keep 1–5 letters or digits in capitals (A, B, SCI1).
- **Subject codes** are 2–10 capitals, digits or "-", starting with a letter.
- **Every other name** (subjects, fee heads, plans, concessions, leave types, hostels, rooms, routes, stops, exams, grade scales…) is trimmed and unique ignoring capitals; duplicates get a readable message such as "A fee head named Tuition already exists".
- **Existing data:** migration 0033 renames classes it recognises ("Std 5" → "Class 5") and stops with a list if two existing names differ only by capitals or spaces. Nothing is merged silently.
- **Not covered:** vendor and item names (no uniqueness before either), and fee structures without a class can still share a name.

### 🟡 D-66: Three attendance systems: choices to confirm
Built: a school picks **once a day**, **forenoon and afternoon**, or **every period**, for the whole school or per class, starting from a date. How each counts is in API.md › Attendance.
- **Switching modes:** a change starts tomorrow by default. It can start earlier only if no register has been taken in those classes from that date, so old registers keep their meaning.
- **A register not taken:** a session not taken counts as half a day absent, like an untaken day today. For periods, only periods actually taken count as "held".
- **Half day:** cannot be marked in a forenoon or afternoon register (the two sessions already make the halves). In a period register it is worth half that period.
- **Period-wise day:** present when at least 50% of the periods taken were attended. This is one school-wide setting, and it also re-evaluates past days.
- **Period registers follow the timetable:** a period can only be taken if the section has a class then, and the subject comes from the timetable. A one-day substitute is not modelled yet; changing the slot's teacher works.
- **Class teacher away:** only ADMIN or PRINCIPAL can take the daily register. *Option:* a deputy class teacher per section.
- **Last year:** a teacher still sees last year's sections (not its students). *Option:* current year only.
- **Absence alerts:** parents get one alert per missed session; in period mode, one per day at the first missed period.

### 🟡 D-71: Free periods and one mode for the whole school (round 9): choices to confirm
Built as you said (DECISION_LOG.md › D-66, round 9). These stay as built unless you say otherwise:
- **A timetabled teacher who teaches no subject in the section** (the timetable allows any teacher in a slot) can take and see that one period's register, nothing else of the section. *Option:* refuse them.
- **No future free periods:** a period can be marked free for today or a past day, not ahead for planned leave. *Option:* allow marking ahead.
- **A period with nothing timetabled** can be marked free too; whoever takes its register is not a substitute (nobody is replaced).
- **Removing a free period after the edit window** needs the override reason, as for registers.
- **Free periods in the missed-registers report** are listed separately, never as missed.
- **API changes for the app:** the dashboard shows the school's modes over the range (no per-section mode); the attendance policy has no `classModes`.
- **Class-level modes were removed by the migration.** That is safe only because no school is live with per-class modes.

### 🟡 D-70: Attendance as you answered (D-66): choices to confirm
Built (DECISION_LOG.md › D-66).
- 🟡 **Substitutes (period-wise only; round 9, see D-71):** only a teacher of the section (a subject teacher, the class teacher or the deputy) can stand in; otherwise the period is marked free. Anyone other than the timetabled teacher who takes the register is recorded as a substitute.
- 🟡 **Missed registers:**
  - Each evening (19:30 India time), every teacher gets one in-app notice for the registers they missed that day.
  - The deputy is never held responsible. A register whose class teacher's account is deactivated is listed as "unassigned".
  - Past days are checked against today's timetable, because the timetable keeps no history.
- 🟡 **Per-subject attendance:**
  - In period-wise classes, each subject has its own held / attended / percentage / days attended.
  - A half-day mark in a period counts as attended for "days attended".
  - The overall figures stay alongside.
- 🟡 **Deputy class teacher:**
  - One per section. The deputy takes daily registers and sees the section's students, attendance and timetable.
  - Marks and homework only for the subjects they teach; report cards stay with the class teacher.
- 🟡 **A refused mode change saves nothing**, including other policy settings sent in the same request.
- 🟡 **Removing a mark (2026-10-21):** a saved mark can be taken out of a register by whoever may take that register, under the same lock and archived-year rules. When the last mark goes, the register goes too, so it shows as not taken and appears in missing registers again. My reason: a register with nobody marked in it would still count as held. Say if an empty register should stay "taken" instead.

### 🟡 D-69: Owners, handovers and activity logs: choices to confirm
Built as you answered D-67 (DECISION_LOG.md › D-67). Small choices, staying as built unless you say otherwise:
- **Upcoming assignments move too.** A handover also moves the old operator's assignments that have not started yet, keeping their start date, so the old operator has no access now or later.
- **Already holding the same role:** if the new operator already holds that role for overlapping dates, the handover is refused (409). *Option:* skip that one and keep theirs.
- **Built-in managers:** a handover from a built-in manager account (for example the hostel manager) moves their duties, but their role still gives them access. To remove it, change their role or deactivate the account.
- **Only one "responsible person" field exists today:** the hostel warden. Transport driver and attendant are plain names, not accounts; library and inventory have no in-charge fields. Add more when you want them, and handover will carry them.
- **Log dates** (`from`/`to`) are whole days in UTC, not the school's time zone.
- **Sign-ins** are in the central log (module `auth`), not in module tabs.

### 🟡 D-64: Hostel, flexible assignments: points to confirm
- **Pre-booking:** a student with an active enrollment in any year can be booked, so next year's room can be booked in March. Leavers' bookings are cancelled automatically.
- **Dates:** `toDate` is the last night. A transfer from day D ends the old bed on D−1. A booking that has not started can be cancelled; a stay that has started must be vacated, and a future move-out date is allowed.
- **Roll-over at year end** continues each resident in the same bed for the new year, as a new linked booking. It skips leavers, beds already taken and residents who no longer fit the hostel's gender rule, with a reason each. It is best-effort, not all-or-nothing.
- **Resources tied to a bed** (locker, cupboard) move and shrink with it. On a transfer, hostel-wide items (mess plan, laundry plan) continue and room items end. A student has at most one mess plan and one laundry plan per day.
- **Fees:** the monthly fee of a resource is stored on the resource only, and nothing is invoiced yet. When hostel fees are invoiced, the fee will be copied onto each assignment so later price changes do not rewrite history.
- **Old allocation data** was dropped by the migration, not converted. That is safe only because no school is live. Tell me if any real data exists.
- **Cancelling a transfer's booking (2026-10-21):** the student gets the old bed back, running to the cancelled booking's end. Resources that ended with the old bed run on with it again, and a mess or laundry plan split by the move becomes one piece again. If someone else has booked the old bed since, or the room is closed or under maintenance, the cancel is refused with a 409 that says why. Sending `restorePrevious: false` cancels anyway and leaves the student without a bed. A locker that someone else took in the meantime is not given back; the response lists it under `resourcesNotRestored`. A room item that ended with the old bed comes back to the bed's end, even if it was meant to end earlier.
- **Bed availability and the boys/girls rule:** with `?studentId=`, availability lists only the hostels that student may stay in. A student with no recorded gender sees every hostel, because booking allows that too. `?gender=OTHER` lists only co-ed hostels.

### 🟡 D-09 / D-10: Results: points to confirm
Configurable result policies and frozen, sealed report cards are built (DECISION_LOG.md › D-09, D-10). These choices need your confirmation:
- 🟡 **Grace counts in the total** (`graceCountsInTotal`, default true), and the subject's grade uses the graced marks. Some boards keep grace out of the aggregate: set it to false.
- 🟡 **In assessment schemes, an absence counted as zero is 0% for that exam,** not an automatic fail of the year. The weighted result decides. Excluded absences (exempt, medical when excluded) drop that exam, and the other exams' weights are rescaled. Theory/practical pass rules apply in each exam's own result; the weighted subject is judged on its weighted total.
- 🟡 **Co-scholastic subjects in a scheme show the latest exam's grade.** Grades are not averaged.
- 🟡 **Ranks are hidden on the printed PDF too** when the policy hides them from families, because the card goes home.


### 🟡 D-17 to D-21: Fees: points to confirm
Built as you asked. The details are in DECISION_LOG.md › D-17 to D-21. These choices need your confirmation:
- **Plan changes:** a student's plan can change only while nothing of the year is paid; unpaid invoices are cancelled and re-issued under the new plan. The alternative is to refuse every change once invoices exist.
- **Concessions:**
  - Several concessions **stack**: percentages add up (10% + 20% = 30%), then fixed amounts. The alternative is one per student, or the best one only.
  - One granted mid-year lowers only the **unpaid** installments; paid invoices are never touched.
- **Late fees:** the delay is counted **from the end of the grace period**. The alternative is counting from the due date.
- **Online payments:** the minimum part-payment is a fixed **100.00**. The alternative is a per-school setting.
- **Credit:** credit from overpayments is applied to later bills **by an accountant**. The alternative is applying it automatically to the next invoice.
- **Fee heads in use (2026-10-21):** a fee head can no longer be removed once a fee structure or concession names it, or any invoice has a line for it. Cancelled invoices count too. Before this, removing one was allowed. The alternative is to block it only for live structures.
- **Names of staff (2026-10-21):** families now see who received a payment (`receivedByName`) on their invoice page, like a receipt's "received by". The alternative is to hide staff names from families.

### 🟡 D-16: Money representation
- **Database:** `numeric(12,2)`.
- **API:** plain numbers with 2 decimals (`5400.5`).
- **Arithmetic:** integer paise in `common/money`, so 0.1 + 0.2 issues never happen.
- **Currency:** each school's `tenants.currency` (default INR).

Stripe-style integer minor units in the API would be stricter, but they're awkward for school admin screens. Changing later would be a breaking API change, so decide before launch.

### 🟡 D-28: Reports read other modules' tables directly
`reports/*/repositories` run aggregate SQL straight over academics, finance and users tables. It's a *read model* and a deliberate exception to "other modules only through their `index.js`", because one SQL `GROUP BY` beats loading thousands of rows through services.

**Cost:** renaming a column in another module means updating the report SQL, and the test suite catches it.

At scale, point these queries at a read replica or materialized views.

### 🟡 D-29: Exports are synchronous
Files are built in the request.
- Attendance grids are capped at 62 days.
- Roster, collections and defaulters exports are not capped.

That's fine for a school of a few thousand students. For very large schools, switch to "export job → stored file → signed download link". The storage layer and signed URLs needed for that already exist.

### 🟡 D-31: Report card PDF is a clean default layout
It has the school name, student details, a marks table, totals, grade, result, rank and class average.

**Update (Phase 6):** the school logo (`PUT /administration/settings/logo`) now appears on report cards and fee receipts, with the school's address and contact line in a shared letterhead (`common/export/branding.js`).

Schools usually want their own report-card format. Treat the template as a per-school setting before launch.

### 🟡 D-33: How files are stored and who can reach them
- **Bytes:** in the storage driver (local disk or S3).
- **Metadata:** in MongoDB (`stored_files`): owner, category, type, size, uploader.
- **Downloads:** always through 15-minute signed links. Storage keys are never returned.
- **Owners:** files belong to an owner: school, student, staff member, homework, submission, announcement, or general.
  - `/api/v1/files` is for the office (ADMIN, PRINCIPAL, STAFF upload; ADMIN and STAFF delete; reading per AR-C2A-2): student documents, staff documents, general files. The principal's upload was missing in the code until AR-INT2-5.
  - Homework files are reached **only** through homework endpoints, so homework access rules apply. The school logo goes only through settings.
- **Deleting a file removes its bytes immediately.**

If you need retention (for example, admission documents kept for N years), switch to soft delete plus a purge job.

### 🟡 D-35: Homework rules
- **Who sets it:** a teacher sets homework only for a section and subject they teach (the same scope as marks, D-11). ADMIN and PRINCIPAL can set any homework.
- **Due date:**
  - It cannot be in the past.
  - Late submission is **off by default**; teachers can switch it on per homework. Late work is marked `LATE`.
- **Submitting:**
  - Only the **student** submits. Parents can view but not submit.
  - A submission is text and/or one file.
  - The student can resubmit until it is graded. **Returned** work (`RETURNED`, "redo this") opens it again.
- **Marks** are optional (`maxMarks`). Awarded marks cannot exceed the maximum.
- **Deleting:** homework with submissions cannot be deleted.
- **Notifications:** new homework goes to the section's students and their parents. Graded or returned work goes to the student and their parents. Both are in-app only, to keep SMS costs down.

### 🟡 D-38: Archived academic years are read-only, enforced in the database
- **Archive:** `POST /academics/academic-years/:id/archival`, ADMIN only. The year must have ended and must not be current. `DELETE …/archival` restores it.
- **Enforcement:** triggers on every academic table reject writes to an archived year with a 409 ("Academic year 2025-26 is archived and read-only"). That covers sections, enrollments, exams, marks, attendance, timetable, calendar and homework, so jobs, imports and future modules cannot bypass it. A middleware also rejects writes early when the year comes from the `X-Academic-Year-Id` header.
- **Fees are not frozen:** arrears from an old year must stay payable.
- **Order of year-end:** archiving is refused while students are still ACTIVE in that year ("12 students are still active in 2025-26. Promote them or mark them as left first."). Once a year is archived, its enrollments cannot be closed.
- **Operations modules are not frozen:** hostel and transport rows belong to a year but are not frozen, so staff can still vacate or end them.
- **Families and other years** (2026-10-21): the portal lets a family pick any year the child was enrolled in (archived or not, and a next year they are already promoted into). Those years are read-only in the portal: while one is picked, the server refuses signing the diary, applying for or cancelling leave, acknowledging remarks and submitting homework (409), and the UI hides those buttons. The check is on the year being looked at (the header), not on the record's own year; archived years stay blocked by the database as before. The portal home page stays on the current year. Fees, library, transport and hostel pages don't change with the picked year.

The alternative was "archive = move rows to cold storage". It isn't needed at school-sized data volumes; indexes keep old years cheap.

### 🟡 D-42: Deployment is container-first; registry and host not chosen
- **Built:** a Dockerfile (Node 24, non-root, tini, healthcheck) and `docker-compose.yml` with api, worker, a one-off migrate service, PostgreSQL 18, MongoDB 8 and Redis 8.
- **CI:** GitHub Actions runs format, lint, a migration drift check, the e2e suite on Node 22 and 24, and an image build.
- **Untested here:** Docker is not installed on this machine, so the image and compose file have **not** been built. CI will build the image on the first push.
- **Your call:** the image registry and host (ECS, Cloud Run, Kubernetes, Fly, or a VM), and whether to auto-deploy to staging. Pushing images needs those secrets.

The engines field is now Node ≥ 22, because Node 20 reached end of life in April 2026.

### 🟡 D-43: Schools are onboarded by an operator CLI
`npm run school:create -- --name … --code … --admin-email …`:
- creates the school's databases and migrates them;
- registers the school;
- invites its first admin with a 7-day set-password link.

Self-service sign-up (a school registering itself) is not built.

### 🟡 D-46: API messages stay English; clients localise by error code
Every error has a stable `error.code` and field-level details. Localising server messages is only worth it for notification templates (SMS and email to parents). The plan is in OPERATIONS.md › languages.

---

### 🟡 D-53: Transport capacity rules
- A route with no vehicle takes no assignments, because capacity is unknown.
- Pick-up-only and drop-only riders take a full seat.
- Ending an assignment frees the seat at once, even with a future end date.
- Registration numbers are compared without spaces or hyphens.
- Stop fees are stored but **do not create invoices**. Linking them to finance's Transport fee head is a natural next step.

### 🟡 D-57: How loss of pay (LOP) is calculated
- **The charge:** gross pay (basic plus every earning line, including HRA as a percent of basic) ÷ days in the month × LOP days.
  - The alternative is basic plus fixed components only, a one-line change in `payrollMath.util.js`.
- **Absent and half days:** they cost the unworked part, minus any approved paid leave.
- **Leave:** approved unpaid leave costs pay. A LEAVE mark entered by hand with no request costs nothing.
- **Unmarked working days cost nothing.**
  - The alternative is to treat them as absent.

### 🟡 D-58: Payroll and leave rules
- **Finalized month:**
  - Once a month's payroll is finalized, that month is closed: attendance and leave changes touching it are refused.
  - Finalization does not recompute; recalculate first.
  - Later corrections would be arrears (not built).
- **Salary revisions:**
  - They start on the 1st of a month.
  - No pro-rating for joiners or changes mid-month.
  - A revision cannot be edited; you add a new one.
- **Leave quotas:**
  - Quotas are per calendar year, so a request must stay inside one.
  - There is no unlimited leave type (use a large quota).
  - Days outside any academic year count as calendar days.
- **Net pay** cannot go below 0. A deduction larger than pay is not carried forward.
- **Who decides:**
  - Nobody approves their own leave.
  - Rejecting needs a note.
  - Applicants can cancel while the request is pending; ADMIN can cancel after approval.

### 🟡 D-59: Inventory rules
- **Discontinued items:** "inactive" from the spec became `discontinued`, because `isActive` means soft-deleted here. Discontinued items stay visible and issuable, take no receipts, and are left out of low-stock.
- **Valuation:** average cost is kept to 2 decimals, so valuation can be a few paise off. The alternative is a running stock value.
- **Movements:**
  - An ISSUE needs a recipient (a user or free text).
  - A RETURN is not linked to an issue and not capped at what was issued.
  - A RECEIPT may have no vendor (donations, opening stock).
- **Low stock:** an item is low when stock ≤ its reorder level. The `inventory.item.lowStock` event fires only when an item crosses that level. It now notifies ADMIN and STAFF in-app, once per movement (added at merge).
- **GSTIN:** checked for format only, when the school's country is IN.
- **Unit:** whole units (PCS, BOX…) take whole quantities, and an item's unit cannot change once it has stock movements.

### 🟢 D-61: Action endpoints are named in two styles
- **Older modules** use nouns: `/result-publication`, `/cancellation`, `/finalization`, `/archival`.
- **Some new ones** use verbs: `/loans/:id/return`, `/allocations/:id/vacate`, `/assignments/:id/end`.
- Both are common REST practice, and all are `POST` returning 200 or 201. I left them as built rather than churn the API.
- If you want one style, it's a mechanical rename. It is breaking, so do it before any client exists.

---

### 🟡 D-44: Backups: targets and the first restore drill (later, with drill data)
**Your question: is this scheduled work?** Not inside the application. `npm run backup` is a script that the host's scheduler runs:
- **On a VM:** a cron line, e.g. `0 2 * * * cd /srv/school && npm run backup`.
- **On Kubernetes:** a CronJob.
- **On ECS:** a scheduled task.

With managed databases, their **automatic backups and point-in-time recovery are the primary protection**: they are scheduled by the provider, and you only switch them on. The script is the portable, provider-independent copy.

**Agreed:** run the restore drill once there is drill data. The steps are in OPERATIONS.md › backups. Still to confirm then: the targets (at most 15 minutes of data lost, at most 2 hours to restore).

## Audit remediation (2026-11)

### AR-B1-1 (AUD-012): Idempotency-Key on money-moving writes
- **Where:** counter payments, payment orders and confirmations (staff and parent portal), payment refunds and credit refunds. Other POSTs do not take it yet; the mechanism (`src/common/http/idempotency.js`, table `idempotency_keys`) is generic.
- **Scope of a key:** school + user + operation. A key lives **24 hours** (`IDEMPOTENCY_TTL_HOURS`), then may be used again; expired keys are purged daily.
- **Behaviour:** a repeat of a completed request gets the stored response (same status and body, header `Idempotent-Replayed: true`, no second audit entry); concurrent repeats wait for the first and get its result; the same key with a different body is **422**. Keys must be 8-255 printable characters (400 otherwise). A request that failed (4xx) stored nothing, so it may be retried with the same key.
- **Exactly once:** the key is claimed in the same transaction as the write. For a payment order, the gateway order is created before that transaction, so a concurrent repeat can leave one unused gateway order (nothing is charged on it).

### AR-B1-2 (AUD-012): Duplicate counter payments need confirmation
- Refused with **409** unless the request sets `confirmDuplicate: true`: the same non-cash instrument (method + reference) already recorded on the **same invoice** at any time, or the same method, amount and reference (none for cash) on the same invoice within **10 minutes** (`DUPLICATE_WINDOW_MINUTES`). The error's `details[0].duplicateOf` names the earlier receipt; the counter page asks "Record another payment?" and resends with the flag.
- One cheque for two siblings' invoices is two invoices, so it passes. Online payments are not checked (one per gateway order).

### AR-B1-3 (AUD-012): Void versus refund
- **Void** (`POST /finance/payments/:paymentId/void`, reason required): for a counter payment that was never really received (keyed twice, wrong invoice, a bounced cheque). Permission `finance.payments.void`, **ADMIN** by default (like approving a refund). The invoice owes the amount again, the payment becomes `VOIDED` (who, when, why kept on it; receipt number kept, receipt PDF marked VOID), and a reversing journal entry is posted **dated the day of the void** (the original day's books are not rewritten). The audit log has the request with its reason.
- **Refund** instead: online payments (the gateway holds the money), and any payment with a refund (processed or waiting for approval) or with credit kept from it. No time limit on voids; voided payments drop out of collection reports and statements.

### AR-B1-4 (AUD-014): The dates a counter payment may carry
- **Rule (school's time zone):** never in the future; never before the invoice's issue date (no override); at most `paymentBackdateDays` before today, a new finance setting, **default 7**, 0-365, changed by administrators. Older dates only by an **ADMIN** with `backdateReason`, which is kept on the payment (`payments.backdate_reason`), in the audit log and in the collections export.
- **Stored instant:** today = the time of recording; an earlier day = noon of that day at the school, so every report shows the chosen date (a date-only value used to be midnight UTC, the day before west of Greenwich). The receipt prints the school's date.
- **Day-end report:** the fee-collections export now lists receipts by the day they were **recorded** (entered at the counter; confirmed by the gateway for online payments), with "Recorded on" and "Paid on" columns, so a day's export always equals the receipts issued that day. Dashboards and the ledger keep using the date paid.
- **Not done:** no rule about archived academic years (collecting last year's arrears is legitimate); GET `/finance/settings` also returns `today` and `earliestPaymentDate` for the counter's date picker.
- **Demo seed:** opens the window to 365 days while it writes the year's payment history, then sets 7.

### AR-B1-5 (AUD-009): Gateway refunds in three steps
- **Approve (transaction 1):** checks and plans the refund under the payment's lock and marks it `SUBMITTING` with its approval. No number, no ledger entry, no money moved in the books yet; its amount is set aside so other refunds of the payment cannot take it.
- **Ask (no transaction):** the gateway is called with a 10-second timeout (`GATEWAY_TIMEOUT_MS`, every gateway call has it now) and the refund's id as idempotency key (Razorpay's `X-Refund-Idempotency` header and the refund `receipt`; the mock gateway honours it).
- **Record (transaction 2):** accepted -> numbered, moved and booked (`PROCESSED` / `PENDING`), once; whatever the payment's credit and invoice can no longer cover goes to `unallocated` (refund suspense, `needsReview`, which now lists any refund with an uncovered part). Refused (4xx or a failed refund) -> back to `REQUESTED` with `gateway_error`, API 422, as before. No answer (timeout, 5xx) -> stays `SUBMITTING`; the API says the answer is awaited.
- **Never twice:** a `SUBMITTING` refund cannot be approved again (409). The webhook matches a refund made here by its `receipt` (our id) even before we stored the gateway's refund id, so it is never booked as a second, dashboard refund. A job (`finance.reconcilePayments`, every 15 minutes) asks the gateway again, with the same key, about refunds `SUBMITTING` for more than 10 minutes.
- **Behaviour kept:** an administrator's refund (or one within the approval limit) still runs at once; a refusal still leaves nothing paid and nothing booked.

### AR-B1-6 (AUD-051): Online payments checked with the gateway
- **Timeouts:** every Razorpay call has a 10-second `AbortSignal.timeout` (`GATEWAY_TIMEOUT_MS`).
- **Confirmation:** after the checkout signature, the payment is read from the gateway (`fetchPayment`): it must belong to the order and be **captured**; an authorization only is answered 422 "not captured yet" and left PENDING (the reconciliation job settles it once captured). Gateway unreachable: 422, left PENDING.
- **Mismatch** (amount or currency differs from the order, from the confirmation, a webhook or the job): never settled; the payment keeps PENDING with `review_reason`, is listed by `GET /finance/payments?needsReview=true` (Payments > status "Needs review"), and administrators and accountants get one notification (`PAYMENT_REVIEW`, in-app and email). The webhook still answers 200 (`handled: false, needsReview: true`) so the gateway stops retrying. There is no in-app "resolve" action: staff settle it with the gateway (refund there, or the family pays the rest).
- **Reconciliation job** (`finance.reconcilePayments`, every 15 minutes per school): online orders PENDING for more than `PAYMENT_ORDER_RECONCILE_MINUTES` (default 15) are looked up (`orderPayments`); a captured payment is settled as its webhook would have; an order nobody paid (and with no authorization) becomes **EXPIRED** after `PAYMENT_ORDER_EXPIRY_MINUTES` (default 1440 = 24 h). A capture reported later still settles an expired order. Flagged orders are left for a person.
- **Not done here:** 401 instead of 422 for a bad webhook signature, event-id/timestamp replay checks and the webhook URL built from `APP_URL` (API-010 e/f) are outside this item.

### AR-B1-7 (AUD-063): Received, refunded and net on the fee dashboards
- **Names:** gross receipts are `received*` (`receivedThisMonth`, `receivedThisYear`, `byMonth[].received`), money paid back is `refunded*` (refunds processed or pending at the gateway, by when they were executed), and `netCollected*` is received less refunded. The per-class figure is `netCollected` (what the invoices hold as paid). The older names (`collectedThisMonth`, `collectedThisYear`, `byMonth[].amount`, `byClass[].collected`) stay as aliases for existing clients.
- **Month:** "this month" is now bounded to the calendar month at the school (it used to count every payment dated after the 1st, including later ones).
- **Export:** the fee-collections export has a "Refunded since" column (what has been paid back from each receipt so far). A separate refunds export by date was not added.
- **Screens:** Overview shows "Net of refunds, this year" and "Received this month" (with the month's refunds and net); the Fees tab shows "Received and refunded by month" and "Collected (net of refunds)" per class.

---


- **AR-G-1 (AUD-005):** the backup and restore logic moved from `sh` loops into `scripts/backup.js` / `scripts/restore.js`; `backup.sh` / `restore.sh` stay as thin wrappers (no pipes left, so `pipefail` has nothing to guard). Reasons: the registry is read in-process (a failure is an exception, not an empty loop), connection strings are parsed properly, passwords never reach `argv`, and the manifest, checksums and row counts are JSON. Dumps and restores use `POSTGRES_ADMIN_URL` with the database name swapped (direct, owner role), not the API's pooled URL.
- **AR-G-2 (AUD-005):** a restore **drops and recreates** each restored database (a school on its own server: its schemas are emptied) and then verifies exact row counts. `pg_restore --clean` into a live database would leave objects newer than the backup behind and break the next migration. A school's previous files are moved to `.pre-restore/`, never deleted.
- **AR-G-3 (AUD-005):** a backup in which a school of the previous complete backup is missing still completes but **exits non-zero and prunes nothing** (`BACKUP_ALLOW_FEWER_SCHOOLS=yes` once after a deliberate deletion), so a damaged registry cannot age the last good copies out. One failing school does not stop the others; the run ends non-zero and is kept as `<stamp>.incomplete`.
- **AR-G-4 (AUD-002):** scheduling is outside the API: `scripts/backup-scheduler.js` for the compose `backup` service (daily 20:30 UTC = 02:00 IST by default, health check = age of the last complete backup), cron / systemd / CronJob examples for other hosts. Recovery targets in OPERATIONS.md stay **proposals** (RPO 15 min managed / 24 h portable, RTO 1 h per school / 4 h platform) until the owner confirms D-44; provider PITR settings are still unverified. Nothing was scheduled on real infrastructure.
- **AR-G-5 (AUD-077):** one Dockerfile with targets `api` (default), `worker` and `backup` instead of one image for everything: the worker gets a heartbeat-file health check (`WORKER_HEARTBEAT_FILE`), the backup job gets `pg_dump` 18, the MongoDB tools (pinned tarball + SHA-256; no Debian arm64 apt package exists) and `rclone`, and no Chromium. `PDF_BROWSER_NO_SANDBOX` moved from the image to the containers that need it. Base image pinned to `node:24.22.3-bookworm-slim@sha256:873f…4530` (looked up on Docker Hub 2026-11-30). Images not built locally (no Docker): the runtime file set was rehearsed by staging the `.dockerignore`d tree and running `migrate.js` and `provisionTenant` from it.
- **AR-G-6 (AUD-078, AUD-002):** `docker-compose.yml` stays the development stack (labelled, API port bound to 127.0.0.1); `docker-compose.prod.yml` is the one-server production example with Caddy (automatic TLS) in front of both the API and the web app's container on one domain, required secrets (`${VAR:?}`), authenticated MongoDB/Redis on an internal network, limits, log rotation and the scheduled `backup` service. Caddy keeps no access log of its own (it would record signed download tokens). Not run (no Docker); CI checks that it parses.
- **AR-G-7 (AUD-075):** the API keeps idle connections 65 s (`HTTP_KEEP_ALIVE_TIMEOUT_MS`), headers 66 s, whole requests 120 s (`HTTP_REQUEST_TIMEOUT_MS`); proxies keep upstream connections 55 s and wait 125 s for a response. Compression is left to the proxy (no new dependency). Proxy configs (Caddy, nginx) are examples, not validated with the real binaries here.
- **AR-G-8 (AUD-019):** migrations run through our own small runner (`src/common/tenancy/migrator.js`) instead of drizzle's `migrate()`, writing drizzle's own history table: needed to hold an advisory lock and `SET LOCAL lock_timeout/statement_timeout` inside the migration transaction (works through a transaction pooler) and to fail on out-of-order files. A fleet run stops at the first failing school by default (`--continue-on-error` to carry on). Edited-after-apply migrations are a warning, not a failure (the owner's databases may hold such history). Each school's schema version is its own `drizzle.__drizzle_migrations` (no copy in the registry), exposed by `db:migrate -- --status` and the `school_tenant_schemas_behind` gauge; the API refuses (503) a school behind the code (`TENANT_SCHEMA_CHECK`). Migrations now connect with `POSTGRES_ADMIN_URL` (one line in `provisionTenant`, WP-A1's function). The linter's baseline holds the 56 + 2 existing migrations by checksum; migrations added by other remediation WPs are not in it and must pass the linter or carry an `allow` comment (or the lead regenerates the baseline at merge with `--write-baseline`).
- **AR-G-9 (AUD-041):** two PostgreSQL roles: the owner (`POSTGRES_ADMIN_URL`: databases, DDL, migrations, backups) and a runtime role (`DATABASE_APP_ROLE`, default `school_app`) with row rights only. Grants are re-applied by every migration run and every restore (no separate step to forget after adding a school); `scripts/db-roles.js --create/--grant/--check`. A separate migrator role was not added: the owner already plays it, and a third role would only matter with separate people running migrations and provisioning. The ledger guards need no change: the runtime role owns no table, so it cannot disable triggers, and has no TRUNCATE. Verified: the full suite passes with the API as such a role (`TEST_DB_ROLE=app`), and a rehearsal on PostgreSQL 16 ran create → migrate → provision two schools → `--check`.
- **AR-G-10 (AUD-003):** CI gains a migration linter, a least-privilege test leg, the backup drill, image builds with content checks and a compose parse; actions are pinned by SHA with Dependabot. `npm audit --omit=dev --audit-level=high` is **non-blocking** for now: production dependencies carry 3 high advisories that no work package owns (needs `npm update`, not allowed in the fix worktrees); make it blocking once they are fixed. Releases use calendar versions `vYYYY.MM.N`, changelog in the GitHub release notes, one image digest from staging to production, rollback = previous digest (schema stays, expand/contract). Branch protection is documented for the owner to enable; nothing was pushed or changed on GitHub.
- **AR-G-11 (AUD-076):** the web app ships as its own image (School-Frontend `Dockerfile`: Vite build + `nginxinc/nginx-unprivileged` 1.30 stable, pinned by digest) rather than being served by the API. CSP allows `'unsafe-inline'` for styles only (React style attributes); Razorpay origins for script, frames and connections; extra origins (S3 bucket) come from the container's environment. `Referrer-Policy: strict-origin-when-cross-origin` instead of `no-referrer`, so Razorpay still sees the merchant origin while paths and tokens never leave the site. The image's own `/api` proxy is optional (`API_UPSTREAM`); the production compose routes `/api` at Caddy instead. Not built locally (no Docker); the header set was checked in a headless browser against a static server using the same template (no violations on admin and parent pages; Razorpay checkout not exercised).
- **AR-G-12 (AUD-023):** access-log files are kept 180 days by default (CERT-In); production refuses `ACCESS_LOG=file` with less (0 still keeps everything). 365 days is recommended in the docs (DPDP Rules, about May 2027) but not the default, because longer retention also keeps personal identifiers longer. Stdout logs get their retention from the log platform, which must be in India (options listed in OPERATIONS.md). `docs/INCIDENT_RESPONSE.md` covers severities, on-call, detection, containment for this architecture, evidence, the CERT-In 6-hour report and the DPDP notification chain (school = data fiduciary; operator notifies the school within 24 hours by contract); every legal period is marked "confirm with counsel".

### AR-A1-1: A transaction lends its handle to everything it awaits (AUD-001)
- `transaction(fn)` stores its handle in the school's AsyncLocalStorage context; the `db` proxy (and so every repository called without `{ dbc }`) resolves to it while `fn` runs. A `transaction()` inside one is a savepoint of it; savepoints started side by side take turns on the one connection.
- Changed behaviour: a nested `transaction()` used to be an independent transaction on a second connection. It now commits or rolls back with the outer one (the scheduling "apply" path relied on the old shape only to keep the run's row locked, which still holds).
- Work started inside `fn` and not awaited (timers, unawaited promises) uses the pool once the transaction has ended, never the released connection. In-process jobs start detached from the caller's context, as in the BullMQ worker.
- The known call sites also pass the handle explicitly (receipt numbers, refresh rotation, password links).

### AR-A1-2: Database time limits and how they are set (AUD-001)
- Defaults: connection 5 s, statement 30 s, lock 10 s, idle in transaction 30 s (`PG_*` variables, `0` = off). Lock 10 s rather than 5 s because bulk operations (invoice generation) hold sequence rows for several seconds.
- No free connection, a statement timeout or a lost connection answer `503` with `Retry-After`; a lock timeout or deadlock answers `409`. They are logged as warnings with the cause, not reported as 500s.
- The server limits are startup parameters on a direct connection and `SET LOCAL` per transaction behind a transaction-mode pooler (`PG_TIMEOUTS_VIA=auto` detects Neon's `-pooler` host), since PgBouncer refuses those startup parameters and session-level `SET` leaks between clients. Behind a pooler a single statement outside a transaction has no statement limit of ours.
- Follow-up for AUD-009: the gateway refund call runs inside a transaction; with a 30 s idle-in-transaction limit a gateway call slower than that now fails the request (the gateway may still have refunded). The fetch timeout planned there must stay below `PG_IDLE_IN_TRANSACTION_TIMEOUT_MS`, or the call must move out of the transaction.

### AR-A1-3: A lost connection is not fatal; a stalled school does not make the instance unready (AUD-004)
- Every pooled client gets an `error` listener when it connects, so a connection closed under a checked-out client fails only its request (503) and is discarded on release.
- The process guard still exits on uncaught exceptions, except a lost database connection (SQLSTATE 08xxx, 57P01-57P03, 25P03, or "Connection terminated"), which is logged and reported instead.
- `GET /ready` stays `200` when a school's pool is saturated and lists it under `data.schools.saturated` (tenant ids only, no names). A single school's stall exists on every instance, so failing readiness would remove healthy capacity for every other school. Alerting is on `school_pg_pools_saturated` and the warning log line instead.

### AR-A1-4: Over TENANT_MAX_OPEN, only idle schools' pools close; the cap is soft (AUD-088)
- A school is in use while a request (until its response closes) or a job runs inside it, or its pool has a checked-out connection or a waiter. Only schools not in use are closed, least recently used first (`lastUsed` is updated when work ends), in the background.
- When every school over the cap is busy, the process stays over the cap: refusing or failing requests would be worse than a few extra connections. The connection budget (AR-A1-7) is computed from the cap, so a sustained overshoot shows as `school_tenant_databases_open` above `TENANT_MAX_OPEN`.
- Suspension (`forgetTenantRecord`) still closes a school's connections at once, running requests included.

### AR-A1-5: A new school's MongoDB indexes are built when it is created (AUD-048)
- `provisionTenant` builds every registered model's indexes on the school's MongoDB database (`createIndexes`, safe to repeat). Scripts that create schools load every model first.
- `claimOnce` builds its unique index itself, once per school connection and process, so the once-only guard also holds for schools created before this change.
- `mongo:sync-indexes` reports a school that fails and carries on with the others (exit code 1), instead of stopping at the first.

### AR-A1-6: Provisioning checks first, never adopts silently, and can be finished (AUD-047)
- Before anything is created: bring-your-own strings must name a database; no other registered school and not the platform registry may resolve to the same PostgreSQL or MongoDB database (server and database compared, credentials and options ignored, Neon's `-pooler` host equal to its direct host).
- An existing PostgreSQL database is used only when empty, or when it is this code's own database from an earlier attempt that stopped before registering (schema and profile, no accounts). Data of any other kind needs `adopt` (`--adopt`); a database whose profile is another school's is always refused. A non-empty MongoDB database needs `adopt` too.
- Chosen over rollback: dropping a database on failure could destroy one that was adopted or reached by mistake. A run that stops after registering is finished with `resume` (`--resume`), which re-runs the idempotent steps and creates the admin or a new invitation (earlier links are spent; nothing is sent once the admin has a password). The school's name must match, so a mistyped code is not "resumed" into another school.
- A URL template without `{database}` (or a `DATABASE_URL` / `MONGO_URI` from which none can be derived) stops start-up. Multi-host MongoDB strings, which the URL parser refuses, now get the placeholder too.

### AR-A1-7: The connection budget is logged, not enforced (AUD-079)
- Start-up logs `TENANT_MAX_OPEN x TENANT_POOL_MAX + PG_POOL_MAX` and warns above `PG_CONNECTION_CEILING` (default 100, a default server's whole `max_connections`; the defaults, 260, therefore warn). Nothing refuses to start: the right ceiling depends on the server, the pooler and the number of processes, which the process cannot see.
- Sizing rule and options (smaller pools, a transaction-mode pooler, routing schools to process groups, several database servers) are in OPERATIONS.md. Default sizes are unchanged; lowering `TENANT_POOL_MAX` to 2-3 is recommended once the AUD-001 change has been in production for a while.

### AR-C2A-1 (AUD-017): Need-to-know for students' and parents' records
- **Field groups:** directory (name, codes, admission number and date) for every employee (`users.students.read`, unchanged); the student's email and phone with `users.students.readContact` (office, management, accountant, teachers for their own sections, transport, hostel); category, religion, blood group, PEN, APAAR, mother tongue and notes with `users.students.readSensitive` (ADMIN, PRINCIPAL, STAFF). Parents: the directory (`users.parents.read`) narrowed to ADMIN, PRINCIPAL, STAFF, ACCOUNTANT; occupation, income and notes with `users.parents.readSensitive` (ADMIN, PRINCIPAL, STAFF). A student's guardians (`users.students.readParents`) for the same roles as contact; never with occupation. Attendance reads narrowed to ADMIN, PRINCIPAL, STAFF, TEACHER (own sections). Matrix and reasons: `docs/ROLE_PERMISSIONS.md`.
- **Lists never carry sensitive fields**, whoever asks: they come one record at a time, and that read is audited (AR-C2A-5). Fields a caller may not read are absent from the JSON. Searching by email or phone only for contact readers.
- **Teachers** get directory + contact for their own sections, not the sensitive group (a school can add it in its role policy, AR-C2A-4). The student directory stays open to every employee because every module names students; a separate "picker" endpoint was not added.
- **Official documents** (certificates, the Holistic Progress Card) still print the fields their format needs for the roles that hold those modules' permissions. The UDISE+/APAAR files additionally need `readSensitive`; the student register export drops gender/DOB, contact and parent columns the caller may not read.
- Replaces the "every staff role reads" half of D-33 for people data.

### AR-C2A-2 (AUD-017): Who reads which documents; shorter download links
- `files.documents.read` (every staff role) now reaches the endpoints and **general** documents only; student documents and photos need `files.documents.readStudent` (ADMIN, PRINCIPAL, STAFF), staff documents `files.documents.readStaff` (ADMIN, HR_MANAGER). Unreadable kinds are invisible (404 / empty lists). Teachers still have no file store access.
- Upload stays with the office (ADMIN, STAFF) for any kind (filing a paper is not reading one); delete needs the right to read that kind, so the office can no longer delete staff documents. HR does not upload through the web app yet (it cannot list staff to pick an owner): follow-up.
- File rows carry `ownerName` (the student's name and admission number, or the staff member's name), so HR's list is readable without the staff directory.
- Signed links live **5 minutes** (was 15) for every module's attachments; each `/files` link handed out is audited with the file, owner type and owner id (never the link). The web app no longer refreshes a photo's link on a timer.

### AR-C2A-3 (AUD-015): Role changes, deactivated accounts and restore
- **Role change** `PUT /users/:userId/role` (`users.accounts.changeRole`, ADMIN): among staff roles (ADMIN, PRINCIPAL, ACCOUNTANT, STAFF, module managers) only the role changes. TEACHER → staff role only once the teacher has no class-teacher, deputy or subject duties in a year that is not archived (422 says how many); the teacher profile is **kept** (marks, homework and timetables point at it) and a staff profile is created from its employment details. Staff role → TEACHER creates a teacher profile (or reuses an earlier one); the staff profile stays (documents, HR). Never to or from STUDENT/PARENT, never one's own role (so an ADMIN always remains). Staff and teacher lists (and the "active teachers" helpers used by scheduling, substitutions and notices) follow the account's current role.
- The account's live tokens end at once (revocation marker, as for deactivation); the next sign-in carries the new role. The audit entry's summary names both roles. Operator or owner assignments are left as they are (inert for ADMIN; an ADMIN revokes them if the new role should not keep them).
- **Deactivated accounts:** `GET /users?status=INACTIVE` lists them (newest change first), `GET /users/:id` reads one (`isActive: false`), `POST /users/:userId/restore` (`users.accounts.restore`, ADMIN) makes it active again with its old password, profile and history and lists it in the login directory again. Editing a deactivated account still needs a restore first.
- **Email of a deactivated account:** creating an account (or changing an email) to it answers **409** with `details[0] = { field: "email", reason: "DEACTIVATED_ACCOUNT", userId, role }`; the web app offers Restore. A person returning in another kind of role (a former parent hired as staff) still needs another email.
- **Not done:** suspending without deactivating (`BLOCKED`) has no endpoint yet.

### AR-C2A-6 (AUD-070): Marks follow the report-card rule
- A teacher's `GET /academics/marks` lists only papers they may see: every paper of a section they are **class teacher** of; elsewhere (subject teacher or deputy) the papers of the subjects they teach there. `?examPaperId=` of another subject is 403 ("You can only do this for subjects you teach in this section"); `?sectionId=` / `?studentId=` list the visible papers' marks only.
- Deputies are treated as subject teachers here, as for report cards (D-11).

### AR-C2A-4 (AUD-069): Per-school role policies for the built-in employee roles
- **Stored** per school in `role_policies` (one row per role: `removed[]`, `added[]`; no row = defaults; migration `0060_role_policies`). Edited by ADMIN only (`administration.access.readPolicies` / `managePolicies`); every PUT is audited with the keys.
- **Applied** in `hasPermission()` (so `authorize()` and every service check): a role-held key is dropped when the policy removes it; an added key is held. Grants (operator roles, ownership) still give a removed key to the person they were given to. Cached 5 minutes under the access version that every access change bumps, so a change applies on the next request. The access view (`me/access`, `users/:id/access`) shows the result (source `POLICY`).
- **Rules** (re-checked whenever a policy is read): roles = employees except ADMIN. Removable: anything held by default except self-service, everyone's basics and the owner role's own add-on module. Addable: core-module keys some non-admin role holds by default, not owner-only/admin-only/self-service, and not under `auth.`, `platform.`, `administration.access.`, `administration.settings.`, `users.accounts.`, `users.staff.create/update`. Add-on modules keep their operator roles (no role-wide grants that bypass the module owner).
- **Chosen over custom roles for every module** (the audit's alternative): smaller, keeps the 13 roles that every scope rule is written for, and covers both "our accountant must not see X" and "our coordinators need Y". Custom roles for core modules remain a roadmap item.

### AR-C2A-5 (AUD-068): Reads in the audit trail
- The audit middleware records, besides every write, the reads a handler marks (`res.locals.auditRead`): **EXPORT** (every generated download through `sendFile`/`sendTable`: CSV/Excel exports with their row count, UDISE+/APAAR files, report-card, payslip, receipt, certificate and admit-card PDFs, the family portal's included), **DOWNLOAD_LINK** (each `/files` signed link: file, owner type and id, expiry) and **SENSITIVE_READ** (a student's or parent's record read with its sensitive fields: whose, by whom). Entries carry the request's query (filters) and counts, never names, values or links. They are `method: GET` with an `access` field; the audit log filters by `?access=EXPORT|DOWNLOAD_LINK|SENSITIVE_READ|ANY` (web app: "Kind" filter).
- **Not recorded:** list pages and pickers (directory data; the sensitive fields never appear in lists), on-screen JSON reads of marks, attendance or fees, the UDISE+/APAAR readiness summary, and the student import's job view (the uploader's own file; the template is blank). Retention of these entries follows the audit log's (WP-C2b's lifecycle work).
- `src/common/audit/audit.middleware.js` changed in the `finish` handler only (shared with WP-C2b's payload minimisation).

### AR-C2A-7 (AUD-045): Certificate and report card formats hold layout and text only
- **Allowlist** (`src/common/export/htmlSanitize.js`, no new dependency): text and table tags, `img` with a `data:image/...` source (or `{{school.logo}}` in the template), inline `<style>`; attributes `class`, `id`, `style`, `alt`, `title`, sizes, alignment, spans, colours. Removed: script and other raw-text elements, frames, objects, svg/math, media, forms, `a`, `link`, `meta` (a refresh broke the school's own PDF), `base`, every `on*` attribute and every URL attribute but an image's data URI. CSS: comments and escapes decoded (so `\75 rl(` cannot hide a `url(`), `@import`, non-data `url()`, `image-set()`/`image()`/`src()`, `expression()`, `behavior`, `-moz-binding`, `javascript:` and `</style` removed.
- **On save and preview** a format that holds any of these is refused (422) naming each construct, so it never silently changes. **On every render** (certificates, report cards, previews, PDFs) the filled document is cut down again: older stored versions and a placeholder value used as an image source load nothing.
- Every served document carries `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`, and the web app adds it to the preview frame too and keeps the frame without `allow-scripts`. `allow-same-origin` is kept so the frame's height can be measured for multi-page report cards; the CSP and the sanitiser are what stop remote loads, and a unit test pins the sandbox value.

### AR-C2B-1 (AUD-016c): The audit trail keeps field names, not personal values
- **What is kept:** actor, permission, record id, time, IP, and every field name of the body. A value is kept only when both its key and its shape say it is not personal: ids (`*Id`, `*Ids`), enum-like codes under keys such as `status`, `method`, `type`, `relation`, amounts and counts, dates of events (`*Date`, `*On`, `*At`), booleans and nulls. Everything else is `[redacted]`; secrets are still dropped. An allow-list, so a new field is redacted until someone decides otherwise.
- **Deliberately redacted although sometimes useful:** free-text reasons (void, backdate, leave), remarks, names of things (a fee head's name), marks, salaries. The response `summary` (written for people, may contain a name) is unchanged; erasure redacts the summaries of entries about the erased person (AR-C2B-3).
- **Retention:** `retainUntil` on every entry (TTL index). Default 730 days (two years: above the one year the DPDP Rules expect of logs and CERT-In's 180 days; **confirm with counsel**); a school can change it within 365-3650 days in its privacy settings (AR-C2B-2), which also moves the date of existing entries.
- **Existing entries:** `scripts/redact-audit-payloads.js` rewrites them once (OPERATIONS.md). Two tests that read a free-text reason back from the trail now expect `[redacted]`.

### AR-C2B-2 (AUD-016b): Retention schedule and nightly purge
- **Defaults (product proposals, confirm with counsel; a school may change each within bounds):** signed-out/expired sessions 90 days (7-730); used/expired sign-in links 30 (1-365); read notifications 365 (30-1825; unread ones stay); closed or withdrawn helpdesk tickets 3 years from closing (90-3650; replies, timeline, attachments go with them); finished import records 30 days (1-365); audit entries 2 years (365-3650, AR-C2B-1); optional data of students who left 3 years after their last enrolment changed (30-5475). Repeat-protection keys keep their existing expiry job and are listed, not configurable.
- **Leavers' optional data** = blood group, mother tongue, profile notes, photographs, behaviour remarks/notes/follow-ups, student leave requests, diary signature notes. **Kept** (statutory or financial): the person's name and ids, enrolments, attendance, marks, report cards, certificates, fees and the ledger, and non-photograph documents (AUD-067 adds per-type retention). A leaver is a student with no ACTIVE enrolment; "left" is the last change of their enrolments (there is no leaving date column).
- **Where:** one nightly per-school job (`privacy.retentionPurge`, the existing `defineSchedule`) runs every class; a failing class is recorded and the others still run. Each class of each run is a `retention_purge_runs` row (counts only), a log line and a metric. All deletion SQL lives in `privacy/retention/repositories/purge.repository.js`, which reaches other modules' tables through their models, so the whole schedule can be reviewed in one file.
- **Archived years:** the purge and the erasure set `app.privacy_lifecycle` for their own transaction, which the archive guard now honours (migration). Nothing else sets it; archived years stay read-only for every other path.
- **Hard deletes:** purged rows and documents are deleted, not soft-deleted. Backups age them out within the backup retention.

### AR-C2B-3 (AUD-016a): Erasing a person, and what is kept
- **Separate actions:** disable sign-in (`DELETE /users/:userId`, unchanged), left the school (enrolment LEFT, unchanged), erase (`POST /privacy/erasures`, new, ADMIN only, `confirm: "ERASE"`). Erasure refuses a student still enrolled, with unpaid invoices or books on loan; an employee whose account can still sign in; a parent linked to a child who is not erased (`includeParents` erases a student's parents who have no other child at the school, in the same transaction). Refusal, not override: the office settles those first.
- **Erased:** name (the account becomes "Erased student STU26-1-000007"), email (`erased-<id>@erased.invalid`), phone, gender, DOB, address, password, sessions and sign-in links, login-directory entry; student profile fields (blood group, category, religion, PEN, APAAR, mother tongue, notes), behaviour records, leave requests, holistic progress cards, admit cards, remarks on attendance/marks/homework, exemption reasons, diary notes, parent links; parent occupation/income/notes; employee qualification, blood group, notes, bank account/PAN/IFSC, leave reasons, attendance remarks; uploaded documents and photographs, homework submission files; helpdesk tickets they raised or (a student) that were about them: text overwritten, attachments deleted; their notifications and any notification naming them or their tickets; audit entries about them or naming them lose summary and payload, and entries they made show the placeholder as actor.
- **Kept (statutory or financial; confirm the list and periods with counsel):** an **admission register entry** (name, DOB, gender, parents' names, admission number and date, every enrolment with class, section, roll and status, certificates issued) or a **service record** (name, code, role, designation, joining, payslip numbers), as one encrypted JSON value in `statutory_records`, ADMIN only, kept 100 years (students: many State rules keep the register permanently) or 8 years (employees) by default, configurable, purged by the retention job at `retain_until`. Enrolments, attendance marks, marks, invoices, payments, refunds, credits, library and transport history stay as rows under the placeholder name.
- **Ledger:** untouched. Journal entries carry ids, numbers and amounts; narrations name receipts and invoices, not people. Free-text reasons staff typed into void/refund/reversal narrations (rare) stay: the append-only guard is not relaxed for erasure.
- **Issued certificates and published report cards:** kept **as issued**, unchanged. A TC counterfoil is a statutory record, and report snapshots are write-once by design (D-10: the MongoDB app role cannot update them and the seals detect any change). They still hold the student's name as printed. Making them erasable would mean a privileged operator path that re-seals; not built (follow-up if counsel says the name must go before the register's retention ends).
- **Backups:** not rewritten; the person disappears from them as they age out.
- **Order and failure:** PostgreSQL in one transaction (statutory record, every row, the erasure record), then files, notifications, audit entries and sign-in. A failing later step leaves the erasure PARTIAL with the step names; the same request finishes it. Archived years are changed through `app.privacy_lifecycle` (AR-C2B-2).
- **Not built here:** school offboarding (tenant lifecycle package); erasure of a person's data in report snapshots and certificates (above); a separate approval step (a second administrator) before an erasure runs.

### AR-C2B-4 (AUD-034): Privacy notice and consent records
- **Notice:** one per school, versioned. The product ships a **template** marked "to be reviewed by the school" (it describes what the software does, not the school's practices; not legal advice). Until the school publishes its own, families see the template marked as unpublished and nobody is asked to acknowledge anything. An unchanged template cannot be published. A published version is frozen; publishing a new one asks everyone (every role, staff included) to acknowledge it again at their next sign-in. One language only for now (follow-up: a local-language version per notice).
- **Consent purposes:** core processing at admission, photographs (school records; publicity), messages by SMS / WhatsApp / email, UDISE+, APAAR. Records are append-only (status GIVEN / REFUSED / WITHDRAWN, which parent, notice version, channel, optional scanned form, who recorded it); the latest record of a purpose is its status, the earlier ones are the evidence. No record = NOT_RECORDED.
- **Admission:** the form takes the consents (by index into its parents) and records them in the admission's transaction. Not mandatory by default, because whether ordinary schooling rests on consent or on a legitimate use / legal duty is for counsel (**confirm with counsel**); a school turns on `requireAdmissionConsent` to refuse an admission without the core consent given. Bulk imports are never refused for it (record consents afterwards).
- **Parents** change every purpose except the core one in the portal (giving it again, or withdrawing: a purpose never given is recorded as REFUSED). The core consent goes through the school (withdrawing it is in effect an erasure request).
- **What withdrawal stops (rules):** a REFUSED or WITHDRAWN APAAR consent **always** keeps the student out of the APAAR files (the readiness view counts them; SC order on refusal, as reported). With `governmentExportRequiresConsent` (off by default: UDISE+ is a statutory return, confirm with counsel), only students whose consent is GIVEN go into each file. An SMS or email about a child whose parents refused or withdrew that channel is not sent (delivery SKIPPED); the in-app notice stays; no record = sent (operational messages). WhatsApp has no sender yet. Photograph consents are recorded only: the product publishes no photographs (follow-up when ID cards or galleries arrive).
- **APAAR date:** `apaar_consent_on` is kept and follows the GOV_APAAR record (set on GIVEN, cleared on refusal/withdrawal); a student with the old date and no record counts as GIVEN (channel LEGACY_DATE). Editing the date on the profile still works and is not itself a consent record (follow-up: replace the field in the profile form with the consent control).

### AR-C2B-5 (AUD-065): Which fields are encrypted, and what is not
- **Encrypted now** (existing helper `encryptField`, AES-256-GCM, one master key as before; key ids and rotation are a later package): students' **PEN, APAAR id** (government identifiers), **social category and religion** (category data used for UDISE+), parents' **annual income**, transport drivers' **licence numbers** (an identity document of a third party), plus the existing bank account and PAN.
- **Uniqueness:** PEN and APAAR id get a keyed HMAC digest (`pen_digest`, `apaar_id_digest`) with the unique index; the service checks first and names the id in its 409, the index covers races.
- **Income:** a new `annual_income_encrypted` text column (expand); the numeric column is no longer written and is emptied by the backfill; dropping it is a later contract step.
- **Decrypt on output:** the repositories decrypt for every caller; the UDISE+/APAAR files and the holistic progress card (raw SQL) decrypt explicitly, so exports carry plain values as before.
- **Not encrypted (reasons):** names, contact details, DOB, address (searched and shown everywhere; encryption would break search and sorting; protected by access control and disk encryption); blood group (shown to staff for emergencies); free text (remarks, reasons) and the copies inside issued certificates (`certificates.details`) and report snapshots (write-once): follow-up if counsel wants those encrypted too. Backups: not changed here (WP-G/DevOps).
- **Files:** S3 uploads carry `ServerSideEncryption` (AES256 default on AWS, KMS optional, off for S3-compatible endpoints). Local-disk storage is unchanged (production uses S3). `S3_SSE` and `S3_SSE_KMS_KEY_ID` were added to `env.config.js` (WP-A2's file, two lines).

### AR-C2B-6 (AUD-067): Typed documents, who sees them, how long they stay
- **Types** (student and staff files under `/files`): birth certificate, transfer certificate, address proof, identity document, photograph, medical record, qualification certificate, other. A photo is always PHOTOGRAPH; a document must say its type (422 otherwise). The list is a product proposal; say if schools need more.
- **Access:** identity documents, address proofs, birth certificates and medical records need `files.documents.readRestricted` (ADMIN, PRINCIPAL, STAFF; grantable to an operator but never a module manager's by role). Others don't see them in lists and get 404 by id or download link. Documents uploaded before types existed count as restricted until the office sets their type (`PATCH /files/:fileId`). WP-C2a is narrowing `files.documents.read` by role in parallel; this adds one permission to `file.permissions.js` and checks it in the controller.
- **Aadhaar:** uploading an identity document or address proof (or setting that type) needs `aadhaarMasked: true`, the uploader's statement that any Aadhaar in it is masked (only the last 4 digits visible); the refusal message carries the guidance. Nothing inspects the file's content: it is a declaration, not a check. D-82 stands: the app stores no Aadhaar number.
- **Retention per type** (for students who left): identity documents and address proofs after 1 year (`leaverIdentityDocuments`, 30 days to 15 years); photographs, medical and other papers with the leaver's optional data (3 years); birth and transfer certificates and qualifications stay until the person is erased (statutory). Staff files are not purged by time (only by erasure).
- **Merged with AR-C2A-2:** the restricted check applies on top of the owner type's read permission (`readStudent` / `readStaff`). So HR (`readStaff`) sees staff documents except identity, address, birth and medical papers unless a role policy or grant adds `readRestricted`, and the office (`readRestricted`, no `readStaff`) still sees no staff documents. Chosen as the stricter combination when the two were merged; revisit if HR needs staff identity papers.
- **Storage keys** no longer contain the original file name (it can name the child or the paper); the name stays in the metadata for downloads. Existing keys are not renamed.

### AR-C2B-7 (AUD-066): Bulk-import files and rows
- The uploaded CSV and the 20 preview rows exist only while the import is being mapped: the preview rows go when it starts, the file when it completes, fails or is cancelled. What stays: counts, the mapping, and row errors by row number with values replaced (`[email]`, `[number]`, `[value]`), so the record holds no one's data.
- `DELETE /administration/imports/:id` cancels an import being mapped (as before) and **deletes a finished one** (completed, failed, cancelled); a queued or running import is refused (409).
- Finished import records are purged 30 days after finishing (retention class `imports`, AR-C2B-2); the same nightly run removes files and preview rows left by imports that finished before this change, whatever their age.
- A failed run cannot be re-read from the stored file any more: upload the file again (as before for re-runs).

### AR-C2B-8 (AUD-122): Data-principal tools
- **What a parent (or a student) sees:** `GET /me/students/:id/data` returns what the school's app holds about the child: account and profile (PEN, APAAR, category, religion decrypted), parents, enrolments, attendance per year, marks, behaviour remarks **shared with the family** (staff-only remarks and private notes are left out: they are staff working notes; confirm with counsel whether they must be disclosed on request), leave requests, invoices and payments, library, transport, hostel, the list of documents (not their content), consents, helpdesk tickets, and who the data is shared with. `?format=json` or `html` downloads it (a readable page instead of a PDF: no new dependency, prints to PDF from the browser). Everyone gets the same for themselves at `GET /me/privacy/data` (employees: employment, leave, attendance, payslips with masked bank/PAN).
- **Requests:** `POST /me/privacy/requests` (correction, access, erasure, complaint) opens a helpdesk ticket in **"Privacy and data"**, created on first use (not added to the default categories, so existing schools get it without a data migration and its position, handlers and name stay the school's), with the date the school answers by in the ticket. The answer date is not enforced or escalated (the helpdesk SLA is off, D-89); the office acts on a correction or erasure through the normal screens.
- **Grievance officer:** name, designation, email, phone and response days (1-90, default 30) in the privacy settings, shown on everyone's My privacy page and returned by `GET /me/privacy`. The notice template points there.
- **Not built:** nomination (DPDP s. 14), an admin "export this person" button (the office can use the same view through the person's portal account), tracking of fulfilled requests beyond the ticket.


### AR-E1-1: Optimistic concurrency uses `updatedAt` as the version, optional for now (AUD-054)
- A record's version is its `updated_at` (already returned as `updatedAt`); no new column. Single-record edits send it as `If-Match: "<updatedAt>"`; bulk saves send `version` per entry (marks: the entry's `updatedAt`, `null` when the client saw no marks) or per register (attendance: `version` from `GET /attendance/register`, `null` when not taken). A stale version answers `409 VERSION_CONFLICT`, nothing is written, and `error.details[].current` carries the record as it is now.
- Generic in the repository: `update(..., { expectedVersion })` is one `UPDATE ... WHERE updated_at = version` (matched to the millisecond, since JSON carries milliseconds and PostgreSQL microseconds), so two writers of one version cannot both win. `touch` gives a record a new version when only its children change (fee structure items and plans, concession fee heads, an attendance mark removed).
- Wired through every `createCrudController` PATCH (classes, sections, academic years, accounts, student/parent/teacher/staff profiles, exams, timetable slots and periods, fee structures, concessions, and the other CRUD modules), plus exam papers, assessments, homework, marks (`POST /marks`, `/marks/bulk`), class-test marks (`POST /assessments/:id/marks`, each entry's `version` from `GET …/marks`) and attendance (`POST /attendance`). Marks, class-test marks and register saves take a transaction advisory lock per paper / item / register, so concurrent first entries (version `null`) are serialised too.
- Optional with a warning period: a write without a version is not checked (last write wins, as before), so API clients, imports, agent tools and older app versions keep working. The web app sends versions from its edit forms, the marks grid and the attendance register. Making it required for the web app's endpoints is a follow-up once no old clients remain.
- HTTP purists would answer `412 Precondition Failed` to a failed `If-Match`; `409` was chosen so every client handles one status for "changed under you" (bulk body versions included).

### AR-E1-2: What archiving freezes beyond academic records (AUD-055)
- Database guards (`*_archive_guard`, migration `archived_year_guards`) now also cover `fee_structures` (and their items and offered plans), `installment_plans` (and their installments), `student_installment_plans`, `student_concessions`, `assessments` (and `assessment_marks`) and `transport_assignments`. Services refuse first with a message that says what is read-only and how to proceed ("Academic year 2025-26 is archived, so its fee structures are read-only. Restore the year to change them.").
- Collecting money is not frozen: `invoices`, `invoice_lines`, payments and refunds of an archived year stay writable, so arrears are paid, refunded, cancelled and charged late fees as before. No new invoices are issued for an archived year (service check), because its fee set-up is closed; restore the year to bill it.
- Certificates are not year-guarded: a certificate is issued today about a year, and refusing it for an archived year would make an alumnus' TC or character certificate impossible once the year is closed. Instead, an issued certificate (any year) can only be cancelled: a trigger refuses any other change and any delete, which is stronger than the archive guard for what matters (a reprint matches the original).
- A student who leaves no longer ends a transport assignment in an archived year (the seat-release job skips archived years; that assignment is history).

### AR-E1-3: Section capacity is enforced on every way into a section (AUD-053)
- Admission, `POST /enrollments`, a move to another section, a return to `ACTIVE` and both promotions count the section's `ACTIVE` enrollments under the section's row lock (`SELECT … FOR UPDATE`), so concurrent admissions cannot both take the last seat. A section without `capacity` is unlimited, as before.
- A full section answers `409` with `error.details[0] = { field: "capacityOverrideReason", section: { id, name, capacity, enrolled } }`. Sending `capacityOverrideReason` places the student anyway, only with the new permission `academics.enrollments.overrideCapacity` (ADMIN by default, grantable through an operator role; others get `403`). The reason, who and when are stored on the enrollment (`capacity_override_*` columns).
- A bulk promotion is still all-or-nothing: one full target section refuses the whole run, and one reason covers every student placed over capacity in it. Lowering a section's capacity below its current students is allowed (nobody is removed); new placements are then refused until it has room.

### AR-E1-4: Date checks on people, exams and homework (AUD-059)
- A date of birth (every person, the student import too) is 1900-01-01 or later and not in the future; "today" is taken as the latest date anywhere (UTC+14), because a validator does not know the school's time zone.
- Admission checks the student's age on the first day of the academic year against the class: Nursery 3, LKG 4, UKG 5, Class n `n + 5`, give or take the school's `ageToleranceYears` (default 2, 0-10, `PATCH /academics/enrollments/policy`; `null` turns the class check off). Every student is at least 2. Classes without a level (from before levels) only get the minimum. The rule applies to admissions; a later correction of the date of birth on the account is only range-checked. Existing schools get the default of 2 with the migration.
- An exam's dates lie in its academic year (create, bulk create, update); changing an exam's dates may not leave a scheduled paper outside them. A paper is sat within its exam's dates when the exam has them (create, update); the calendar's exam timetable still moves the exam's dates along with its papers. Homework is due on or before the year's last day.
- These refusals are `422` with code `VALIDATION_ERROR` and the field in `details`, so forms show them on the date field (`invalidField`).

### AR-E1-5: An exam room holds one sitting at a time (AUD-060)
- Creating or changing a paper, and the calendar's exam timetable, refuse a room (compared ignoring case and spacing) that another paper of the academic year, any exam and any section, uses on that day at an overlapping time: `409` naming the time and the class, section and paper there. Back-to-back sittings are fine.
- Sections of the same class sitting the same subject may share a room (a combined hall), at any times.
- The check runs under a transaction advisory lock on (year, date, room), so two papers cannot take a room at once. Invigilators are not modelled, so there is no invigilator clash check.

### AR-E1-6: Early promotion keeps the class until the new year is current, and can be undone (AUD-061)
- A promotion (single or bulk) before the source year's end date needs `confirmEarly: true`; without it the API answers `422` stating the effect. Confirmed, it enrols the students in the target year and keeps their source enrollments `ACTIVE` (registers, marks, fees, diary, leave all still work), leavers included, until the target year becomes the current year: the year switch closes them in its own transaction (`onBecameCurrent` hook; leavers are announced to transport and hostel after commit). If the target year is already current, or the source year has ended (the year-end flow), the source enrollments close at once, as before.
- Each promotion is kept as a promotion batch (`promotion_batches`, items as JSON). `GET /academics/enrollments/promotions` lists those out of the header's year; `DELETE /academics/enrollments/promotions/:promotionId` (permission `academics.enrollments.promote`) undoes one: its new enrollments are deleted (hard delete: the one-enrollment-per-year index covers removed rows) and source enrollments it closed are reopened. Refused while either year is archived or once the students have attendance, marks or invoices in the new year (409 says which). Undo does not give back a leaver's transport seat or hostel bed that ended when they left.
- A second bulk run skips students an earlier, still-open promotion marks as leaving; promoted ones are skipped as already enrolled in the target year.

### AR-E1-7: The student import template is generated from its column list (AUD-116)
- Each template column is declared once with its example value (`TEMPLATE` in `importRow.validator.js`); the header and the example row are both built from it, so a new column cannot leave the example out of line. PEN and APAAR id are left empty (optional), and cells holding a comma or quote are quoted.
- The example is a Class 1 child of the year that starts in the current calendar year (date of birth six years back, admitted today), so it also passes the admission age rule (AR-E1-4) on commit.

### AR-E1-8: Records created by mistake are deleted for good, only when nothing uses them (AUD-052)
- New `DELETE` endpoints: `/academics/academic-years/:id` (ADMIN; never the current or an archived year), `/academics/classes/:id`, `/academics/sections/:id`, `/academics/subjects/:id` (management roles, new `…remove` permissions), and `/hr/payroll-runs/:runId` (a DRAFT run and its draft payslips, with `hr.payrollRuns.run`; a finalized run is refused). Payments already have void.
- "Nothing uses it" is read from the database's foreign keys (`common/database/references.js`), so every module's tables count, new ones included, and removed (soft-deleted) rows count too. A refusal is `409` naming them ("Section Class 6-B cannot be deleted: it is used by 12 student enrollments, 3 exam papers. Remove those first, or keep it."). Rows created together with the record go with it: a section's subjects, a class's subject-code slot, a draft run's payslips.
- The delete is a real `DELETE` (not `is_active = false`), under the record's row lock: the names are unique per school without regard to removed rows, so a soft delete would keep the mistake's name taken. A row referencing it added meanwhile makes the foreign key refuse, which is reported as the same 409.

### AR-E1-9: Publishing an announcement is idempotent and its fan-out runs once (AUD-056)
- Publishing moves the announcement from the state it was read in with one conditional update; of two requests at once, only one schedules it, and the other (or a later click) answers `200` with the announcement as it is ("Announcement is being sent" / "Announcement already sent") without queuing anything. Scheduling an announcement that is being sent or sent is `409`; editing or deleting it while it is being sent is refused too.
- The fan-out job claims the publication first (`fanOutOf` = its `publishAt`, a conditional update): a job for an older schedule, or for an announcement already sent, does nothing. A retry of the same job may continue after a failure.
- Each announcement notice carries `onceKey` ("ANNOUNCEMENT:<id>:<userId>"), unique per school in MongoDB (partial index, so existing notices are untouched): even two runs of one job at once, or a retry, give nobody a second notice; duplicates are skipped, not failed. The new index is created by `mongo:sync-indexes`, which runs on every deploy (and with each new school).

### AR-A2-1: Redis is required in production, with no single-instance exception (AUD-011)
- `src/server.js` and `src/worker.js` refuse `NODE_ENV=production` without `REDIS_URL`. Every documented production topology (one-server compose, container platforms) already runs Redis, and the in-process driver cannot keep jobs across a restart even with the outbox, so an escape hatch would only bring back the silent loss. Scripts (migrations, backups, school creation) are not held to it.
- The in-process driver is for development and tests: its retries now wait the declared back-off (exponential, as BullMQ), capped at 50 ms only under `NODE_ENV=test`.

### AR-A2-2: A transactional outbox per school for jobs queued by requests (AUD-011)
- Scope: every `enqueue`/`publish` made inside a school's context outside a job handler (requests, scripts) goes through the school's `job_outbox` table; inside a transaction the row is part of it (and the job is handed over only after the commit, never for a rolled-back change or savepoint). Jobs queued by job handlers go straight to the queue: the handler fails and is retried if Redis refuses them, which BullMQ makes durable.
- Most `publish` calls still run just after their module's `transaction(...)` returns, not inside it: for those the outbox row is a separate local insert right after the commit, so Redis outages and slow enqueues no longer lose or hang anything, but a process killed in the microseconds between the two statements still can. Moving those calls inside the transactions is module work (follow-up, one line per call site).
- "Sent" means BullMQ accepted the job. The queue's job id is the caller's `jobId` or `outbox-<row id>`, so a row handed over twice is still one job while BullMQ keeps it (1,000 completed / 5,000 failed jobs). Handlers stay idempotent.
- Notification fan-out writes one outbox batch per notify call (`enqueueMany`), not one row-and-round-trip per delivery.
- Visible when stuck: metrics, `GET /ready` (backlog), a warning per sweep, and the table itself. No HTTP endpoint lists failed jobs: an operator console for jobs is a follow-up.


### AR-A2-3: Long job delays and early announcement jobs (AUD-010)
- The in-process driver never hands `setTimeout` more than 2^31-1 ms: a longer delay sleeps in steps until due. BullMQ keeps delays in Redis and was not affected.
- Defence in depth: the announcement fan-out publishes only when `publishAt` has arrived (5 s tolerance for clock differences); a job that runs earlier is queued again for the remaining time and logged. No upper bound was added to `publishAt` (validator unchanged).

### AR-A2-4: A Redis outage fails fast; the cache degrades except for revocation; readiness reports Redis without failing (AUD-071)
- Producer: BullMQ waits for a connection before sending anything, so `add` is raced against `JOBS_ENQUEUE_TIMEOUT_MS` (2 s); the producer connection retries a command once and times commands out. The worker's own connection keeps BullMQ's required settings. After a failed hand-over, new outbox rows skip the immediate hand-over for 5 s (the relay takes them) so a burst of requests does not each wait 2 s.
- Cache: commands time out after `REDIS_COMMAND_TIMEOUT_MS` (1 s). Reads miss and `wrap()` computes, writes are skipped, counters (sign-in throttles) fall back to per-process memory, each failure counted in `school_cache_errors_total` and logged at most every 30 s per operation.
- Revocation markers (sign-out, password reset, deactivation) never degrade: reading or writing them fails the request with `503` rather than accepting a revoked token or losing a sign-out. AR-A2-5 adds a database fallback for the read side.
- `GET /ready` reports `redis` and the outbox backlog but stays `200` when Redis is down: every instance shares Redis, so failing readiness everywhere would stop requests that still work. Alerting is on `school_redis_up` instead. (The audit's OPS-018 test expected `503`; this is deliberate.)

### AR-A2-5: Shared security state in Redis, and a live account check on every request (AUD-042)
- With Redis, revocation markers and sign-in throttles were already in the shared cache; every `express-rate-limit` limiter now uses `SharedRateLimitStore` (`src/common/http/rateLimitStore.js`, written against the cache's ioredis client, no new dependency): fixed windows (`INCR` + `PEXPIRE NX`), one prefix per limiter (limiters are created in the same order in every instance of a release; `strictRateLimit` accepts a `name`). While Redis fails, a limiter counts in process memory rather than refusing or allowing everything.
- Every authenticated request compares the token with the stored account (active, status `ACTIVE`, same role), cached per user for `ACCOUNT_STATE_TTL_SECONDS` (30 s; 0 = every request) and dropped when the API deactivates the account. A change made outside the API reaches live tokens within the TTL. Cost measured on the test API (1,000 requests): about the same as before with the cached state (one extra cache read), about +0.4 ms per request with `0` on a local database (one primary-key read; more on a remote database).
- When the shared cache cannot be read, the revocation check falls back to the session's own row (revoked, expired or missing: 401), so a Redis outage neither lets a signed-out token through nor fails every request. Password reset, e-mail change and sign-out all revoke the session rows, so the fallback covers them.
- Test change: the year-end suite deactivated `world.accountant`, whose tokens the API matrix (after it) still uses; it now deactivates a throwaway account (deactivated accounts' tokens are now refused, which is the point).
- No role-change endpoint exists (D-69); `forgetAccountState(tenantId, userId)` is the hook for one.

### AR-A2-6: General rate limits per person when signed in, per IP otherwise (AUD-008)
- A school office shares one public IP. The web app makes 6-12 calls per full load, 1-4 per view and 15-30 polls per open tab every 15 minutes (audit 18, 7.3); a busy office user (a view every 10 s, a few full loads, three tabs) makes about 600 calls in 15 minutes.
- Signed-in requests (a validly signed access token) are counted per school and user after authentication: `RATE_LIMIT_USER_MAX`, default 1,200 per `RATE_LIMIT_WINDOW_MS` (15 min), about twice that busy user. They are not counted per IP at all.
- Requests without a valid token (sign-in pages, refresh, signed file downloads, docs) are counted per IP: `RATE_LIMIT_MAX`, now 1,000 per window (was 300 for everything). It is a flood guard: sign-in and password reset keep their own, much stricter, per-IP+email limits. Signed gateway webhooks are not counted.
- `/health`, `/ready` and `/metrics` are mounted before every limiter. All counters are shared through Redis (AR-A2-5).
- Test change: the framework test expected rate-limit headers on `/health`; it now expects none there and checks them on an API route.

### AR-A2-7: Configuration validated at load, production requirements at API/worker start (AUD-006)
- When the configuration module loads (every process): numbers must be whole numbers (limits and sizes at least 1), choices must be known values (`NODE_ENV`, `STORAGE_DRIVER`, `EMAIL_DRIVER`, `SMS_DRIVER`, `PAYMENT_PROVIDER`, `ACCESS_LOG`, `LOG_LEVEL`, `TENANT_SCHEMA_CHECK`, the `ALLOW_*` flags), and every problem is reported in one error. The earlier load-time refusals (mock gateway, access-log retention, `{database}` templates) now report through the same list.
- `assertReadyToServe()` (src/server.js, src/worker.js, before connecting): the production requirements listed in OPERATIONS.md. Scripts are not held to them, because the migrate and backup containers share the API's environment but need neither SMTP nor S3.
- Exceptions are explicit and logged at every start: `ALLOW_LOCAL_STORAGE=true` (a single host; the production compose keeps a `files` volume for it) and `ALLOW_DEVELOPMENT_SETTINGS=true` (console/memory drivers, http/localhost URLs, no `ALLOWED_ORIGINS`), which the development compose file sets. Never relaxed: Redis, the JWT secret, the encryption key, number parsing, the mock gateway.
- `TRUST_PROXY_HOPS` must be stated in production (0 is accepted and still warns).
- `SMS_DRIVER=off` is new: for schools that do not use SMS; deliveries are recorded `SKIPPED` ("SMS is turned off") instead of pretending to send. The production default for `SMS_DRIVER` is now `http` (was `console`).
- `DATA_ENCRYPTION_KEY` is validated at start instead of at the first sign-in (previously `/ready` was green while every sign-in failed).

### AR-A2-8: Daily school jobs at each school's local time; stale BullMQ schedulers removed (AUD-089)
- `defineSchedule(id, { job, localTime: "HH:MM" })` replaces the UTC cron for the seven daily school schedules; the local times are the old UTC times converted to India time (06:00, 09:00, 09:30, 11:30, 19:30, 20:00), so Indian schools see no change. One framework tick every 15 minutes (so +5:30 and +5:45 zones are served) enqueues a school's job once its local time has passed, claimed per school and local date through `cache.increment` (Redis: once across workers; while Redis fails, per process). A missed tick is caught up the same local day; a day that passes with no worker at all is not replayed.
- The first tick after deploying this runs each schedule whose local time has already passed today, even if the old cron ran it earlier today: the handlers are idempotent per day (late fees recompute, reminders once per day).
- Platform housekeeping and sub-daily schedules (idempotency purge, payment reconciliation, helpdesk auto-close) keep UTC crons, now registered with `tz: "UTC"`.
- The worker removes BullMQ job schedulers that the code no longer defines when it starts (all schedules are code-defined; a renamed schedule no longer runs twice).

### AR-A2-9: Graceful shutdown with a draining state and one deadline (AUD-073)
- SIGTERM: readiness `503` (`data.draining`), `SHUTDOWN_READINESS_DELAY_MS` (5 s) for the balancer, `server.close()` (idle keep-alive sockets closed, responses in flight carry `Connection: close`), then in-process jobs and PDF renders until the deadline, then pools. One budget, `SHUTDOWN_TIMEOUT_MS` (25 s, below the compose files' 30 s grace period; the dev compose now sets it too); at the deadline the requests in flight are logged and the process exits 1.
- The in-process driver drops jobs that have not started at shutdown (it is not durable; production uses BullMQ) and logs how many. The BullMQ worker gets the same deadline, then closes forcibly so the job is retried elsewhere as stalled (handlers are idempotent).
- The BullMQ driver now also closes the worker's own Redis connection (fixed with AUD-011), which kept a stopping worker alive.

### AR-A2-10: Worker metrics on a separate port; series exist from start-up (AUD-074)
- The worker serves `/metrics`, `/health` and `/ready` on `WORKER_METRICS_PORT` (off by default, 9464 in the production compose, internal network only, same `METRICS_TOKEN`). A plain `node:http` listener, not Express: nothing else is served there. Its `/ready` fails when its Redis does not answer (a worker without Redis can do nothing), unlike the API's.
- Every defined job's `school_jobs_total{outcome}` series and `school_unexpected_errors_total{source}` are created at 0 when jobs start, and the outbox, cache and rate-limit counters at load. HTTP series are not pre-created per route (unbounded combinations); the 5xx rule is a ratio and `school_unexpected_errors_total{source="http"}` covers the first 500.
- `school_jobs_queue{state}` comes from BullMQ's counts (shared by all processes) every 15 s; `school_event_loop_delay_p99_seconds` now restarts at each scrape. Probes are labelled `/health`, `/ready`, `/metrics` instead of `unmatched`.
- New rules: `SchoolWorkerDown`, `SchoolJobQueueBacklog` (over 1,000 waiting for 15 min), `SchoolOutboxStuck`, `SchoolRedisDown`. A test fails when a rule names a metric the code does not export (the backup textfile metric is the one listed exception).


### AR-F2-1: List sorting is `?sort=field[:asc|desc]`, allowlisted per endpoint (AUD-108)
- `listQuery(filters, { sort: [fields] })` adds `sort`; an unknown field or a malformed value is a 400 naming the fields that work (a silently ignored sort was the API-013 complaint). The service maps each field to a column or SQL expression (`sortOrder(sort, SORTS)`, `common/database/sorting.js`), so no client text reaches SQL; text sorts are case-insensitive, empty values sort last both ways.
- `repository.list` now always ends its ORDER BY with the row id, so rows that tie (same admission date, same name) keep one order and pages never repeat or skip a row; the default orders are otherwise unchanged.
- Enabled on: students (name, admissionNumber, studentCode, admissionDate, createdAt), parents (name, parentCode, occupation, createdAt), staff (name, employeeCode, designation, department, joiningDate, createdAt), teachers (name, employeeCode, qualification, joiningDate, createdAt), accounts (name, email, role, status, createdAt), invoices (invoiceNumber, student, issueDate, dueDate, total, amountPaid, balance, status, createdAt), payments (paidAt, receiptNumber, student, amount, method, status, createdAt), library books (title, author = first author, category, publishedYear, createdAt), inventory items (name, sku, stockOnHand, reorderLevel, averageUnitCost, createdAt). "name" is first then last name, as the lists show it; "student" is the student's name.
- Name sorts are correlated subqueries with their own aliases: Drizzle's relational query rewrites every column object in an ORDER BY to the listed table. No new indexes: the sorted lists are one school's rows (thousands), filtered first.
- Free text is `search` everywhere it was touched: library books and inventory items now take `search`, with `q` kept as an alias (other `q` lists, e.g. helpdesk, inventory categories/vendors, are unchanged).

### AR-F2-2: Pickers search on the server; `search` on the people lists (AUD-022)
- `GET /users/parents`, `/users/staff`, `/users/teachers` and `/users` (accounts) accept `?search=`: part of the account's name (first, middle, last, or first and last), email or phone, or the profile's code (parent code, employee code); any case, `%` and `_` match literally. Students already searched name, admission number, code, email, phone and roll number; library borrowers already had `search`.
- The web app's pickers now ask for 20 matches as the person types (debounced) and fetch the chosen record by id, instead of downloading the directory 100 rows at a time with silent caps (students 2,000, parents 500).

### AR-F2-3: The library's school-wide report lists are paged (AUD-108)
- `current-loans`, `overdue`, `fines-outstanding` and `inactive-borrowers` take `?page=&limit=` (default 50, at most 100) and answer `meta` like other lists; the report's figures (count, overdue, total, fines accrued) still cover every row, and `?format=csv|xlsx` still downloads every row. The rows are computed whole and sliced (the reports join several sources), so this bounds the response, not the query.
- Paging was added only where a main page shows a list that grows with the school without a natural bound. The other collections the audit listed are bounded by a parent (one section's marks, one homework's submissions, one employee's leave balances, one day's staff register or substitutions, a family's children) or are downloads; they are left unpaged.

### AR-W2T-1: The onboarding branch is merged into main with a merge commit, then fixed on top (AUD-038)
- `feature/school-onboarding` (3 commits, merge base 56fa9ae, 109 commits behind main) is brought in with `git merge --no-ff`, not cherry-picks: conflicts are resolved once, and `git branch --contains` shows the branch as merged. The branch itself is unchanged.
- Conflict choices: main's provisioning (checked, resumable, adopt/resume) keeps its shape and gains the branch's `details` and `enabledModules`; `hasPermission` checks the module switch first, then main's role policy; CORS keeps main's `Idempotent-Replayed` header and adds the console's `credentials`; the web app keeps main's lazy routes and error boundaries and wraps the add-on modules in `RequireModule`.
- Platform migration `0002_school_onboarding` keeps its number (main had 0000-0001 only) and gains `SET LOCAL lock_timeout` for the migration linter; it was never applied anywhere (the branch was never deployed), and an edited applied migration is only a warning in the migrator.
- Platform tables now live in `*.registry.js` files (`src/modules/platform/*/models/`): the school config's glob `models/*.schema.js` had picked up `platform_admins` and would have created it in every school database.
- The module catalogue gains Helpdesk (switchable, with the portal's `portal.helpdesk.*`) and Privacy (core: notices, consent and erasure are statutory). A test fails when a module that declares permissions is missing from the catalogue, so a new module is never left on everywhere by omission.

### AR-W2T-2: System admins sign in with a password and an authenticator app (AUD-036)
- TOTP (RFC 6238: HMAC-SHA1, 30 s, 6 digits, ±1 step), implemented in `common/crypto/totp.js` (40 lines, checked against the RFC test vectors) rather than a new dependency. WebAuthn would be stronger but needs a browser flow per device and an origin-bound relying party; TOTP works with any authenticator app and the CLI.
- Two steps: `POST /auth/login` (password) answers a 5-minute signed challenge (typ `platform-challenge`, opens nothing), then `/auth/login/verify` (code or recovery code) or, for an admin without an app, `/auth/totp/enrolment` (the first code from the new app) sets the session cookie. The secret is shown only in the enrolment answer, stored encrypted (`encryptField`), and a pending secret is replaced at every sign-in until confirmed.
- Required for everyone: there is no session without the second factor, and the console's session check refuses an admin with no confirmed app, so sessions from before this change end at once. A lost app: `npm run platform:admin -- --email … --reset-2fa` (ends every session; a new app at the next sign-in).
- Each code is accepted once: the accepted 30-second step is stored and only later steps pass (an atomic update, so two requests with the same code cannot both win).
- Ten recovery codes of 50 bits each, shown once at enrolment, stored as SHA-256 digests (high-entropy values: a slow hash adds nothing), each consumed atomically. New codes need a current authenticator code and replace the old ones.
- Lockout: `signInThrottle` (the school sign-in's shared-cache counters) with stricter limits, `PLATFORM_MAX_FAILED_LOGINS` (5 from one IP) and `PLATFORM_ACCOUNT_MAX_FAILED_LOGINS` (10 from anywhere), for `AUTH_LOCKOUT_MINUTES`. Counted under the admin's id (unknown emails under the normalised email), so spacing or capitals in the email, a second IP or a second API process do not start a new count; authenticator codes have their own counter. Ten from anywhere means anyone who knows an admin's email can keep that admin out for a window: accepted for the platform's most powerful account (the alternative is unlimited distributed guessing); restrict the console by network if that matters (OPERATIONS.md).
- The per-IP request limiter now keys on the email normalised as the validator does.
- The CLI no longer takes `--password` (shell history, process list): it generates one, printed once, or reads `SYSTEM_ADMIN_PASSWORD`.

### AR-W2T-3: An append-only platform audit trail in the platform database (AUD-037)
- `platform_audit_log` (platform migration 0004): action, outcome, actor (type, system admin id, email or `user@host` for the CLI), school id and code, IP, user agent, time and `details`. No foreign keys and copied code/email, so an entry outlives a deleted school or admin.
- Append-only for every role: a trigger raises on UPDATE, DELETE and TRUNCATE (a REVOKE would depend on the configured runtime role name and would not bind the owner). No retention: the trail is small (operator actions only) and is the record of who touched which school; revisit with counsel if it ever holds more.
- Written explicitly by each service, not by a middleware, so an entry says what changed (from/to, sent where) rather than a request body. Sign-in failures and lockouts are written quietly (a refusal never becomes a 500); every other entry is written before the answer and a failure to write fails the action.
- Recorded: `auth.login` (with the second factor used), `auth.login.failed` (step and reason; the attempted email only when no admin has it), `auth.locked`, `auth.totp.enrol`, `auth.recovery-codes.regenerate`, `auth.logout`, `school.*` (create, update, modules, admin.invite, suspend, resume, export.request/ready/download/expire, delete.request/cancel, delete, recode) and `system-admin.*` from the CLI (create, password, reset-2fa, disable).
- Actions inside an active school (onboarding, resume, re-code) are also written to the school's own audit log as role `PLATFORM`, actor "Platform: <email>", so the school sees them.
- `GET /api/v1/platform/audit-log` (system admins): filters by school, admin, action or action family (`school.`), outcome and dates; newest first, paged.

### AR-W2T-4: Set-password links go to the administrator only (AUD-037, SEC-008)
- `credentialService.inviteWithLink` became `sendInvitation`: the link is emailed and, when the account has a phone, sent by SMS (memory/console drivers in development); the answer says only where it went (`sentTo: { email, sms }`, `sent`). Onboarding and re-invite answers, the console and the audit trail never carry the link or the token.
- When neither channel delivers, the console says so and the operator sends it again after fixing the address; there is no "copy the link" fallback any more. Re-invite still refuses accounts that already set a password, so an established administrator cannot be taken over through it; it can re-send to any pending school administrator (the operator never sees the link, so the remaining effect is that the school's own earlier link stops working, which the school's audit log now shows).

### AR-W2T-5: Suspending a school tells its users so, ends every session and holds its jobs (AUD-038)
- `POST /platform/schools/:id/suspension` (with a reason, for the platform's records) and `DELETE …/suspension` replace `PATCH …/status`. The CLI is `npm run school:suspend -- --code X --reason "…"` / `--resume`.
- Every request with a token of a suspended school answers 403 `SCHOOL_SUSPENDED`, "This school's access is suspended — contact your school office." The authenticate middleware reads the registry (cached 60 s in the shared cache, refreshed at once on suspend) before the revocation check, so a person signed in at that moment sees the message, not "signed out".
- Sign-in says "suspended" only after a right password: a wrong one still gets the usual 401, so the message does not tell a stranger which emails belong to a suspended school. Sign-in by email lists suspended schools only for this; a suspended school is never signed into.
- Every session of the school is revoked in its database, and a tenant-wide marker (`auth:tenant:<id>:validAfter`) kills every access token issued before the suspension, so tokens from before stay dead after a resume; people sign in again.
- Jobs: a job for a non-active school is put back with a 6-hour delay (`pausedSince` kept) and runs after the resume; after 60 days of waiting, or when the school no longer exists, it is dropped and counted (`jobs_total{outcome="paused"|"dropped"}`). Scheduled per-school work already skips non-active schools.
- Resume is refused while a deletion is pending (cancel it first), and relays the school's job outbox at once.

### AR-W2T-6: A school export is one archive in object storage behind a 10-minute link (AUD-038)
- `POST /platform/schools/:id/exports` queues `platform.schools.export` (one at a time per school; also for a suspended school). The job writes `postgres/<table>.csv` for every table (one REPEATABLE READ snapshot, cursor-read), `mongo/<collection>.jsonl`, `files/<storage key>` for every uploaded file under the school's prefix, `manifest.json` (format `school-export-v1`: columns, row and document counts, file sizes and SHA-256) and a README, as a `.tar.gz` (`common/export/tarball.js`, ustar, no dependency) at `platform-exports/<id>.tar.gz`.
- Values encrypted at rest are decrypted: the archive is handed to the school, and ciphertext would be useless to it. Password, secret and TOTP columns, `*_hash` and `*_digest` columns are left empty and listed in the manifest (`left_empty`).
- Protection is access, not archive encryption: the archive is stored with the bucket's encryption (S3 SSE in production), reached only through `POST …/exports/:id/download-link` (a signed URL for `PLATFORM_EXPORT_LINK_MINUTES`, default 10, issued to a system admin and audited `school.export.download`) and removed after `PLATFORM_EXPORT_RETENTION_DAYS` (default 7, daily). A password-encrypted archive would need a password channel to the school and a tool on their side; revisit if exports are ever emailed.
- The CLI (`npm run school:export -- --code X`) runs the same job in the foreground and prints a link.

### AR-W2T-7: Deleting a school takes a typed code, an export and a grace period, and leaves a tombstone (AUD-038)
- Step 1, `POST /platform/schools/:id/deletion { confirmCode, reason?, overrideExport?, overrideReason? }`: the school must be suspended, `confirmCode` must be its code, and a READY export made since the suspension must exist unless `overrideExport` with a reason (recorded in the audit trail and the tombstone). The deletion is due `PLATFORM_DELETION_GRACE_DAYS` (default 14) later; `DELETE …/deletion` cancels it until then and the school stays suspended.
- Step 2, hourly (`platform.schools.deleteDue`, or `npm run school:delete -- --run-due`): the school's PostgreSQL database is dropped (`DROP DATABASE … WITH (FORCE)`, PostgreSQL 13+) or, for a bring-your-own database, its `public` and `drizzle` schemas are dropped and `public` recreated empty; its MongoDB database is dropped; its files (`<school id>/…`) are removed; its registry row (and login directory rows, by cascade) is replaced by a row in `platform_tenant_tombstones` (id, code, name, created, deletion asked by and when, deleted at, export id or override). The platform's and shared databases are never dropped. A failing school is audited `FAILURE` and retried the next hour.
- Everything of the school goes with its databases, consent records included; the platform audit trail keeps its entries (copied code, no foreign keys).
- `GET /platform/deleted-schools` lists the tombstones. Tombstone codes are not reserved: a code can be given to a new school after deletion.

### AR-W2T-8: Re-coding a school keeps the old code as an alias (AUD-038)
- `PUT /platform/schools/:id/code { code, confirmCode }` (the current code typed again) or `npm run school:recode -- --code OLD --new NEW`. The registry and the school's own `tenants` row take the new code; the old one is added to `former_codes`.
- Sign-in by code, links already sent (invitations and password resets name the school by code) and the code lookup accept former codes; a former code is never given to another school (`codeTaken` checks them). The databases keep their names (`school_<old code>`): the registry says where a school's data lives, the code is only its name for people.
- Platform migration `0005_school_lifecycle` adds the suspension, deletion and former-code columns to `platform_tenants`, and the `platform_school_exports` and `platform_tenant_tombstones` tables. No school migration.

### AR-W2T-9: Consent records have their own retention class (AUD-038)
- `consentRecords` ("Consent records of students who left"): every consent record (given, refused, withdrawn) of a student with no current enrolment, counted from the last change to their enrolments, as for the other leaver classes. Default 3 years (the evidence of what parents agreed to is needed for complaints and inspections after a child leaves), between 1 and 10 years in the school's privacy settings.
- Removed by the nightly retention purge (`purgeRepository.consentRecordsOfLeavers`); a current student's records are never touched, and a withdrawal stays the status for as long as the child is enrolled. A deleted school's consent records go with its databases (AR-W2T-7).
- `retention_purge_runs.data_class` is text, so no school migration.

### AR-W2P-1 (AUD-007): Timetable solves run in worker threads; the endpoint shape is unchanged
- The class and exam solvers run in a worker thread (`common/workers/workerPool.js`, a new thread per solve, ended with it). The request still waits for its draft and answers `201` with the run, so the web app, the REST agent tools and the MCP tools are unchanged. A job plus polling would have added a second API shape for something that takes at most a minute and always has a waiting user. The event loop stays free either way, which was the problem.
- Limits: `TIMETABLE_SOLVER_THREADS` (2) solves at once per process and `TIMETABLE_SOLVER_QUEUE` (10) waiting; one more is refused with `503` at once instead of waiting minutes behind others. The solver stops itself at `timeLimitMs` (default 20 s, at most 60 s) with the best timetable found. The exam solver now honours `timeLimitMs` too; before, only the class solver did. A thread still running `TIMETABLE_SOLVER_GRACE_MS` (15 s) later is terminated (`503`).
- Cancellation: when the client disconnects, the request's AbortSignal terminates its thread. A shut-down terminates running solves.
- One generation at a time per school (`409`), through an atomic cache counter. With Redis it is shared by every instance. Two simultaneous solves for one school were never useful, and the limit keeps one school from taking every thread.
- A new thread per solve, instead of a warm pool, costs about 30 ms against a solve of seconds. Terminating a thread is the only certain way to stop a running solve, and it leaves nothing behind.

### AR-W2P-2 (AUD-020): School-wide attendance figures are totalled in the database
- `attendanceService.sectionsTotals` totals many sections' marks in one SQL statement, which mirrors `dayOf` exactly (D-07 weights, the period threshold, half days from two sessions, excused days not counted, unmarked days). It returns the same figures as `sectionSummary`, without the per-subject breakdown that only the section page shows. With the rosters (one query for every section), the mode timeline and the policy, it takes a fixed number of queries for 1 or 50 sections, and no marks rows come back to Node.
- Used by low attendance (list and the nightly crossings), exam eligibility and the UDISE+ days-attended file. They loaded each section's whole year of marks in turn. `sectionSummary` and the student's own attendance keep the row-by-row calculation they always had. A test compares the two calculations in every section of every year of the test data, including a 12-section year with every kind of register and status.
- The portal's per-child low-attendance check is left as it was: one or a few students, already bounded.
- No new index: the existing `(section_id, date)` on records, the sessions' unique `(section_id, date, kind, period_number)` and enrolments' `(section_id, roll_number)` serve these queries. The package's spare migration numbers were not needed.

### AR-W2P-3 (AUD-020): Report cards and weighted schemes read every section's roster and marks at once
- `sheetData` loads the rosters and marks of all the sections a page needs in two queries. Exam report cards (`forExam`) build every section's sheet from them; a single section's sheet needs its siblings only for a class rank. `assessmentService.sectionsScores` does the same for continuous-assessment scores (three queries for every section). Grade scales are memoised per request, like result policies already were.
- A scheme's sheet for one section or one student computes only that section's class (ranks are within a class), not every class of the scheme. The figures are unchanged, and the existing result suites pass as they were.

### AR-W2P-4 (AUD-021): Large invoice generations are background runs, batch by batch
- Every generation is recorded as an `invoice_generation_runs` row (migration 0072). Up to 200 students (and no `background: true`), the request issues everything in one transaction and answers `201` as before, plus `runId`. Small schools see no change. Beyond 200 students, or with `background: true`, the request writes a `QUEUED` run and enqueues `finance.generateInvoices` in the same transaction (through the school's outbox), then answers `202` with the run and a `Location`.
- The job takes 200 students per transaction. Their invoices, lines, concessions and ledger entries are written set-based, with a few statements per batch instead of about fifteen per invoice. The run's progress is updated in the batch's own transaction, so a retried or restarted job resumes after the last committed batch. The first two failed attempts leave the run `RUNNING`; the last marks it `FAILED` with a safe error message.
- Duplicate protection is unchanged. Students are locked as before, installments already invoiced are skipped, the unique (student, installment) index refuses a duplicate, and the ledger's unique (source, event) index refuses a second posting. A partial unique index allows one open run per fee structure, so a second run gets `409`.
- Invoice and journal numbers are taken as a range in one statement, in the same order the one-by-one path would have used (`takeSequenceRange`). Ledger entries are built by the same `invoiceTarget` → `byAccount` path as before and posted with `ledgerService.postMany`, which checks every entry's balance before inserting.
- Plan changes and concession recalculations still re-issue invoice by invoice (`issueOne`). They touch one student, or a few.

### AR-W2M-1 (AUD-013): Families sign in by mobile number with a one-time SMS code
- **Who:** students and parents only (`FAMILY_ROLES`); staff keep email + password (their number may be shared or a school phone, and their accounts reach more data). The platform login directory gains `platform_phone_directory` (HMAC digest of the E.164 number → school, account), filled for family accounts with an Indian mobile number; `users.phone_e164` is a stored generated column (the typed `phone` is kept as entered), so the directory, the uniqueness check and the code lookup agree on one normalised form.
- **The code:** 6 digits, 5 minutes, kept only as HMAC(key, number digest + challenge id + code) in the shared cache (Redis in production, required), never in a database. A new request replaces it. Limits per number shared by every instance: 5 wrong codes lock the number for `AUTH_LOCKOUT_MINUTES` (the right code too, and the code is voided), 5 codes per window, 30 s between two; per IP the route's rate limits. The request answers 202 whether or not the number is known and the code is sent by a job, so neither the answer nor its timing says whether a number has an account.
- **Several accounts on one number** (a parent in two schools, a parent and child sharing a phone): after the right code the person picks one (`chooseAccount`); no school is named before the code is proved. The code stays valid until it is spent on one account (spent once, atomically).
- **Sender:** the code is sent through the first school (of the candidates) that can send it, under that school's sender and counted in its usage, but never stopped by a monthly limit (a limit must not lock families out). Requests, wrong codes, lockouts, undeliverable codes and sign-ins are in every candidate school's audit trail.

### AR-W2M-2 (AUD-013): Email optional for families; one parent account per mobile number; usernames
- **Email:** optional for students; a parent needs an email or an Indian mobile number; staff keep it required (`users_staff_email_chk`, added NOT VALID then validated). The existing unique index on (school, email) is unchanged (NULLs never collide).
- **Parents:** a mobile number belongs to one parent account in a school: creating a second parent with it is refused (409 `PARENT_PHONE_TAKEN` with the existing account, so the form can offer to link it). Enforced in the service, not by a unique index, because existing data may already hold duplicates (an index would make the migration fail on a populated database); the import finds the parent by email, else by number.
- **Usernames:** optional, unique per school (`users_tenant_username_uq`), lowercase; `POST /auth/login` takes `username` instead of `email`. Usernames are listed in the same login directory table as emails (a different digest purpose), so sign-in without a school code works for them too. A slip proposes one from the student or parent code.

### AR-W2M-3 (AUD-013): First sign-in slips instead of emailed invitations
- **What:** for a student or parent without a usable email the office prints a slip (school, sign-in address, username, 8-character code without look-alike characters, valid `FIRST_SIGN_IN_SLIP_DAYS` = 14). The code is in the issue answer only; the database keeps a SHA-256 digest bound to the school and the account (`auth_tokens`, new purpose `FIRST_SIGN_IN`), and a new slip voids earlier slips and links. Spending it sets the person's own password, ends other sessions and signs them in; it works once.
- **Who issues:** ADMIN, PRINCIPAL, STAFF (`auth.slips.issue`, the office). Every slip is in the audit trail (who, for whom, username, expiry; never the code). An account that already has a password gets a slip only with `reissue` (the old password stops working once the slip is used). Staff accounts never get slips. A slip code is not accepted by `/auth/password-resets`, and an invitation skips accounts without email (with the reason "issue a first sign-in slip").

### AR-W2M-4 (AUD-013, PRIV-011): A student's own sign-in, per class, per student and by consent
- **Order:** the student's `studentLogin` (`CLASS` default, `ALLOWED`, `NONE`) wins over the class's `student_login` (default true; e.g. off for the primary classes); then the parents' consent `STUDENT_LOGIN`: REFUSED or WITHDRAWN turns it off even when the student or class allows it; with the privacy setting `studentLoginNeedsConsent` (off by default) it must have been GIVEN. A student without a current class follows only their own setting and the consent.
- **Effect when off:** password sign-in answers 403 with the reason, no code is sent, no slip or invitation is issued, and the next refresh of a live session ends it (access tokens run out within 15 minutes). The account itself stays (records, parent access); parents follow the child through their own account.

### AR-W2M-5 (AUD-033): One dispatcher, fixed templates, DLT registration required
- **Templates:** every SMS and WhatsApp message is one of a fixed catalogue (`messageTemplates.js`: OTP, absence ×3, low attendance, fee reminder, payment received, new notice, new message) with a fixed body and named variables (each cut to 30 characters, the DLT limit). Free text is never sent by SMS/WhatsApp: a staff message or announcement goes as "You have a new message: {title}. Please read it in the school app." — DLT does not allow free-text bodies, and the app holds the message. Email still carries the full text.
- **Registration:** a message is refused unless its template has a DLT template id (SMS) or an approved template name (WhatsApp) for the sender in force: the platform's (env `SMS_TEMPLATE_<KEY>`, `WHATSAPP_TEMPLATE_<KEY>`) or, when the school turns on its own sender, the school's (stored in the school's database, entered on Communication › Messaging). Refusal: a staff message or announcement asking for the channel gets 422 with the reason at once; an alert's delivery is SKIPPED with the reason (the in-app notice stays).
- **Providers:** `msg91` (v5 Flow API; delivery reports by a shared token, because MSG91 does not sign them), a generic `http` driver for an adapter of the owner's (HMAC-signed reports), Meta's WhatsApp Cloud API (template messages; `X-Hub-Signature-256` with the app secret; the `hub.verify_token` check). Development drivers: `console` (logged, delivery SKIPPED, never SENT), `memory` (tests: recorded, answered like a provider), `off`. Production refuses console/memory and a provider without its credentials or webhook secret. Provider calls time out (`MESSAGING_HTTP_TIMEOUT_MS`); 5xx/timeouts are retried by the job, a refusal is final (FAILED).

### AR-W2M-6 (AUD-033): Delivery statuses, receipts and verified webhooks
- **Statuses:** PENDING → QUEUED (provider accepted, with its message id) → SENT / DELIVERED / FAILED from the provider's reports; SKIPPED (not sent on purpose, with the reason); STANDBY / NOT_NEEDED for later channels of a fallback order. Reports only move a status forward (a late "submitted" never undoes "delivered").
- **Receipts:** webhooks name no school, so each accepted message leaves a receipt in the platform database (provider + message id → school, channel, template, notification); kept `MESSAGE_RECEIPT_RETENTION_DAYS` (90) and pruned nightly. Unverified reports are refused with 401 and change nothing.

### AR-W2M-7 (AUD-033): WhatsApp opt-in and the fallback order
- **Opt-in:** WhatsApp is sent only with an explicit opt-in: the consent `MESSAGES_WHATSAPP` GIVEN (for the child the message is about; for a message about no child, for any of the recipient's children). No record = no WhatsApp (unlike SMS/email, where no record = sent for operational messages, AR-C2B-4), because WhatsApp's business policy requires an opt-in. Staff without children receive no WhatsApp for now.
- **Fallback order:** per school and message type (`routes`, routable types: absence, low attendance, fee reminder, payment received, announcement, message), e.g. WhatsApp → SMS → email. Only the first channel goes; the next one is woken when the earlier one is SKIPPED, refused, fails its last retry, or is reported FAILED by the provider; when one is accepted the rest become NOT_NEEDED. Without a route every requested channel goes at once, as before. For messages and announcements the route only orders the channels the sender picked.

### AR-W2M-8 (AUD-033): Sender settings per school, usage and monthly limits in the platform database
- **Sender:** a school uses the platform's DLT header/entity id and WhatsApp number unless it turns on its own (header + entity id; WhatsApp phone number id + access token, stored encrypted, write-only). Its email keeps the platform's address with the school's name as the display name and an optional reply-to.
- **Metering:** each message handed to a provider is counted per school, channel and month (the school's time zone) with an atomic conditional upsert in the platform database (so parallel sends never pass a limit together); a provider refusal releases the count. Limits are optional per school and channel, set by the platform owner (`npm run messaging:limit`; there is no owner console on main yet); past the limit deliveries are SKIPPED with a clear reason and the school's administrators get one in-app notice that month. Usage is visible to the school (`GET /communication/messaging/usage`) and to the owner (`npm run messaging:usage`). Sign-in codes are counted, never stopped.

### AR-W2D-1 (AUD-031): One import framework for every kind of record, with a dry run and re-runs that add nothing
- `IMPORT_TYPES` now lists students, staff, opening fee balances, past payments, library books and inventory opening stock. Each kind is a definition (`administration/imports/definitions/*.definition.js`): its fields and usual column names, template, upload options, row validator, a read-only `check` (also the dry run and the preview) and `apply`. The upload, mapping, background run, retention of files and rows (AUD-066, AR-C2B) and notifications are shared.
- **Dry run** (`POST /:importId/dry-run`) checks every row against the school's records and the rows above it and writes nothing; the preview of the first 20 rows uses the same check, so a row that repeats an earlier row's email for someone else now fails in the preview too.
- **Idempotent commit:** a row already in the school is skipped and counted (`skipped`), never duplicated: a person with the same email and name (and, for students who keep their numbers, the same number). A different person with an email, admission number or employee code already in use is a row error. Each row is written in its own transaction, so a run stopped half-way can simply be started again with the same file.
- Permissions per kind: students `administration.imports.create` (office, as before), staff `…staff` (ADMIN), and the finance, library and inventory kinds their own keys. One import's own routes need `…run` plus the kind's permission (someone who cannot import a kind gets 404 for its imports, and does not see them listed).
- CSV only, 5,000 rows, as before. `.xlsx` upload is not added (a sheet saves as CSV); the template is CSV.

### AR-W2D-2 (AUD-031): Old admission numbers only through an import, and the series carries on after them
- D-74 stands for forms: nobody types an admission number. An import may keep the school's numbers when the upload says `keepAdmissionNumbers=true`; only then is `admissionNumber` a field. Numbers are stored in capitals (`2019/0457`), unique per school (the existing unique index, soft-deleted students included).
- The enrollment policy gains the school's admission-number rule: `YEARLY` (D-74's `ADM<yy>-<serial>`, the default) or `CONTINUOUS` (prefix + serial padded to width, one sequence across years). Before writing the first row, an import that keeps numbers switches the school to `CONTINUOUS` after the highest number: the most common prefix among numbers that end in digits (ties: the higher number), padded like its shortest number. The series never moves backwards, and a number already held is skipped as before. Rows without a number take the next one of that series. `continueSeries=false` keeps the numbers and leaves the rule alone; an administrator or principal can change the rule and the next number in the admission policy.
- *Option:* numbers with no trailing digits (`A/B/C`) are kept but do not start a series.

### AR-W2D-3 (AUD-031): Parents by phone, a second parent, roll numbers from the file
- A parent is found by email, then by phone (last 10 digits, ignoring spaces, dashes and +91), then created. A phone matching two parents is a row error (give the email). A new parent still needs an email: phone-only accounts are AUD-013's work. Every link needs the relation (the column is NOT NULL).
- Up to two parents per row (`parent…` primary contact, `parent2…` not). A roll number in the file is kept if free in the section (the existing check), else the next one.
- Teachers gain `department` and `designation` (free text, as staff profiles already had), so the staff import has somewhere to put them.

### AR-W2D-4 (AUD-031): Staff import creates accounts without invitations
- Teachers and every staff role except ADMIN (administrators are added one by one, by an administrator). An employee code in the file is kept if no teacher or staff member holds it, else the code is generated. The import keeps only the ids of the accounts it created (no personal data); `POST /:importId/invitations` sends their set-password invitations through the existing invitation service (500 per batch; deactivated accounts are left out; accounts with a password are skipped).

### AR-W2D-5 (AUD-032): Ad hoc charges are invoices of their own kind
- `POST /finance/invoices` issues one `AD_HOC` invoice per chosen student with the given lines (fee head, amount, description), due date and notes, in the current (or named) year; an archived year is refused like generation (AR-E1-2). Posted to the heads' income accounts like any invoice, notified to the family like any invoice, paid and receipted like any invoice (the receipt says "Charges" where an installment name would be).
- Invoices gain `kind` (`STRUCTURE` for every existing one) and the structure, plan and installment columns are set only for `STRUCTURE` (a check constraint). Only `STRUCTURE` invoices take late fees, and plan changes and concession changes rebuild only those: an ad hoc charge is a fixed amount. *Option:* a late-fee rule for ad hoc charges, or concessions on them.
- One invoice per student per call, rather than one line added to the student's next installment: the charge is visible and payable at once, and a mistaken charge is cancelled on its own.

### AR-W2D-6 (AUD-031): Opening balances are invoices against opening balance equity; past payments are reference only
- An opening balance is one `OPENING_BALANCE` invoice per student and year (a partial unique index), with one line of type `OPENING_BALANCE` under a "Previous dues" fee head the system creates on first use (code `PREV-DUES`, reused if the school has one by that code or name). The journal is Dr receivables (the student) / Cr 3000 opening balance equity, dated as of the balance: the old system already counted the income. Families pay it like any invoice; it is overdue, in reminders and in the defaulter lists once due. No late fee (AR-W2D-5).
- Identified by admission number (keep the old numbers when importing students). Brought in again with the same amount: skipped; a different amount: refused with the invoice number to cancel first, so a corrected file never doubles a balance.
- No notification is sent for an imported balance (a migration should not message every family at once); the portal shows it.
- Past payments: a reference table (`past_payments`), shown on the statement and the portal fee page, never posted (the opening balance is already net of them) and never edited. *Option:* a delete for an administrator, if a wrong file needs undoing.

### AR-W2D-7 (AUD-032): Transport and hostel are fee structures billed by month from assignments and allocations
- A `TRANSPORT` or `HOSTEL` fee structure goes through the same generation, plans, invoices, late fees and receipts as a class structure; only the charge calculation differs (`invoices/services/usageCharges.service.js`, `shared/utils/periodCharges.util.js`). The request and transaction handling of generation is unchanged apart from skipping an installment with nothing to bill.
- An installment's period runs from the first of its due date's month (the first from the year's start) to the day before the next one starts (the last to the year's end), so a monthly plan bills a month and a termly plan its months. Two installments due in one month leave the first empty.
- Rates: a stop's own `monthlyFee`, or its fee slab's when it has one (slabs re-price many stops at once); a hostel room's `monthlyFee` (rooms carry their room type as free text, so the room is the rate). A slab or room fee change applies to invoices issued afterwards, and to unpaid ones the next time the student's use changes. *Option:* re-price on rate changes too.
- Part months follow one school-wide rule (`finance_settings.prorata_rule`, default `FULL_MONTH`). Mid-month stop changes are weighted by days before the rule applies.
- Leaving mid-term: assignment and allocation changes publish an event; finance re-prices the student's unpaid invoices of that year (the current year for hostel stays) under the plan lock, and cancels one whose period is no longer used. Paid or part-paid invoices are never changed: the school refunds or credits by hand. *Option:* a credit note for the unused part of a paid term.
- Concessions: percentage concessions apply when they cover the structure's fee head (all heads when none are chosen); fixed ones are annual amounts and do not fit monthly charges, so they are left out.
- A transport or hostel structure covers every student with an assignment or allocation in the year, enrolled or not (a leaver still owes the months used); with a class, only that class's active students.

### AR-W2D-8 (AUD-032): Arrears move as one invoice per student, linked line by line, with no new income
- Year end carries each student's open balances into one `ARREARS` invoice of the later year ("Previous dues"), a `PREVIOUS_DUES` line per old invoice with `carried_from_invoice_id`; the old invoices become `CARRIED_FORWARD` with `carried_forward_to_invoice_id`. Money already paid stays on the old invoice (its receipts stay true); only the balance moves.
- Books: a `PREVIOUS_DUES` line credits the same student's receivable, so the arrears invoice posts nothing net; one explicit `carried-forward` entry (Dr receivable memo new invoice / Cr receivable memo each old invoice) keeps the move visible in the journal. Receivables per student still equal open invoice balances.
- Run by hand (with a dry run), for everyone or chosen students; idempotent because carried invoices are no longer open. Archived-year guards: the old year may be archived (its invoices stay writable, AR-E1-2); the target year goes through the same check as any billing and must not be archived.
- Undo: cancel the arrears invoice while nothing is paid on it; the old invoices reopen with their own status. A carried invoice cannot be paid or cancelled directly. Refunding a payment that was on a carried invoice reduces its paid amount there; the balance carried does not change. *Option:* carry the refund difference too.
- No notification goes out for carried dues; families see the arrears invoice on the portal and in reminders once due. *Option:* an "invoices issued" message for arrears.
- Reports: `billed` for a year leaves out arrears and opening balances (`broughtForward`), so income is not counted twice across years; outstanding counts only open invoices, so carried dues are not counted in both years.

### AR-W2D-9 (AUD-031): Library copies keep their old number as the barcode; opening stock is a dated receipt
- Old accession numbers rarely match the library's `ACC-000001` pattern, which desk lookups validate, and the accession sequence must stay gap-free and never reused. So an imported copy gets a new accession number and its old number becomes its barcode: scanning the old label finds it (lookups match accession or barcode), and the barcode's uniqueness makes the import idempotent. The old number is required for that reason (every register has one). *Option:* keep old numbers as accession numbers, with the sequence carrying on after the highest.
- Titles are matched by ISBN, else title and first author, so one catalogue entry carries all its copies; a copy brought in this way goes to readers waiting for the title like any new copy.
- Opening stock is one `RECEIPT` per item dated as of the stock take, not an `ADJUSTMENT`: a receipt sets the weighted average cost, so stock valuation starts from the rates in the file. An existing SKU is skipped rather than topped up (a second file must not double stock); corrections go through ordinary adjustments.

### AR-INT1-1: Integration of the w2 packages (tenant, perf, messaging, data)
- Migrations renumbered to stay contiguous: school 0072 (perf) unchanged; messaging 0075_messaging_senders → 0073, 0076_family_sign_in → 0074; data 0080–0083 → 0075–0078. Platform: the console's 0002–0005 kept; messaging's 0002_messaging_usage → 0006, 0003_phone_directory → 0007. Each SQL file is the branch's, unchanged; snapshots and journal entries were regenerated on the merged code, so both drizzle configs report no changes.
- Suites numbered 48–55 (platform sign-in, platform audit, school lifecycle, heavy work, family sign-in, messaging, migration imports, fee billing), all before 99-year-end.

### AR-INT1-2: A suspended school blocks every way of signing in (AUD-038, AUD-013)
- Password sign-in (email or username) opens a suspended school only to check the password: the right one is told 403 `SCHOOL_SUSPENDED` before the student-login check; a wrong one gets the usual answer.
- Sign-in by mobile number lists only active schools' accounts, so a suspended school's families get no code and cannot pick that school; first sign-in slips look schools up without suspended ones and are refused as an invalid slip. Sessions started either way end with the suspension (tenant-wide revocation).
- The phone directory joins the registry for the school's code, so a re-code needs no change there; a deleted school's phone rows go with its registry row (foreign key, cascade), like the account directory.

### AR-INT1-3: The console's invitation SMS is a registered template without the link (AUD-037, AUD-033)
- The console's invitation sent a free-text SMS with the set-password link. After AUD-033 every SMS is a registered DLT template whose variables hold at most 30 characters, so that text could never be delivered by MSG91 and a link cannot fit. The SMS is now the `ACCOUNT_INVITE` template ("your sign-in is ready; set your password with the link sent to your email"), sent through the dispatcher to the account's Indian mobile number, exempt from the monthly limit like the OTP. The link goes by email only; `sentTo.sms` says the notice was sent.
- The school export also leaves `*_token` columns empty (a school's own WhatsApp access token), with passwords, hashes and digests.

### AR-INT1-4: Imports keep the messaging package's family rules (AUD-031, AUD-013)
- The data package replaced the student import with import definitions; the messaging package had changed the old one. Carried over: a student's email is optional; a parent is found by email, else by phone, else created with an email or a phone alone (names and relation needed). A student without an email is skipped on a re-run only when a kept admission number is held by a student of the same name; otherwise the dry run shows it as new.

### AR-INT1-5: Transport and hostel structures through the background invoice run (AUD-021, AUD-032)
- Both the inline generation (up to 200 students) and the background run go through one set-based batch. Each batch reads its students' transport assignments or hostel allocations (and the pro-rata rule) in its own transaction and builds the lines with the data package's line builder. An installment whose period a student did not use is not invoiced and not counted as skipped. Suite 55 checks a background run, one student per batch, against the inline amounts.

### AR-W3U-1: Accounts say whether a password is set (`hasPassword`) (BUG-4)
- `GET /users` (accounts) rows and `GET /users/:id` carry `hasPassword` (the password hash is not null), read in one query per page. The web app showed "Password set: No" from `passwordChangedAt`, which seeded and imported accounts never get although they have a password. The hash itself never leaves the server.

### AR-W3U-2: The family statement and invoice say whether online payments are available (BUG-5)
- `GET /me/students/:id/fees` and `…/fees/invoices/:id` carry `onlinePayments` (the school has an enabled, configured gateway). The portal shows "Pay at the school's fee counter" instead of Pay when it is false, rather than offering a Pay that ends in "not set up". Families cannot read the payment settings, so the answer travels with the statement.

### AR-W3U-3: Sign-in audit entries name who signed in (BUG-7)
- `auth.login` and `auth.login.failed` entries store an actor snapshot (name and role of the account that signed in, or that a wrong password was entered for), like other entries. Older entries with no actor are filled when read from the account as it is now (`withActors` in the audit query), so the log shows a name instead of "Someone"; nothing is rewritten in the store.

### AR-W3U-4: Payroll messages format money in the school's currency, Indian grouping (BUG-8)
- Run summaries and salary-revision messages use `formatMoney(amount, currency)` (`hr/shared/utils/money.util.js`, en-IN grouping, the school's currency): "net pay ₹11,66,900.00" instead of "11669 00". Payslip PDFs use the same helper.

### AR-W3U-5: Helpdesk managers can assign a ticket to any employee (helpdesk)
- The ticket detail carries `assignable`: for a helpdesk manager or admin, every active employee (each marked `handler` when they handle the category), so a manager can take a ticket themselves or give it to someone outside the category's handlers, including a category with none; for a handler, the category's handlers as before. `POST …/assignment` checks the assignee against the same list (422 otherwise; a student or parent is never assignable).

### AR-W3U-6: Module managers can be an announcement's audience (announcements)
- `AUDIENCE_ROLES` includes the module-manager roles (`ROLE_GROUPS.MODULE_MANAGERS`: HR, library, transport, hostel, inventory and helpdesk managers), so an announcement can go to them as a role, like teachers or accountants. The web app lists them under a "Module managers" caption.

### AR-W3U-7: The helpdesk report test does not depend on the day of the month (tests)
- 40-helpdesk compared "this month's tickets" from the report with tickets the suite made, which failed on the 1st–9th (tickets dated earlier fell in the previous month in the school's timezone). The test now sums the monthly figures and counts this month's tickets itself in SQL with the settings timezone.

### AR-W3O-1 (AUD-003): The release gate: a blocking audit with expiring exceptions, protection set by script
- `npm audit` blocks at **high** over **all** dependencies, not only production ones: development tools (drizzle-kit, eslint, the test servers) run in CI with the repository checked out. Exceptions live in `audit-allowlist.json` (id, package, reason, expiry at most 90 days ahead), checked by `scripts/audit-check.js` (same file in both repositories) rather than a new dependency such as audit-ci; an expired entry fails the build so an exception is re-decided, never forgotten. Both lists are empty: `npm audit fix` cleared every high and critical advisory (backend mongoose 9.11→9.13.2, multer 2.4→2.5.0, nodemailer 10.1→10.6.3, body-parser 2.4, ws 8.23.1, follow-redirects 1.16.3, cross-spawn 7.1.2; frontend react-router 7.18.4→7.18.7), ranges raised in `package.json` so a fresh install cannot go back. Ten moderate backend advisories stay (drizzle-kit's esbuild, exceljs→archiver→glob: no fix without a major downgrade).
- Node for CI comes from `.nvmrc` (24) in both repositories; the backend test matrix keeps 22, the oldest `engines` version (test job not changed here). The backup drill job now runs on PostgreSQL 18 from the PostgreSQL apt repository (`scripts/install-postgres-client.sh`), the production major, instead of the runner's 16.
- Branch protection is applied by `scripts/setup-github-protection.sh` (owner, after the first push): required checks, PR before merge, linear history, no force push or deletion, admins included; **no required approval** until there is a second maintainer (GitHub does not let authors approve their own pull request, so requiring one would block every merge); `--require-review` turns it on. `repo-protection.yml` checks it weekly; with only the workflow token it can see protection and required checks, not force-push or admin settings (needs a `REPO_ADMIN_TOKEN`).
- Verified here: every action SHA matches its release tag (GitHub API, 2026-12-05); the workflows parse and their jobs, needs and step outputs are consistent (a small structural check). `actionlint` was not run (downloading it was refused in this environment), and nothing ran on GitHub: the first push is the first real run.
- Release process moved from OPERATIONS.md to `docs/RELEASE.md` (calendar versions `vYYYY.MM.N`, changelog in the GitHub release, platform-then-schools migrations with a canary, rollback by image digest).

### AR-W3O-2 (AUD-002): Off-site backups from GitHub Actions, encrypted with age
- The scheduled backup is a GitHub Actions workflow (`backup.yml`, nightly) because the repository is the only infrastructure that exists today; it runs the same `scripts/backup.js` as the compose `backup` service and works unchanged as an ECS scheduled task later. It no-ops with a notice until its secrets exist.
- Encryption is **age** with public-key recipients (`scripts/backup-offsite.sh`): the job holds only public keys, the owner's private key stays offline. The monthly drill needs a private key in GitHub secrets: a separate drill recipient, so it can be revoked without re-keying the owner's copies; the trade-off (drill key + bucket read = readable backups) is documented. `rclone crypt` (already in the backup image) was the alternative; age was chosen for a single, auditable step and a key the owner can keep on paper.
- Copies are `<stamp>.tar.age` + SHA-256 in S3-compatible storage (AWS CLI, `BACKUP_S3_ENDPOINT` for others); the stored size is read back; retention 35 days with the newest 7 always kept, plus the bucket's own lifecycle rule and object lock (pruning tolerates locked objects).
- The drill (`restore-drill.yml`, monthly) restores into PostgreSQL 18 / MongoDB 8 **service containers** with `--relocate`, so a school's own servers are never touched; it fails when the newest copy is older than 48 hours (a stopped nightly job is found within a month at worst; the heartbeat finds it the next morning). Uploaded files are not in this backup (S3 versioning and replication protect them).
- Not done: nothing is scheduled on real infrastructure (no secrets, bucket or keys exist); the provider point-in-time settings are still unverified.

### AR-W3O-3 (AUD-002): Recovery targets are now defaults, not proposals
- **RPO:** 15 minutes for managed PostgreSQL (provider point-in-time recovery), 24 hours for the portable backup and MongoDB (minutes with Atlas continuous backup), 0 for files on versioned S3. **RTO:** 1 hour for one school, 4 hours for the whole platform. These are the D-44 proposals, now the documented defaults; the owner can change them and must put the final numbers in the customer terms.
- Until someone confirms point-in-time recovery in the Neon/RDS and Atlas consoles, the effective RPO is the portable backup's 24 hours.
- Measured (`npm run backup:drill`, 2026-12-05, PostgreSQL 16.15, MongoDB tools 100.20.1, 46/46 checks): 3 small schools, 10,109 rows, 24 collections, 33 files: backup 4.0 s, full restore 4.0 s, relocation onto new empty servers 4.1 s. So for small schools the RTO is dominated by people (deciding, fetching the copy, checking), not by the restore; the monthly drill measures the real size.

### AR-W3O-4 (AUD-018): The environment marker is the platform database's comment
- `APP_ENV` (development | test | staging | production) names the data set; `NODE_ENV` keeps switching the production safeguards. `staging`/`production` need `NODE_ENV=production`; `NODE_ENV=production` with `APP_ENV=development` is allowed (the development compose stack runs the production image).
- The database says what it is with `school_environment=<name>` in its **comment** (`COMMENT ON DATABASE`), set by `scripts/db-environment.js`. Rejected: a custom `ALTER DATABASE … SET school.environment` (PostgreSQL 15+ refuses it to non-superuser owners, tested on 18.4, and Neon gives no superuser), a registry table (a schema migration, and it would travel with every restore), a MongoDB document (would not protect PostgreSQL). Any role can read the comment; only the owner can change it.
- Rules: the API, worker, seeders and data migrations (everything through `connectPostgres`) stop on a marker naming another environment; staging and production also stop on an unmarked database (a production database is marked on purpose once; `docker-compose.prod.yml`'s migrate job marks the one it created with `--ensure`); `migrate.js` and `restore.js` refuse a mismatched marker but accept an unmarked or missing database (an empty server). `--set` requires `APP_ENV` to equal the value and `--force` to change a marker.
- A dump does not carry the comment (it is restored only with `--create`), so a restored copy starts unmarked; an in-place full restore re-applies the target's marker. Both are checked by the drill.
- Not done: the existing Neon project is not marked (an owner action; nothing here connects to it).

### AR-W3O-5 (AUD-018, AUD-041): Staging and production refuse the owner role
- The API and worker refuse to start in staging/production when `DATABASE_URL`'s role ends in `_owner` (Neon's owner naming, as in the development project) or equals `POSTGRES_ADMIN_URL`'s role. A heuristic, deliberately simple; a role named otherwise that owns databases is caught by `db-roles.js --check`, which reads the catalogs but needs a connection, so it stays an operator check rather than a start-up one. No exception flag: the fix is the runtime role, which the production compose already uses.
- `.env.example` now uses two strings (`school_app` for `DATABASE_URL`, the owner for `POSTGRES_ADMIN_URL`) and lists the first-time set-up (`createdb`, `db-roles.js --create`, `db:migrate`, `db:environment --set development`); rehearsed on a throwaway PostgreSQL 16. The development compose stack keeps one role (overrides the two `.env` values).

### AR-W3O-6 (AUD-018): Hosting recommendation: AWS Mumbai, managed services, three environments
- Recommended (not created): ECS Fargate (API ×2, worker, web) behind an ALB in `ap-south-1`, RDS PostgreSQL 18 Multi-AZ with RDS Proxy, Atlas on AWS Mumbai, ElastiCache, S3 with versioning, backups to another account in `ap-south-2`; one VM with `docker-compose.prod.yml` for a pilot. Estimates ≈ 350–500 a month at 10 schools, ≈ 900–1,400 at 100 (to be checked in the calculators).
- Neon stays the development database only: its regions page (last updated 2026-11-21) has no Indian region. Azure Central India and Google Cloud Mumbai are listed as equivalent options.
- Staging is a separate account with synthetic data; no production backup is ever restored outside production and the drill's throwaway containers; migrations are promoted by the release job, staging then production, with the same image. Full text: `docs/HOSTING.md`.

### AR-W3O-7 (AUD-002, AUD-018): `restore.js --relocate`
- `--relocate` restores every school onto the servers of the current environment, including a school whose registry row names its own servers, and clears those strings in the restored registry. Without it, a full restore of a production backup on a drill or new-region server would follow the registry to the schools' own (live) servers and empty them, or fail to decrypt their strings. It is the mode for drills and region moves; plain restores still follow the registry (a school that moved stays where it is now).

### AR-INT2-1: Integration of the UI-fixes, operations and test packages (AR-W3U, AR-W3O, AR-W3T)
- Sign-in audit actors (AR-W3U) also cover the mobile-number sign-in: `auth.otp.*` and `auth.login.otp` entries carry the account's `{ name, role }` snapshot like `auth.login` and `auth.login.failed`.
- `hasPassword` sits beside the parent-phone and username checks the tenant/messaging packages added to the account service; slips (first sign-in) set a password, so such accounts read `hasPassword: true` afterwards.
- Suite 59-environments runs right after 46-config (it uses its own throwaway database), before the wave-2 platform suites.
- The test package's policy snapshot labels admin-console routes `PLATFORM_SESSION` (a system admin's session, never a school role) and their sign-in steps `PLATFORM_PUBLIC`, instead of `NONE`. The snapshot was regenerated after the merge; every changed line was checked against the decisions of the package that made it (imports per kind AR-W2D-1, sign-in slips and messaging AUD-013/AUD-033, transport fee slabs AR-W2D-7, invoice runs AUD-021, ad hoc charges and carry-forward AUD-031, the console). The expected-access table splits imports by kind and adds sign-in slips and messaging.
- The merged dependency set is the operations package's (mongoose 9.13.2, multer 2.5.0, nodemailer 10.6.3, patched body-parser, ws, follow-redirects, cross-spawn); the lockfile needed no change and `npm ci` installs it. `scripts/audit-check.js`: no high or critical advisory (10 moderate in the drizzle-kit/esbuild and exceljs chains).

### AR-INT2-2: The API matrix matches public routes exactly
- `test/helpers/route-manifest.js` listed public routes as prefixes (`/auth/otp-`, `/auth/password-reset`, `/auth/first-sign-in`, platform `/auth/login`). Any later guarded route starting the same way (an admin-only `/auth/first-sign-in-slips`, say) would have been marked public and skipped by the permission matrix. Public routes are now exact paths, plus the whole `/api/v1/public/` segment (provider webhooks that verify their own signatures); the platform's public sign-in steps are exact too (`/platform/auth/login`, `/login/verify`, `/totp/enrolment`). A policy test pins the public list and checks that `POST /auth/sign-in-slips` is guarded by `auth.slips.issue` (administrator, principal, staff), so it runs through every user kind.

### AR-INT2-3: A suspended school's families get no sign-in code
- Confirmed, no behaviour change: a code request for a number whose only account is in a suspended school answers exactly as for any number (202, anti-enumeration), but the job finds no candidate (the phone directory lists active schools only), so no code is kept and no SMS goes. Suite 50 checks it, with an active-school request as the positive control.

### AR-W3T-1 (AUD-025): The portal checks whose payment order it is before confirming it
- Found by the new cross-family suite: a parent or student of family A who sent family B's gateway order id with a valid signature to `POST /me/payments/confirmations` got 404, but the payment had already been settled on B's invoice (and B told), because the ownership check ran after `confirmOnline`.
- The portal now looks the order up first (`paymentService.findOnlineOrder`), answers 404 for an unknown order or another family's child, and only then verifies and settles. A payment really captured for B's order is still recorded by the gateway's webhook or the reconciliation job, so no money goes unrecorded; staff confirmations (`/finance/payments/confirmations`) are unchanged.

### AR-W3T-2 (AUD-026): A request in flight at SIGTERM no longer keeps its connection open past the shutdown
- Found by the new process test (68): a request that started before draining was answered with keep-alive, so its connection then idled until `HTTP_KEEP_ALIVE_TIMEOUT_MS` (65 s, deliberately above the load balancer's idle timeout) and held `server.close()` open; with `SHUTDOWN_TIMEOUT_MS` at 25 s every such shutdown ended in "Shutdown timed out with work in flight" and exit 1, with nothing in flight.
- On SIGTERM, responses still being prepared get `Connection: close`, and once the server is closing each finished request's connection is closed as soon as it is idle (`closeIdleConnections`). Requests are never cut off; only idle keep-alive connections are closed, which clients and balancers retry on a new connection.

### AR-W3T-3 (AUD-025, AUD-026): How the access and production-path tests are built
- Who may do what is a hand-written table (`test/fixtures/expected-access.js`) taken from the product's description of each role, not from the permission code, checked over HTTP for all 13 roles on a third school filled by the demo seed (`test/helpers/seeded-school.js`, about 17 s once per run). Where the description and the code disagree and the code is not clearly wrong, the code is kept and the row says so (the HR manager does not manage staff accounts, the principal does not upload files, the helpdesk manager does not create categories). The owner decided all three on 2026-12-05: AR-INT2-4 (staff records: ADMIN and HR manager), AR-INT2-5 (principal uploads), AR-INT2-6 (helpdesk manager creates categories).
- The route-to-roles policy is checked in as `test/fixtures/policy.snapshot.json`: the API matrix and the CI static job fail whenever a route's roles differ from it, so widening access needs a reviewed change to that file (`npm run test:policy-snapshot`).
- The cross-family suite enumerates every portal route from the router and fails on a new one that has no test data, instead of skipping it.
- Production services are replaced by small in-process stand-ins (S3, SMTP, any HTTP API) rather than packages such as s3rver or smtp-server: no new dependencies, and the drivers still run their real client code (AWS SDK, nodemailer, fetch). The Razorpay adapter's fixed `api.razorpay.com` address is redirected to the stand-in inside the test only; its 10 s timeout is shortened to 300 ms while a test waits for one.

### AR-INT2-4: Staff records are the administrator's and the HR manager's (owner decision 2026-12-05; AR-W3T-3 item 1)
- `users.staff.read`, `create`, `update` and the new `deactivate` (`DELETE /users/staff/:staffId`, deactivating the staff member's account as `DELETE /users/:userId` does; the record, documents and HR history stay) are ADMIN and HR_MANAGER. PRINCIPAL no longer reads staff records ("admin, not principal"); the principal keeps the teacher directory (`users.teachers.read`) and account reads (`users.accounts.read`, needed for students, parents and teachers), so timetables, substitutions and academics are unaffected.
- The HR manager never adds, edits or deactivates an administrator, principal or HR manager (403 "Only an administrator can …"), so the HR manager cannot create or remove privileged or peer accounts; role changes stay `users.accounts.changeRole` (ADMIN). A school's role policy can never add `users.staff.create`, `update` or `deactivate` to another role.
- Side effect: pickers that list office staff from `/users/staff` (direct messages, access assignments, staff documents) now offer the principal teachers only. Suite 09b checks the HR manager's reach and refusals; expected-access rows changed.

### AR-INT2-5: The principal uploads school files (owner decision 2026-12-05; AR-W3T-3 item 2)
- `files.documents.upload` is ADMIN, PRINCIPAL and STAFF, as D-33 says (the code had ADMIN and STAFF). Deleting (`files.documents.remove`) stays ADMIN and STAFF: the decision named uploads only, and a delete removes the bytes at once; D-33's text now says so. *Option:* give the principal deletes too.
- The principal reads student documents already (`readStudent`); staff documents stay ADMIN and HR_MANAGER (`readStaff`), so a principal's upload to a staff member is filed but not listed back to them. Expected-access rows split into upload and delete.

### AR-INT2-6: The helpdesk manager creates helpdesk categories (owner decision 2026-12-05; AR-W3T-3 item 3)
- `helpdesk.categories.create` (`POST /helpdesk/categories`) is ADMIN and HELPDESK_MANAGER, no longer adminOnly, so an owner by assignment and an operator role given it may create too; editing (`helpdesk.categories.manage`) was already theirs. Removing is the new key `helpdesk.categories.remove` (`DELETE /helpdesk/categories/:categoryId`), still ADMIN only and adminOnly: the decision named creating and editing. D-89 amended. *Option:* let the manager remove categories without tickets too.

### AR-CQC-1 (AUD-174): The API contract is generated from the route table, not written by hand
- `docs/openapi.json` (OpenAPI 3.1, `npm run docs:openapi`) is built by the existing `common/openapi` builder from the routes themselves: request schemas from `validate()` (zod 4's own `z.toJSONSchema`, no new dependency), the permission and its built-in roles from `authorize()` as `x-permission`, public routes as `security: []`, and the admin console's routes with their own `systemAdminSession` cookie scheme. `src/apiDocument.js` holds the one set of options used by the served document, `docs:openapi` and `docs:endpoints`.
- The file is committed (the web app generates its types from it) and kept small enough to review: the six error answers every route may give are shared `components/responses`, and regex patterns that only repeat a `format` (uuid, date, date-time) or a safe-integer bound are dropped (2.8 MB → 1.8 MB).
- CI's static job regenerates it and fails on a difference, like ENDPOINTS.md; since CI cannot run at the moment, the e2e suite 97 also fails when the committed file differs from the served document.

### AR-CQC-2 (AUD-174): Responses are declared per route with responds(), and checked in the test run
- A route declares its answer with a marker before the controller, `responds(schema, { page | meta | status })`; the schemas live next to the request validators in each submodule (`validators/<name>.responses.js`). Route files were the least invasive place (the concurrent import restructuring touches services, validators and index files), and the marker keeps the declaration on the route line it describes. Shared shapes are named (`named("Student", …)`) and emitted once under `components/schemas`.
- The schemas describe the JSON on the wire (ids and dates as strings) and are not strict: undeclared extra fields are allowed and simply not documented, so a schema can start with the fields clients use, but every documented field must be right.
- In tests only (`NODE_ENV=test`; `RESPONSE_CONTRACT=off` disables it), `responds()` checks each 2xx JSON answer against its envelope after a JSON round trip and records mismatches instead of failing the request; suite 97 (last in the e2e run) fails listing every route, status and field that did not match. Production pays nothing (the check is not installed).
- Routes without a schema keep the generic envelope (`components/schemas/Success`, data undescribed); `npm run docs:openapi -- --generic` lists them.

### AR-CQC-3 (AUD-174): The web app's API types are generated by a small in-repo script, from a committed copy of the document
- `openapi-typescript` needs TypeScript 5's compiler API (a peer dependency) and the web app is on TypeScript 7, which has none; School-Frontend `scripts/api-types.js` (no dependencies) emits the same `paths`/`components` shape for the subset of JSON Schema zod produces, so moving to openapi-typescript later is a drop-in change.
- Sync is a copy: `npm run api:types` copies `../School-Backend/docs/openapi.json` (or `--from`/`API_SPEC`) to `src/common/api/generated/openapi.json` and regenerates `generated/schema.ts`; both are committed. CI (`npm run api:types -- --check`) and a unit test fail when the types are not what the committed copy gives. A backend change that alters the contract is therefore followed by a frontend commit that copies it, and the frontend type-check shows what the change breaks.
- Module api files keep their friendly names as aliases (`export type Student = Schemas["Student"]`, `ApiData<"/users/students">`, `ApiBody<…>`, `ApiQuery<…>` from `src/common/api/contract.ts`), so components did not change.

### AR-CQC-4 (AUD-174): Which responses are described so far, and what describing them found
- 149 of 766 operations declare their answer: users (students, parents, teachers, staff, accounts), academics (classes, sections, enrollments, attendance, marks), finance (invoices, payments, refunds, family fee statements), library loans and fines, helpdesk tickets (the handlers' queue and the raiser's own tickets, separately, since they see different fields), announcements and notifications. The other 617 keep the generic envelope (`npm run docs:openapi -- --generic`); the web app keeps hand-written types for those answers, while every request body and query it sends is typed from the document.
- Role-dependent fields (a student's sensitive and contact fields, a parent's income) are optional in one schema rather than one schema per role; the description says when they are present. A route with two success codes documents the usual one (invoice generation: 201, 202 when queued, said in its description).
- Fixed: marking a notification read (`PATCH /me/notifications/:id`) answered the stored record with its delivery details (provider errors and ids), SMS text and template, which the inbox hides; it now answers the inbox view.
- *For the owner (documented as sent, not changed):* the family portal's fee statement and invoice detail send staff-side fields (payment notes, review, backdate and void reasons, who received the payment, gateway ids; refund reasons and gateway errors; who waived a late fee), and `/library/my-loans` sends the librarian's notes and staff ids. Trimming them is a behaviour change for a separate item. *(Done: AR-CQF-1.)*

### AR-CQF-1 (AR-CQC-4 follow-up; data minimisation, DPDP Act s.8(3)/s.6): Families and borrowers get a family view of staff records
- The family portal (`GET /me/students/:id/fees`, `GET /me/students/:id/invoices/:invoiceId`, `POST /me/payments/confirmations`) and the self-service library (`GET /library/my-loans`, `POST /library/my-loans/:loanId/renewal`, `GET /library/my-fines`) sent the staff-side rows: payment notes, review/back-date/void reasons, who received or voided a payment (staff ids and names), gateway order/payment/refund ids, refund reasons, gateway errors and who asked for/approved/rejected a refund, who waived a late fee, credit-line notes and authors; the librarian's return notes, back-dating and block-override reasons and the staff who issued, took back, received a fine or waived it. A family needs none of that to understand or pay a bill, and a gateway error or a staff note is not written for them.
- Now each owning module has an explicit family-view serializer, an allowlist (a column added later is not sent to families by default): `finance/payments/services/paymentFamilyView.service.js` (payment, payment with its invoice, refund), `finance/invoices/services/invoiceFamilyView.service.js` (invoice, invoice detail, statement, credit entry), `library/loans/services/loanSelfView.service.js` (loan, loan detail, account). They keep amounts, dates, statuses, receipt/refund numbers, the method and the family's own reference, the invoice's printed notes and cancel reason, a late-fee waiver's amount, date and reason, a fine waiver's reason, and a loan's terms. The staff routes are unchanged.
- A status that needs words gets a family-safe `statusNote` instead of the raw field: a failed refund says "The refund could not be completed. The school will contact you." (not the gateway error); a payment flagged for review says the school is checking it with the gateway; pending, failed, voided and expired payments and pending refunds have a short plain line.
- Response schemas describe the trimmed shapes (`FamilyPayment`, `FamilyPaymentConfirmation`, `FamilyRefund`, `FamilyInvoice`, `FamilyInvoiceDetail`, `FamilyCreditEntry`, `FamilyFeeStatement` under `PortalFeeStatement`/`PortalInvoiceDetail`; `MyLibraryLoan`, `MyLibraryLoanDetail`, `MyLibraryAccount`), exported through the submodule index.js files so the portal imports them through public entry points. e2e suite 71 fills in every staff-only column first and checks that a parent, the student and a teacher (my-loans) get none of them anywhere in the answer.
