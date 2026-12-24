import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ButtonAnchor, sanitizeExternalHref } from '../src/components/ui/Button';

describe('Phase 9 client external URL scheme defense-in-depth', () => {
  it('blocks dangerous URI schemes while allowing https, http, mailto, tel, and relative links', () => {
    expect(sanitizeExternalHref('https://maps.google.com/?q=Tuscany')).toBe('https://maps.google.com/?q=Tuscany');
    expect(sanitizeExternalHref('http://127.0.0.1:5173/demo')).toBe('http://127.0.0.1:5173/demo');
    expect(sanitizeExternalHref('mailto:planner@example.test')).toBe('mailto:planner@example.test');
    expect(sanitizeExternalHref('tel:+390577000000')).toBe('tel:+390577000000');
    expect(sanitizeExternalHref('/rsvp')).toBe('/rsvp');
    expect(sanitizeExternalHref('#schedule')).toBe('#schedule');

    expect(sanitizeExternalHref('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeExternalHref('  JAVASCRIPT:alert(1)')).toBeUndefined();
    expect(sanitizeExternalHref('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(sanitizeExternalHref('vbscript:msgbox(1)')).toBeUndefined();
    expect(sanitizeExternalHref('//evil.example/phish')).toBeUndefined();
  });

  it('strips dangerous hrefs on ButtonAnchor while preserving rel="noopener noreferrer" on safe links', () => {
    const { rerender } = render(<ButtonAnchor href="javascript:alert(1)">Unsafe Link</ButtonAnchor>);
    const unsafeEl = screen.getByText('Unsafe Link').closest('a');
    expect(unsafeEl).not.toBeNull();
    expect(unsafeEl?.getAttribute('href')).toBeNull();
    expect(unsafeEl?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(unsafeEl?.getAttribute('target')).toBe('_blank');

    rerender(<ButtonAnchor href="https://registry.example/gift">Safe Link</ButtonAnchor>);
    const safeEl = screen.getByText('Safe Link').closest('a');
    expect(safeEl?.getAttribute('href')).toBe('https://registry.example/gift');
    expect(safeEl?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
