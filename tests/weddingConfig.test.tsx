import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Monogram } from '@/components/ornaments/Monogram';
import { weddingConfig } from '@/config/wedding.config';
import { WeddingProvider } from '@/context/WeddingContext';
import { RsvpFlow } from '@/sections/rsvp/RsvpFlow';
import { weddingService } from '@/services';
import type { InvitationContext, Wedding } from '@/types';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function buildCustomWedding(): Wedding {
  const custom = structuredClone(weddingConfig);
  custom.id = 'wedding-clara-matteo';
  custom.couple = {
    partnerOne: { firstName: 'Clara', lastName: 'Moretti' },
    partnerTwo: { firstName: 'Matteo', lastName: 'Conti' },
    monogram: ['C', 'M'],
  };
  return custom;
}

describe('Wedding configuration & non-hardcoded business logic', () => {
  it('RsvpFlow renders dynamic couple names from WeddingContext instead of hardcoded names', async () => {
    const customWedding = buildCustomWedding();
    vi.spyOn(weddingService, 'getWedding').mockResolvedValue(customWedding);

    const invitation: InvitationContext = {
      invitationId: 'inv-1',
      household: { id: 'hh-1', salutation: 'Elena', seatsAllocated: 1, plusOneAllowed: false },
      members: [{ guestId: 'g-1', firstName: 'Elena', lastName: 'Rossi', ageGroup: 'adult' }],
      rsvp: null,
      rsvpOpen: true,
      canEdit: true,
    };

    render(
      <WeddingProvider fallback={<div>Loading</div>}>
        <RsvpFlow token="tok-1" invitation={invitation} onSubmitted={vi.fn()} />
      </WeddingProvider>,
    );

    // Step 1: Decline so flow advances directly to the Extras ("Notes") step
    fireEvent.click(await screen.findByLabelText(/Regretfully declines/i));
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    // Step 2 (extras): Label must use Clara & Matteo, never hardcoded Alexander & Isabelle
    expect(await screen.findByLabelText(/A message for Clara & Matteo/i)).toBeTruthy();
    expect(screen.queryByLabelText(/Alexander & Isabelle/i)).toBeNull();
  });

  it('Monogram preserves engraved SVG paths for Alexander & Isabelle and renders dynamic initials for other couples', async () => {
    vi.spyOn(weddingService, 'getWedding').mockResolvedValueOnce(structuredClone(weddingConfig));
    const { container: aiContainer } = render(
      <WeddingProvider fallback={<div>Loading</div>}>
        <Monogram title="A & I" />
      </WeddingProvider>,
    );
    expect(await screen.findByRole('img', { name: 'A & I' })).toBeTruthy();
    expect(aiContainer.querySelectorAll('text').length).toBe(0);

    cleanup();

    vi.spyOn(weddingService, 'getWedding').mockResolvedValueOnce(buildCustomWedding());
    const { container: cmContainer } = render(
      <WeddingProvider fallback={<div>Loading</div>}>
        <Monogram title="C & M" />
      </WeddingProvider>,
    );
    expect(await screen.findByRole('img', { name: 'C & M' })).toBeTruthy();
    const texts = [...cmContainer.querySelectorAll('text')].map((el) => el.textContent);
    expect(texts).toEqual(['C', 'M']);
  });

  it('fictional portfolio wedding configuration preserves Alexander & Isabelle with fictional contacts only', () => {
    expect(weddingConfig.couple.partnerOne.firstName).toBe('Alexander');
    expect(weddingConfig.couple.partnerTwo.firstName).toBe('Isabelle');
    expect(weddingConfig.contact.email).toMatch(/@example\.com$/);
    for (const h of weddingConfig.accommodations) {
      expect(h.bookingUrl).toMatch(/^https:\/\/example\.com\//);
    }
    for (const r of weddingConfig.registry) {
      expect(r.url).toMatch(/^https:\/\/example\.com\//);
    }
  });
});
