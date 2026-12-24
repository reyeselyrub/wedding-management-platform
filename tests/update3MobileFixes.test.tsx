import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { weddingConfig } from '@/config/wedding.config';
import { MotionProvider } from '@/context/MotionContext';
import { ToastProvider } from '@/context/ToastContext';
import { WeddingProvider } from '@/context/WeddingContext';
import { DataTable, type Column } from '@/dashboard/components/DataTable';
import RsvpPage from '@/pages/RsvpPage';
import { ContactCalendar } from '@/sections/site/ContactCalendar';
import { Hero } from '@/sections/site/Hero';
import { SiteHeader } from '@/sections/site/SiteHeader';
import { weddingService } from '@/services';
import { buildIcs, detectCalendarPlatform, googleCalendarUrl, weddingCalendarEvent } from '@/utils/calendar';

if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal ??= function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function close() {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

if (typeof globalThis.IntersectionObserver === 'undefined') {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
    readonly root = null;
    readonly rootMargin = '';
    readonly thresholds = [];
  } as unknown as typeof IntersectionObserver;
}

const originalUserAgent = navigator.userAgent;
const originalMaxTouchPoints = navigator.maxTouchPoints;

function setMockPlatform(userAgent: string, maxTouchPoints = 0) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
}

beforeEach(() => {
  vi.spyOn(weddingService, 'getWedding').mockResolvedValue(weddingConfig);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setMockPlatform(originalUserAgent, originalMaxTouchPoints);
  sessionStorage.clear();
});

