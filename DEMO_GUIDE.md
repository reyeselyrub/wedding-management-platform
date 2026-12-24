# Demo guide

A five-minute script for presenting the project to a client or in a portfolio review. Everything runs in the browser, so no backend is needed.

```bash
npm install && npm run dev
```

Open **http://localhost:5173/demo**. The hub links to everything below.

> All guests, names, emails and phone numbers are fictional. Demo data is stored only in this browser. To reset it, open the **Demo** panel (bottom-left corner) and choose **Reset demo data**.

## 1. The invitation (about 2 minutes)

1. On the hub, click **Sophia & Daniel**. This opens `/invite/demo-sophia`.
2. The envelope appears, addressed to the household. Click **Open invitation**. Point out that nothing autoplays, the video has no sound, and with reduced motion the envelope opens without animation.
3. The **letter** writes itself in. Click **Enter our wedding**.
4. Scroll through the site:
   - **Hero and countdown.** The countdown uses the venue's time zone.
   - **Music.** Press play on the vinyl. The track is an original demo piece, and the credit is in the footer.
   - **Love story.** Photo-booth frames uncover as you scroll.
   - **Ceremony and reception**, with Google Maps and Apple Maps links.
   - **Timeline, dress code** (with the palette disclaimer), **travel, registry, wedding party** and the **FAQ** accordion.
   - **Add to calendar.** Download the `.ics` file or open Google Calendar. Both are generated from the config.
5. Click **RSVP**:
   - Answer for each person in the household. Try **Continue** without answering to show the error summary.
   - Choose meals and add a dietary note, then a song and a message.
   - On **Review**, try to submit without ticking the confirmation box. Then confirm and submit to show the success screen.
   - Return to the RSVP page: the guest can edit the reply until the deadline.

**Other personas to show quickly:**

| Link | What it shows |
| --- | --- |
| `/invite/demo-marcus` | Plus-one allowed. The plus-one name is validated, so "Jane" alone is rejected and a full name is required. |
| `/invite/demo-okafor` | A family with children. The kids' menu is offered only to the children. |
| `/invite/demo-moreau` | Already replied. Shows the summary with an option to edit. |
| `/invite/demo-harriet` | Declined |
| `/invite/demo-expired`, `/invite/demo-revoked`, `/invite/anything` | Friendly error pages |

## 2. The dashboard (about 3 minutes)

1. Go to **/dashboard**. Point out the honest **demo sign-in**: there is no password field, and a banner explains that this is not real authentication. Choose **Owner**.
2. **Overview**: stats, response progress, recent RSVPs, generated tasks (for example "Follow up with 3 households") and the activity feed. Sophia's RSVP from part 1 appears here.
3. **Guest list**: search for "Moreau" and filter by RSVP. Open a guest to see the **response history** built from audit events. Show Edit (including reply and meal), Copy link, and Archive (with confirmation and restore). Press **Add guest** to add a family to one invitation without a spreadsheet; try adding the same name twice to see the duplicate warning.
4. **Import guests**: click **Try a sample file**. Column mapping is guessed automatically. Validation flags an invalid email, a missing name and a duplicate guest. Then review and import.
5. **RSVP tracking** → **Needs follow-up** filter → open a household to see the per-member answers.
6. **Meals**: totals come straight from RSVPs, with a separate dietary list. Under **Menu options**, add, rename, reorder, deactivate or delete options and press **Preview guest view**; the RSVP form uses the same list. Deleting an option guests chose offers "deactivate" or "move guests" instead of losing their choice. **Guest meal selections** lets the team change one guest's meal.
7. **Seating**: the Lemon table is deliberately over capacity, which shows the warning. Move a guest with the selectors and add a table.
8. **Email reminders**: choose "RSVP deadline reminder" and "Not replied" to see the live preview and recipient list. **Send** records a *simulated* entry. The page says clearly that nothing was delivered.
9. **Website editor**: change the hero kicker, click **Preview site**, and the real guest site shows the draft with a preview banner. Go **Back to editor** and **Save & publish**. Bonus: change the wedding date and watch the timeline and countdown follow.
10. **Export data**: download the CSV or the full Excel workbook.
11. **Team & roles**: the permission matrix. Sign out, sign in as **Viewer**, and show that editing controls disappear and pages explain why.

## 3. Presenter tools (Demo panel)

| Control | Use it to show |
| --- | --- |
| Personas | Jump between guest invitations. The envelope replays for each one. |
| Time travel | *Wedding week*, *Wedding day* (the countdown switches to "Today is the day"), *After the wedding*, *After RSVP deadline* (RSVP closes) |
| Reduced motion | Force the reduced-motion experience |
| Slow network | Loading states and skeletons |
| Fail requests | Error states and retry buttons, for example in the dashboard and when submitting an RSVP |
| Reset demo data | Restore the original 40 fictional guests |

## 4. Talking points

- **One source of truth.** Names, dates, venues and deadlines live in `wedding.config.ts`, and the countdown, calendar files, emails and dashboard all read from it.
- **Backend-ready.** The UI talks only to service interfaces. Phase 2 replaces the mock implementations with HTTP ones, and no screen needs to change.
- **Honest demo.** Simulated features are labelled as simulated. Nothing pretends to be secure or to send email.
- **Accessible and calm.** Keyboard support, focus management, reduced motion, and text alongside colour, with motion kept to paper-like reveals.
