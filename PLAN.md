# BQ SQWAD TV — Build Plan (for owner review)

**Status:** APPROVED by owner on 29 Dec 2026 (decisions recorded in section 11). No item below is built yet unless it says "Already exists".
**Covers:** TV app (Android / Android TV) and website, plus the Zillionaire dashboard.
**Rule for every item:** it must work end to end and show **real data only**. If something is not measured, the screen says "Not measured" or stays empty. No sample, demo or made-up numbers.

How to review: read each section, answer the **Decisions** at the bottom, then say "go". Work starts in the order of the Phases.

---

## 1. Automatic producer agreement (licence to BQ SQWAD TV)

### What the owner asked for
When a producer (individual or company) accepts, the system builds their agreement automatically using the details they already gave during registration and KYC, then lets them download it. The agreement gives BQ SQWAD TV a licence to the content they upload now and in future.

### Important legal point
An agreement cannot bind a producer who never accepted it. The legally safe way is **click-to-accept (clickwrap)**: the producer sees the full agreement filled with their verified details, ticks "I have read and agree", types their full legal name as signature, and presses **Accept & Sign**. We record exactly what they accepted and when. The final agreement text should be checked by a lawyer before it goes live.

### How it will work
1. **Fill-in from verified KYC only.** The agreement pulls:
   - Individual: verified legal name (as on the ID document), date of birth, country, address, ID type and last 4 digits of the ID number (never the full number), email, phone.
   - Company: registered company name, registration number, country of registration, registered address, and the authorised signatory's verified legal name and role.
   - Producer/channel name and producer account ID.
   - The agreement can only be generated after KYC is **approved**. If KYC is pending or rejected, the producer sees why and cannot upload for paid release.
2. **Master Licence Agreement (one per producer).** Covers all future uploads: non-exclusive licence to stream, show trailers/posters for promotion, territories, revenue share, payout minimum (US$500 converted to local currency), takedown rights, the producer's promise that they own the rights, and how the agreement ends.
3. **Signing record (audit trail).** Saved for each acceptance: agreement version, producer ID, typed signature name, date/time (UTC), IP address, device/app, and a fingerprint (hash) of the exact text accepted. Once signed it cannot be edited — only replaced by a new version.
4. **PDF download.** A PDF is generated straight after signing and downloads automatically. It stays available under **Producer → Agreements** and can be emailed to the producer.
5. **New agreement versions.** When BQ SQWAD changes the agreement, producers are asked to accept the new version at their next sign-in before they can upload again. Old signed versions remain downloadable.

### Agreement per movie (at upload)
On the upload page, the producer picks one:
- **Use my Master Licence Agreement** (default), or
- **Add a new agreement for this movie** — fills a Movie Licence Addendum (title, rights holder, territories, licence period, any special terms) or uploads their own signed document, or
- **Review the agreement first** — opens it before continuing.

The chosen agreement is **attached to the movie** and shows as "Agreement" on the movie record. In Zillionaire → Approvals, the reviewer sees and can open the agreement before approving. A movie cannot be approved without a signed agreement attached.

### Already exists
- KYC collects legal name and date of birth (`ProducerKycFlow`).
- Playback is blocked unless the content licence is verified (`content-rights.ts`). The new agreement will feed this check.

---

## 2. Producer pricing

**Decided (D1):** producers do **not** set viewer prices, and they do **not** set their own percentage either. BQ SQWAD keeps one per-minute price per country (already in Zillionaire → Pricing) and Zillionaire alone sets each movie's producer percentage (section 4). Producers can only **see** their percentage and earnings.

---

## 3. Producer earnings — pay from the first view