describe('Update 3 mobile & navigation fixes', () => {
  it('removes the SCROLL text and indicator from Hero', async () => {
    render(
      <MotionProvider>
        <WeddingProvider fallback={<div>Loading…</div>}>
          <Hero />
        </WeddingProvider>
      </MotionProvider>,
    );

    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /scroll/i })).toBeNull();
    expect(screen.queryByText(/^scroll$/i)).toBeNull();
  });

  it('detects iOS, iPadOS, Android, and desktop calendar platforms accurately', () => {
    expect(detectCalendarPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 })).toBe('ios');
    expect(detectCalendarPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 })).toBe('ios');
    expect(detectCalendarPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', maxTouchPoints: 5 })).toBe('android');
    expect(detectCalendarPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 })).toBe('desktop');
    expect(detectCalendarPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0 })).toBe('desktop');
  });

  it('preserves wedding date, time, time zone, location, title, and description across calendar outputs', () => {
    const event = weddingCalendarEvent(weddingConfig, 'https://example.com/invite');
    expect(event.timeZone).toBe('Europe/Rome');
    expect(event.title).toContain('Alexander');
    expect(event.location).toContain('Villa Serafina');
    expect(event.description).toContain('Dress code: Garden Formal.');

    const gUrl = new URL(googleCalendarUrl(event));
    expect(gUrl.searchParams.get('ctz')).toBe('Europe/Rome');
    expect(gUrl.searchParams.get('text')).toBe(event.title);
    expect(gUrl.searchParams.get('location')).toBe(event.location);
    expect(gUrl.searchParams.get('details')).toContain('Dress code: Garden Formal.');

    const ics = buildIcs(event, Date.UTC(2026, 11, 1));
    expect(ics).toContain('X-WR-TIMEZONE:Europe/Rome');
    expect(ics).toContain('DTSTART:20270612T133000Z');
    expect(ics).toContain('DTEND:20270612T210000Z');
    expect(ics).toContain('SUMMARY:Alexander & Isabelle — Wedding');
    expect(ics).toContain('LOCATION:Villa Serafina\\,');
  });

  it('prioritizes native Add to Calendar on mobile (iOS & Android) and preserves desktop buttons', async () => {
    setMockPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5);
    render(
      <MotionProvider>
        <ToastProvider>
          <WeddingProvider fallback={<div>Loading…</div>}>
            <ContactCalendar />
          </WeddingProvider>
        </ToastProvider>
      </MotionProvider>,
    );
    expect(await screen.findByRole('button', { name: /^Add to Calendar$/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Google Calendar \(web\)/i })).toBeTruthy();
    cleanup();

    setMockPlatform('Mozilla/5.0 (Linux; Android 15; Pixel 9)', 5);
    render(
      <MotionProvider>
        <ToastProvider>
          <WeddingProvider fallback={<div>Loading…</div>}>
            <ContactCalendar />
          </WeddingProvider>
        </ToastProvider>
      </MotionProvider>,
    );
    expect(await screen.findByRole('button', { name: /^Add to Calendar$/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Google Calendar \(web\)/i })).toBeTruthy();
    cleanup();

    setMockPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0);
    render(
      <MotionProvider>
        <ToastProvider>
          <WeddingProvider fallback={<div>Loading…</div>}>
            <ContactCalendar />
          </WeddingProvider>
        </ToastProvider>
      </MotionProvider>,
    );
    expect(await screen.findByRole('link', { name: /^Google Calendar/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Apple \/ Outlook \(\.ics\)/i })).toBeTruthy();
  });

  it('sorts DataTable alphabetically A–Z and Z–A with accent and case insensitivity', () => {
    type Row = { id: string; firstName: string; lastName: string };
    const sampleRows: Row[] = [
      { id: '1', firstName: 'Ngozi', lastName: 'Achebe' },
      { id: '2', firstName: 'Inês', lastName: 'Duarte' },
      { id: '3', firstName: 'alice', lastName: 'Zimmer' },
      { id: '4', firstName: 'Daniel', lastName: 'Bennett' },
      { id: '5', firstName: 'Élodie', lastName: 'Moreau' },
    ];
    const columns: Column<Row>[] = [
      {
        key: 'name',
        header: 'Guest',
        rowHeader: true,
        sortValue: (r) => `${r.firstName} ${r.lastName}`,
        render: (r) => `${r.firstName} ${r.lastName}`,
      },
    ];

    render(<DataTable caption="Guest list" rows={sampleRows} columns={columns} getRowId={(r) => r.id} initialSort={{ key: 'name', dir: 'asc' }} />);

    const readOrder = () => screen.getAllByRole('rowheader').map((el) => el.textContent);
    expect(readOrder()).toEqual(['alice Zimmer', 'Daniel Bennett', 'Élodie Moreau', 'Inês Duarte', 'Ngozi Achebe']);
    expect(screen.getByRole('columnheader', { name: /Guest/i }).getAttribute('aria-sort')).toBe('ascending');

    fireEvent.click(screen.getByRole('button', { name: /Guest/i }));
    expect(readOrder()).toEqual(['Ngozi Achebe', 'Inês Duarte', 'Élodie Moreau', 'Daniel Bennett', 'alice Zimmer']);
    expect(screen.getByRole('columnheader', { name: /Guest/i }).getAttribute('aria-sort')).toBe('descending');
  });

  it('makes the top-right wedding monogram logo on RsvpPage a keyboard-accessible homepage link that skips replaying the envelope', async () => {
    let capturedState: unknown = null;
    function HomeProbe() {
      const loc = useLocation();
      capturedState = loc.state;
      return <h1>Home Arrived</h1>;
    }

    render(
      <MotionProvider>
        <WeddingProvider fallback={<div>Loading…</div>}>
          <MemoryRouter initialEntries={['/rsvp']}>
            <Routes>
              <Route path="/rsvp" element={<RsvpPage />} />
              <Route path="/" element={<HomeProbe />} />
              <Route path="/invite" element={<HomeProbe />} />
            </Routes>
          </MemoryRouter>
        </WeddingProvider>
      </MotionProvider>,
    );

    const logoLink = await screen.findByRole('link', { name: /return to wedding homepage/i });
    fireEvent.click(logoLink);

    expect(await screen.findByRole('heading', { name: 'Home Arrived' })).toBeTruthy();
    expect(capturedState).toEqual({ skipEnvelope: true });
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
  });

  it('renders Reopen Invitation in SiteHeader desktop nav and mobile drawer, closes the drawer, and invokes onReplay', async () => {
    const onReplay = vi.fn();

    render(
      <MotionProvider>
        <WeddingProvider fallback={<div>Loading…</div>}>
          <MemoryRouter>
            <SiteHeader rsvpHref="/rsvp" onReplay={onReplay} />
          </MemoryRouter>
        </WeddingProvider>
      </MotionProvider>,
    );

    const desktopReopen = await screen.findByRole('button', { name: 'Reopen Invitation' });
    fireEvent.click(desktopReopen);
    expect(onReplay).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.hasAttribute('open')).toBe(true);

    const reopenButtons = screen.getAllByRole('button', { name: 'Reopen Invitation' });
    const drawerReopen = reopenButtons.find((btn) => dialog.contains(btn));
    expect(drawerReopen).toBeTruthy();
    fireEvent.click(drawerReopen!);

    await waitFor(() => {
      expect(onReplay).toHaveBeenCalledTimes(2);
      expect(dialog.hasAttribute('open')).toBe(false);
    });
  });
});
