import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HealthScoreBreakdown } from '../src/components/charts/HealthScoreChart.tsx';
import { LandingPage } from '../src/pages/LandingPage.tsx';

describe('Frontend Rendering Tests', () => {
  it('renders NightWatch AI Landing Page with required hero copy', () => {
    const html = renderToStaticMarkup(
      createElement(LandingPage, {
        onGetStarted: () => {},
        onSignIn: () => {},
      }),
    );

    expect(html).toContain('Your AI Engineering Team Never Sleeps.');
    expect(html).toContain(
      'NightWatch AI continuously monitors, investigates and maintains your software repositories while keeping every change transparent and under your control.',
    );
    expect(html).toContain('Zero auto-merge policy');
  });

  it('renders Insufficient data when health score has not been computed', () => {
    const html = renderToStaticMarkup(
      createElement(HealthScoreBreakdown, {
        report: {
          status: 'insufficient_data',
          overallScore: null,
          previousScore: null,
          delta: null,
          deltaReasons: ['No completed scan'],
          components: [],
        },
      }),
    );

    expect(html).toContain('Insufficient data');
  });
});
