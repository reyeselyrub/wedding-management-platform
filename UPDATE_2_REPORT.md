# Update 2 report (site and dashboard)

This round refines the existing site and dashboard. The design system, the envelope animation, the letter, RSVP, seating, exports and every other existing feature are unchanged except where noted below.

**How it was checked.** I checked the site in a real browser at 375, 390, 768, 1024, 1440 and 1920 px: no horizontal scrolling, no console errors, and `npm run build` (type check + production build) passes. I also ran the dashboard flows end to end (sign in as Owner, menu changes, guest meal change, adding a family, duplicate warning, RSVP form). Screenshots are in `update-2-report/screenshots/` in the project files.

**About saving.** The project still runs on the built-in demo data layer. Everything below is saved **in this browser only** (`localStorage`), like the rest of the dashboard. Nothing is written to a server. The new service calls and suggested endpoints are documented in `BACKEND_INTEGRATION.md`, ready for the real backend.

| # | Change | Done | Tested | Asset needed | Backend still needed |
|---|---|---|---|---|---|
| 1 | Editable meal options | Yes | Functionally + visually | No | Yes (demo storage today) |
| 2 | Add guest manually | Yes | Functionally + visually | No | Yes (demo storage today) |
| 3 | Image quality | Yes | Measured + visually | No (one optional) | No |
| 4 | Enter button on the letter, stationery hero, bigger seal | Yes | Visually, all widths | No | No |
| 5 | Botanical divider above Our Story | Yes | Visually | No | No |
| 6 | Where & when: top lace, centred heading | Yes | Visually | No | No |
| 7 | Villa Serafina flower | Yes | Visually | No | No |
| 8 | Lace above Order of the day | Yes | Visually | No | No |
| 9 | Dress code cards in one row | Yes | Visually, all widths | No | No |
| 11 | Lace above Getting here | Yes | Visually | No | No |
| 13 | Parents' portrait frames | Yes | Visually + measured | No | No |
| 14 | Questions & answers last | Yes | Verified order + nav link | No | No |

## A. Dashboard

### 1. Editable meal options
- **Meals → Menu options** (new card above your existing chart): **Add option**, **edit** the name, description, category and "children only", **move up/down** to change the order, **Deactivate / Reactivate**, and **delete**. **Preview guest view** shows the choices exactly as adults and children see them.
- The guest RSVP form reads the same list, in the same order. Deactivated options disappear from it. A guest who had already chosen one keeps it, and it stays valid if they edit their reply.
- **Deleting an option guests have chosen** shows a warning with the number of guests and two choices: *Deactivate it (recommended)*, or *Move these guests to another option, then delete*. Moves are written to each household's history. Nothing is lost by accident.
- **Statistics are not editable.** They are still calculated from RSVPs. They now count by option id, so renaming an option keeps its count. Your **By menu option** chart is unchanged; a deactivated option still chosen by guests shows a small "Hidden from guests" tag.
- **Guest meal selections** (new table at the bottom of Meals): search or filter attending guests (e.g. "Missing a meal") and change one guest's meal and dietary note. The **Edit** dialog on the guest list now also has *Reply and meal* (RSVP status, meal, dietary).
- Permissions follow the existing roles: menu changes need *Edit website*; guest meal changes need *Manage RSVPs*.
- Files: `src/domain/meals.ts`, `src/services/mock/mockMealService.ts`, `src/services/contracts.ts` (`MealService`), `src/dashboard/meals/*`, `src/dashboard/pages/MealsPage.tsx`, `src/sections/rsvp/RsvpFlow.tsx`, `src/services/mock/{queries,mockRsvpService}.ts`.

### 2. Add guest manually
- **+ Add guest** sits next to *Import spreadsheet* on the guest list (and on the empty state). It opens a form that uses the existing guest and household records.
- Only **first and last name** are required. Optional: email, phone, adult/child, RSVP status, meal (once attending), dietary restrictions and private notes. For the invitation, choose **New invitation** (a household name, an optional greeting, its own invitation link) or **Add to an existing invitation**. You can also allow a plus-one.
- **Add another person to this invitation** adds more people to the same invitation, e.g. a couple and their children. Each keeps their own RSVP and meal. The last name is pre-filled from the first person.
- **Duplicates:** before saving, names and emails are checked against your list (ignoring capital letters). Likely duplicates are highlighted with who they match. You can correct them or choose **Add anyway**.
- New guests follow the same rules as imported ones (household seats, invitation link with status "Not sent", audit history). They appear straight away in the list, search, filters, Overview stats and meal counts. Import is unchanged.
- Files: `src/dashboard/guests/*`, `src/dashboard/pages/GuestsPage.tsx`, `src/services/mock/mockGuestService.ts` (`createGuests`, `updateGuestResponse`).

