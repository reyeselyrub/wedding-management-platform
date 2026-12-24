import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponsiveImage } from '@/components/media/ResponsiveImage';

const originalIO = globalThis.IntersectionObserver;

afterEach(() => {
  cleanup();
  globalThis.IntersectionObserver = originalIO;
  vi.restoreAllMocks();
});

describe('ResponsiveImage seamless loading & decode-aware transitions', () => {
  it('renders priority images eagerly with sync decoding and transitions to loaded on load', () => {
    render(<ResponsiveImage mediaKey="invitationFlatlay" sizes="1100px" priority alt="Flatlay" />);
    const img = screen.getByRole('img', { name: 'Flatlay' }) as HTMLImageElement;

    expect(img.getAttribute('loading')).toBe('eager');
    expect(img.getAttribute('decoding')).toBe('sync');
    expect(img.getAttribute('fetchpriority')).toBe('high');
    expect(img.getAttribute('data-loaded')).toBe('false');

    fireEvent.load(img);
    expect(img.getAttribute('data-loaded')).toBe('true');
  });

  it('prefetches below-the-fold images ahead of viewport and reveals only after decode()', async () => {
    let ioCallback: IntersectionObserverCallback | null = null;
    let capturedOptions: IntersectionObserverInit | undefined;
    const disconnect = vi.fn();

    globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
        ioCallback = cb;
        capturedOptions = opts;
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
      takeRecords() {
        return [];
      }
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds = [];
    } as unknown as typeof IntersectionObserver;

    let resolveDecode!: () => void;
    const decodeMock = vi.fn(() => new Promise<void>((res) => (resolveDecode = res)));

    render(<ResponsiveImage mediaKey="storyKiss" sizes="22rem" alt="Lisbon" />);
    const img = screen.getByRole('img', { name: 'Lisbon' }) as HTMLImageElement;
    Object.defineProperty(img, 'decode', { value: decodeMock, configurable: true });

    expect(img.getAttribute('loading')).toBe('lazy');
    expect(capturedOptions?.rootMargin).toBe('800px 0px 800px 0px');

    act(() => {
      ioCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });

    expect(disconnect).toHaveBeenCalled();
    expect(img.getAttribute('loading')).toBe('eager');
    expect(img.getAttribute('data-loaded')).toBe('false');

    fireEvent.load(img);
    expect(decodeMock).toHaveBeenCalledTimes(1);
    // Still waiting for decode before fading in.
    expect(img.getAttribute('data-loaded')).toBe('false');

    await act(async () => {
      resolveDecode();
    });

    await waitFor(() => {
      expect(img.getAttribute('data-loaded')).toBe('true');
    });
  });

  it('never leaves an image stuck hidden if decode() rejects', async () => {
    render(<ResponsiveImage mediaKey="storyWalk" sizes="22rem" alt="Porto" />);
    const img = screen.getByRole('img', { name: 'Porto' }) as HTMLImageElement;
    Object.defineProperty(img, 'decode', { value: vi.fn(() => Promise.reject(new Error('decode failed'))), configurable: true });

    fireEvent.load(img);
    await waitFor(() => {
      expect(img.getAttribute('data-loaded')).toBe('true');
    });
  });

  it('renders cached images (complete && naturalWidth > 0) instantly with data-instant', () => {
    const origComplete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');
    const origNatWidth = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalWidth');
    Object.defineProperty(HTMLImageElement.prototype, 'complete', { get: () => true, configurable: true });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { get: () => 800, configurable: true });

    try {
      render(<ResponsiveImage mediaKey="storyVilla" sizes="22rem" alt="Siena" />);
      const img = screen.getByRole('img', { name: 'Siena' });
      expect(img.getAttribute('data-loaded')).toBe('true');
      expect(img.getAttribute('data-instant')).toBe('true');
    } finally {
      if (origComplete) Object.defineProperty(HTMLImageElement.prototype, 'complete', origComplete);
      if (origNatWidth) Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', origNatWidth);
    }
  });

  it('falls back to ImagePlaceholder on image load error', () => {
    render(<ResponsiveImage mediaKey="storyKiss" sizes="22rem" alt="Lisbon" placeholderLabel="Fallback label" />);
    const img = screen.getByRole('img', { name: 'Lisbon' });
    fireEvent.error(img);
    expect(screen.getByText('Fallback label')).toBeTruthy();
  });
});
