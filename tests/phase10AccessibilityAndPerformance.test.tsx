import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { weddingConfig } from '@/config/wedding.config';
import { weddingService } from '@/services';
import { Dialog } from '../src/components/ui/Dialog';
import { MotionProvider } from '../src/context/MotionContext';
import { WeddingProvider } from '../src/context/WeddingContext';
import { EnvelopeIntro } from '../src/sections/envelope/EnvelopeIntro';
import { InvitationLetter } from '../src/sections/envelope/InvitationLetter';
import { MusicPlayer } from '../src/sections/site/MusicPlayer';

// jsdom stubs for native browser APIs used by Dialog, MotionProvider, and Reveal.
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

beforeEach(() => {
  vi.spyOn(weddingService, 'getWedding').mockResolvedValue(weddingConfig);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open Modal
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Guest Details">
        <p>Modal content</p>
      </Dialog>
    </div>
  );
}

describe('Phase 10 accessibility, reduced-motion, and lazy-media regressions', () => {
  it('restores keyboard focus to the triggering button when Dialog closes', async () => {
    render(<DialogHarness />);
    const trigger = screen.getByRole('button', { name: 'Open Modal' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const closeBtn = await screen.findByRole('button', { name: 'Close dialog' });
    closeBtn.focus();
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.click(closeBtn);
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('defers EnvelopeIntro 1 MB video preload until user intent and hides redundant pointer overlay from assistive tech', async () => {
    const onIntent = vi.fn();
    const onOpened = vi.fn();

    render(
      <MotionProvider>
        <WeddingProvider fallback={<div>Loading…</div>}>
          <EnvelopeIntro ready onOpened={onOpened} onIntent={onIntent} />
        </WeddingProvider>
      </MotionProvider>,
    );

    const openBtn = await screen.findByRole('button', { name: /open invitation/i });
    const video = document.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.getAttribute('preload')).toBe('none');

    // Only one accessible "Open Invitation" button (the full-envelope pointer hit overlay is aria-hidden)
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);

    fireEvent.focus(openBtn);
    expect(onIntent).toHaveBeenCalledTimes(1);
    expect(video?.getAttribute('preload')).toBe('auto');
  });

  it('opens EnvelopeIntro immediately under prefers-reduced-motion and renders a non-empty h1 on InvitationLetter', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
    const onOpened = vi.fn();

    try {
      render(
        <MotionProvider>
          <WeddingProvider fallback={<div>Loading…</div>}>
            <EnvelopeIntro ready onOpened={onOpened} />
          </WeddingProvider>
        </MotionProvider>,
      );

      const openBtn = await screen.findByRole('button', { name: /open invitation/i });
      expect(document.querySelector('video')).toBeNull();
      fireEvent.click(openBtn);
      expect(onOpened).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = origMatchMedia;
      cleanup();
    }

    render(
      <MotionProvider>
        <WeddingProvider fallback={<div>Loading…</div>}>
          <InvitationLetter invitation={null} onEnter={() => {}} leaving={false} />
        </WeddingProvider>
      </MotionProvider>,
    );

    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1.textContent?.trim().length).toBeGreaterThan(0);
  });

  it('does not instantiate Audio or download music on initial MusicPlayer render until Play is pressed', async () => {
    const audioInstances: number[] = [];
    class MockAudio {
      preload = '';
      loop = false;
      volume = 1;
      muted = false;
      src = '';
      constructor() {
        audioInstances.push(1);
      }
      addEventListener() {}
      play() {
        return Promise.resolve();
      }
      pause() {}
    }
    vi.stubGlobal('Audio', MockAudio);

    try {
      render(
        <MotionProvider>
          <WeddingProvider fallback={<div>Loading…</div>}>
            <MusicPlayer />
          </WeddingProvider>
        </MotionProvider>,
      );

      const playBtn = await screen.findByRole('button', { name: /^Play$/i });
      expect(playBtn.getAttribute('aria-pressed')).toBe('false');
      expect(audioInstances).toHaveLength(0);

      fireEvent.click(playBtn);
      expect(audioInstances).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