**Recommendation (owner's preference):** no minimum views before earning. The producer earns their percentage from the **first paid minute watched**.
- Already exists: earnings are credited per paid minute (`producerShareMinor`), so this mainly needs checking that no hidden threshold exists, and that producer analytics show real minutes and earnings.
- The **US$500 payout minimum** stays (converted to local currency). That is the amount needed to **withdraw**, not to start earning. Already set back to $500; Zillionaire → Payouts can change it.

---

## 4. Revenue share percentage — set at approval and while live

- Already exists: Zillionaire can set the producer share % when **approving** a movie (`producerSharePercent`).
- **To add:** change the % on a movie that is **already live**, from Zillionaire → Movies / Approvals. The change applies only to minutes watched **after** the change (past earnings stay as they were). Every change is logged (who, when, old %, new %), and the producer gets a notification plus sees the current % on their dashboard.
- **To add:** a default producer share setting of **50%** (used when none is set on a movie), editable in Zillionaire.
- Producers **cannot** change their percentage. The producer dashboard, the upload page and the agreement all state: "Your share starts at 50%. BQ SQWAD TV may raise or lower it for a movie, for example for promoted or exclusive titles. You will be notified whenever it changes, and a change only affects earnings after it." The agreement uses the same wording.

---

## 5. Trailer becomes required

- Today the trailer is optional. **Change:** a movie cannot be submitted for approval without a trailer (an uploaded trailer file or trailer link).
- Clear message on the upload page: "A trailer is required. It plays on the home screen and in promotions."
- **Decided (D3):** existing live movies without a trailer **stay live**. They are listed in Zillionaire so the team can ask producers to add one. Until then they appear in the promoted card with their poster image instead of a trailer.

---

## 6. Home screen redesign (TV app + website)

### 6a. Large promoted card (top of home)
- A wide card showing a scene image from the movie, movie name, producer name, star rating and a **Play** button.
- Tapping **Play** plays the **trailer** inside the card. A "Watch movie" button opens the full movie.
- **Auto-rotates** (about every 8 seconds, pauses while a trailer plays or when the user interacts):
  1. **Promoted movies** first (paid/selected promotions from Zillionaire → Hero slots / Promotions),
  2. then the **highest-rated** movies.
- On TV: works with the remote (left/right to move, OK to play).
- Normal promoted ads keep working exactly as already configured.

### 6b. Numbered "Top Rated" row (horizontal)
- A horizontal, scrollable row of **numbered** movie cards (1, 2, 3 …) ranked by star rating.
- Each card shows: feature photo (uploaded poster), movie name, producer name, star rating, and a working **Play** button.
- **Decided (D2):** rank by real star ratings, favouring **newer** movies: the newest movies with the highest ratings come first, so a well-rated new release can reach the top instead of old titles holding the spots forever. A movie needs at least 10 ratings to be ranked, so one 5-star vote cannot put it at #1. The promoted card's "highest rated" part uses the same ranking.
- The same horizontal style is also used for rows placed between other sections of the home page.

### 6c. Data source
- Built from published titles and real ratings (`title-stats`, `ratings`). Updates automatically; new movies appear without anyone pressing "refresh".

---

## 7. Search — live suggestions and numbered horizontal results

- **Live suggestions while typing:** after 1–2 letters (e.g. "SPI"), a list drops down with matching movies (e.g. "Spider-Man"), with poster, name and producer.
- **Highlighted letters:** the letters typed are shown highlighted in **blue** inside each suggestion.
- **Always up to date:** suggestions come from the live catalogue. New movies show within about a minute of being published (the search cache is cleared when a movie is published so it is immediate). No manual update needed.
- **Results layout:** results show in the **numbered horizontal style** from 6b, not the old vertical cards.
- Fast: small wait between key presses so it doesn't overload the server; works with the TV remote keyboard.
- Replace the fixed "popular suggestions" pills with real popular searches/trending titles.

---

## 8. Producer Terms and Producer Privacy Policy

- Update the producer terms and producer privacy policy to match the new agreement, earnings and payout rules.
- **Owner instruction: do this after the app is published, not now.** Planned here only; not started until the owner says so.

---

## 9. Zillionaire dashboard — items still not working (from the last review)

Each must be made real or clearly show "not measured / no data yet". Nothing fake.

| # | Page / item | Problem today | Plan |
|---|---|---|---|
| 9.1 | **Announcements** | Empty shell, saves nothing | Save announcements to the database; publish to app/website banner and notifications; schedule start/end; show real sent/seen counts |
| 9.2 | **Status page** | Empty shell | Show real health checks (database, storage, payments, video worker, uploads) with time of last check; optional public status page |
| 9.3 | **Scheduled reports** | Empty shell | Save report schedules; generate real reports (earnings, views, uploads, payouts) on schedule; email them; keep history |
| 9.4 | **Search tuning** | Empty shell, nothing saved | Save rules (boost, pin, hide, synonyms) and make the search in section 7 actually use them |
| 9.5 | Delivery: bandwidth, buffering, CDN locations | Not measured | Collect real playback stats from the players (buffering, start time, errors) and storage/CDN usage; until then shows "Not measured" |
| 9.6 | Live operations: queue size, storage health, worker metrics | Return "not measured" | Read real numbers from the video worker and storage; show last-updated time |
| 9.7 | Home page response time | Only shown when measured | Record real API response times and show the average |
| 9.8 | List totals capped by query limits (shown as "partial") | Totals can be incomplete | Use proper counts so totals are exact |
| 9.9 | Payout minimum | Fixed; needs a live check | After publish, change it once in Zillionaire → Payouts and confirm producers see it in local currency |
| 9.10 | Existing code test failures | One TypeScript error in `src/test/number-input.test.tsx`; some older failing tests | Fix so all checks pass |
| 9.12 | **Collaborations** (Zillionaire) | Empty shell; approve/suspend change nothing; Finance showed two made-up split rows | Load real co-production splits and make approve/suspend save (made-up Finance rows already removed) |
| 9.11 | Live signed-in check | Not yet done | Test every Zillionaire page while signed in as owner and record results in this file |

---

## 10. Phases (order of work)

1. **Phase 1 — Money and rules:** revenue share while live (4), default share, confirm pay-from-first-minute (3), payout minimum live check (9.9), test fixes (9.10).
2. **Phase 2 — Agreement:** KYC-filled Master Licence, click-to-accept signing record, PDF download, per-movie agreement choice, agreement shown in Approvals (1). Trailer required (5).
3. **Phase 3 — Discovery:** promoted rotating card, numbered top-rated rows (6), live search suggestions with blue highlights and numbered results (7), search tuning made real (9.4).
4. **Phase 4 — Dashboard completion:** announcements, status page, scheduled reports, delivery and operations metrics, exact totals, response time (9.1–9.3, 9.5–9.8).
5. **Phase 5 — Full check:** signed-in test of the website and app, every page, record results (9.11).
6. **After publish (owner says when):** producer terms and privacy update (8).

**Database note:** new tables/collections (agreements, signatures, share-change history, announcements, report schedules, search rules) will be added through Lovable, as the project rules require.

---

## 11. Owner decisions (29 Dec 2026)

- **D1 — Pricing and percentage:** BQ SQWAD sets viewer prices. Producers do not set prices or their percentage. Zillionaire sets the percentage.
- **D2 — Top-rated ranking:** newest movies with the highest ratings rank first. A movie needs at least 10 ratings to be ranked (the number can be changed in Zillionaire).
- **D3 — Old movies without a trailer:** stay live.
- **D4 — Licence type:** non-exclusive (planned default; owner can change).
- **D5 — Default producer share:** 50%. Zillionaire can raise or lower it per movie, and producers are told it can change.
- **D6 — Lawyer review:** still open. The agreement text must be reviewed before it goes live.

---

## 12. Progress log

### Phase 1 — Money and rules: DONE (29 Dec 2026)
- Default producer share is now **50%** everywhere (platform settings, pricing page, settings page, channel list, payout calculator). Old 70% labels removed.
- **If a 70% default was already saved** in Zillionaire → Pricing, that saved value still wins: change "Default producer share" to 5000 there.
- Share changes on a live movie (Zillionaire → Movies → set producer share) now notify the producer. The change applies to viewing that starts after it.
- Producers see a read-only "Your revenue share" panel on their dashboard (their % and the notice). They cannot change it.
- Pay from the first paid minute confirmed in code: every billed minute credits the producer; there is no view threshold.
- Finance totals no longer assume 70/30. Producer and platform shares, daily totals, channel breakdown and month-end close now come from the recorded earnings in the ledger. New earnings carry the channel; older ones show as "Older records (channel not recorded)". Cash received from top-ups is reported separately.
- Two made-up collaboration rows removed from Finance.
- Fixed the TypeScript error and the 3 older failing tests; full test suite passes.

### Phase 2 — Agreement and required trailer: DONE (29 Dec 2026)

- **Producer → Agreements** (new page): the Master Licence Agreement is filled in from the producer's approved KYC (person or company). The producer ticks "I agree" and types their verified name to sign; the signed PDF downloads straight away. Each signature records version, time, IP, device and a SHA-256 fingerprint of the exact text. All signed agreements can be downloaded again.
- **Upload page:** an "Agreement (required)" box. The producer uses their master agreement, or signs a new Movie Licence Addendum for that title, or reads the agreement first. Submitting is blocked until one is signed. The agreement is stored on the title.
- **Trailer required:** a title can't be submitted without an uploaded trailer or a trailer link (checked on the page and on the server).
- **Approvals:** reviewers see the attached agreement and can open the PDF. A producer title with no agreement can't be approved. BQ SQWAD's own uploads (Zillionaire → Upload Studio) don't need one.
- **Older titles:** live titles stay live. Producers can attach their master agreement to older titles from the Agreements page. Zillionaire → Movies has new **No trailer** and **No agreement** filters.
- **Still open:** the agreement wording is a draft (version `2026-12-29-draft-1`) and must be checked by a lawyer before launch. A new version can be issued by changing the version number; producers are then asked to sign again.

### Phase 4 — Dashboard completion: DONE in code (29 Dec 2026)

- **Announcements (9.1):** Zillionaire → Announcements now saves to the database. Each announcement has an audience (everyone, viewers, producers, providers), style, start/end dates, optional button, and on/off switch. Live ones show as a closable bar on the website (producers see theirs in the producer studio, providers in the provider console; never on the consoles). "Send to inboxes" puts it in every audience member's notifications, once per announcement. All changes are in the audit log.
- **Status page (9.2):** Zillionaire → Status Page runs real checks each time it opens: database, storage destinations, Paystack, video processing queue and workers, uploads waiting over 6 hours, and home page response time. One result is saved at most every 5 minutes (by the page and by the scheduled job) and 30-day uptime is worked out from those. Incident notes can be opened, updated and marked resolved. Uptime starts from the first saved check; there is no history before this release.
- **Scheduled reports (9.3):** Zillionaire → Scheduled Reports saves schedules (daily / every Monday / 1st of the month, hour in UTC, up to 10 emails). The existing scheduled hook (`/api/public/v1/hooks/reminders-deliver`) sends due reports by Brevo email. Reports: platform summary (accounts, new accounts, payments and amounts, payouts, titles added, response time) or system status. "Send now" sends one straight away.
- **Delivery numbers (9.5):** the website player now reports each viewing (start time, buffering time, watch time, data downloaded, picture height, fatal errors) to `/api/public/v1/streaming/playback-stats`. Delivery shows average start time, rebuffer ratio, error rate, data delivered, average egress, bitrate, picture quality and viewer countries for the last 24 hours. The video host does not expose CDN regions, so viewer countries are shown instead. The TV app is not yet sending these reports; the same endpoint accepts `platform: "android" | "tv"`.
- **Operations numbers (9.6):** `operations/live` now returns the real processing queue (waiting, processing, failed in 24h, oldest wait), active workers from recent check-ins, and storage health.
- **Exact totals (9.7):** new `queryAll` reads every matching record page by page. Analytics overview, the monthly report and the dashboard home counts no longer stop at 5,000 / 1,000 / 100 records. "Partial" / "truncated" now appear only if a list could not be read in full.
- **Response time (9.8):** the home page API records its response times (one saved summary per server per minute). The status page and reports show the 24-hour average, maximum and error rate.
- Tests: new `src/lib/server/phase4.test.ts`; full suite and route checks pass.
- **Needs checking after publish:** the scheduled hook must be running for reports and uptime samples (it already runs for reminders); Brevo key must be set for report emails.