### 3. Image quality
I measured every photograph's real resolution against its displayed size at 1×, 2× (Retina laptop) and 3× (phone).
- **Found:** the invitation flat-lay photo (now the homepage hero) was shown at about **70 % of the sharpness a Retina screen needs**, and only 89 % on a 1920 px monitor. It is a landscape photo cropped into a near-square print, and the browser was told to load a file sized for the print, not for the cropped photo. **Fixed:** I added a sharper 2400 px version made from your original (2752 × 1536) and corrected the size hint. It is now at 105 % or better everywhere.
- The **ivy façade** behind the letter was enlarged more than its resolution allows on tall phone screens. It now loads the full-resolution file on phones and large screens. A very light blur (as it already had on desktop) hides the remaining enlargement and reads as soft depth of field behind the paper.
- All other photos (story, dress code, wedding party, villa, wax seal, photo-booth) are at 100 % or better on 2× screens. None are stretched or distorted, and no photo was replaced or shrunk.
- **Optional, not required:** for a perfectly crisp letter backdrop on phones, a portrait-orientation photo of the ivy façade would help: `ivy-facade-portrait.jpg`, at least **1800 × 3200 px (9:16)**, for the background behind the letter on phones. Using it would need a small code change.

## B. Invitation and homepage

### 4. New sequence
1. **Envelope:** unchanged.
2. **Personalised letter:** unchanged composition. **Enter our wedding** now sits centred just beneath the letter and photo card, in the same burgundy, with a fine ivory keyline so it stands out on the dark ivy without covering anything. On short laptop screens (≤ 880 px tall) the stationery scales down slightly, so letter and button fit on one screen (checked at 1024 × 768 and 1366 × 768). On phones the button follows the photo card.
3. **Homepage:** the garden photograph hero is replaced by the **editorial stationery composition** (flat-lay with photo strip, letter, dried flowers and seal; ivory card with names, date, time, venue, tulip and wax seal). It is the official hero (`#top`). It has no Enter button, and the "Enter" scene was removed from the letter, so guests no longer pass through it twice. The navigation bar now reads in ink over the light paper and keeps all its links.
- **Wax seal:** your PNG, at its own proportions with its transparency and shadow, now **~168 px on desktop (was 96 px)**, about 120–135 px on phones and tablets. It is served from the 480 px file, so it stays sharp.
- **Responsive:** desktop shows print and card side by side. Tablet shows them offset and overlapping. Phones stack the print above the card, so names, date and venue are fully readable. Nothing is cropped or stretched.
- The garden photo files remain in the project (unused) in case you want them elsewhere.
- Files: `src/sections/site/Hero.tsx` + CSS, `src/sections/envelope/InvitationLetter.tsx` + CSS, `src/pages/GuestSitePage.tsx` (preloads the new hero), `src/sections/site/SiteHeader.*`.

## C. Botanicals and lace

### 5. Divider above Our Story
The same tulip-leaf drawing now belongs to the Our Story section. It is centred horizontally and sits at the midpoint between the striped music section and the "Our story" label, with equal space above and below.

### 6. Where & when
- A matching **lace border along the top** of the beige panel: the same lace, colour and scale as the bottom border, full width. Its fans reach outward over the lighter section, mirroring the bottom one, like a lace-trimmed card.
- The stamp, title and description are one centred group with **equal space above and below**. This is set by padding on the group, with no offsets on individual items, so it holds at every width.
- Lace edges now fit a whole number of lace fans across the screen, so there is never a half fan at either edge.

### 7. Villa Serafina flower
The thin grey rose line drawing is replaced by the **curved tulip stem from your approved collection** (the same one on the invitation letter). It stands at the photo's lower-left corner, mostly on the light linen, so it is always legible. Its colours are unchanged.

### 8. Order of the day
Lace at the exact line where the darker Where & when background meets the lighter Order of the day. The schedule itself is unchanged.

### 11. Getting here
Lace at the transition from the lighter Dress code section into the parchment Getting here section. Stamp, hotels and travel info are unchanged. Lace was added only at the three places named in the PDF (items 6, 8 and 11).

## D–G

### 9. Dress code
- **Wide screens (≥ 1200 px):** text and palette on the left, then **Soft florals | Summer tailoring | Evening layers** in one row (cards about 220 px wide, larger than before).
- **Tablet and small desktop:** text above (list and palette side by side), the three cards in one row below.
- **Phones:** two cards side by side and the third centred beneath at the same size. The five palette swatches now fit on one line.
- Same card style, photo proportions (4:5), borders and typography.

### 13. Parents' portraits
- The two ovals of each couple are now **identical in size, aligned, and separated by a small gap** (about 6–11 px depending on screen). They never overlap.
- **Cause of the empty space under Lucia's and Margaret's photos:** the first frame was being stretched to match the lower, offset second frame. With both frames aligned, every photo fills its oval completely (cover-cropped, natural proportions, faces centred).
- Labels now read **Parents of the Bride** / **Parents of the Groom**, centred under each pair. Saved demo data is updated automatically, so your browser shows the new wording without a reset. On phones each couple stays together and the two couples stack.

### 14. Questions & answers
FAQ is now the last section, right before the footer (after "Add it to your calendar / contact"). The order of all other sections is unchanged. The **FAQ** link in the navigation still jumps to it, and the accordion is untouched.

## Small related changes
- Website editor: the "Hero kicker" field is marked as not shown, because the new hero card uses the host line. "Parents of the Bride/Groom" were added to the role list.
- `BACKEND_INTEGRATION.md`, `ARCHITECTURE.md` and `DEMO_GUIDE.md` describe the new features and endpoints.

## Needs a real backend (Phase 2)
Meal options, manually added guests and team edits to replies are saved in this browser only, like all dashboard data today. The endpoints to build are listed in `BACKEND_INTEGRATION.md` §3: `POST /guests`, `PATCH /guests/:id/response`, and `/meal-options` (CRUD, order). A `meal_options` table is added to the suggested schema.
