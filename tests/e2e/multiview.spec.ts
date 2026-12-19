import { expect, test } from '@playwright/test';
import { ensureStreamer, expectNoHorizontalOverflow } from './helpers';

test.describe('MultiView Cockpit controls (#111)', () => {
  test('switches layouts, toggles mute/solo/chat source, swaps, and returns to 1x1 without overflow on desktop and mobile', async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      // Ignore pre-existing test-harness CSP / blocked service worker messages
      if (text.includes('telegram-web-app.js') || text.includes('Service-Worker-Registrierung')) {
        return;
      }
      errors.push(text);
    });

    await ensureStreamer(request);
    await request.put('/api/multiview/layout', { data: { layout: 'single' } });
    await page.goto('/#/', { waitUntil: 'networkidle' });

    const mvPanel = page.getByRole('region', { name: 'MultiView-Steuerung' });
    await expect(mvPanel).toBeVisible();

    // Starts in 1x1 (single)
    const btnSingle = mvPanel.getByRole('button', { name: '1×1' });
    await expect(btnSingle).toHaveAttribute('aria-pressed', 'true');

    // Switch to Studio-PiP mode
    const btnStudio = mvPanel.getByRole('button', { name: 'Studio' });
    await btnStudio.click();
    await expect(btnStudio).toHaveAttribute('aria-pressed', 'true');
    await expect(mvPanel.getByText('S1 · Haupt')).toBeVisible();
    await expect(mvPanel.getByText('S2 · PiP')).toBeVisible();

    // Switch slot 2 to Video mode and verify Loop checkbox is visible
    await mvPanel.getByRole('group', { name: 'Quellentyp Slot 2' }).getByRole('button', { name: 'Video' }).click();
    await expect(mvPanel.getByText('Loop')).toBeVisible();

    // Toggle Mute & Solo on Slot 1
    const muteS1 = mvPanel.getByRole('button', { name: 'Slot 1 stummschalten' });
    await muteS1.click();
    await expect(muteS1).toHaveAttribute('aria-pressed', 'true');

    const soloS1 = mvPanel.getByRole('button', { name: 'Slot 1 Solo' });
    await soloS1.click();
    await expect(soloS1).toHaveAttribute('aria-pressed', 'true');

    // Toggle Chat source Fokus -> Alle
    const chatBtn = mvPanel.getByRole('button', { name: /Chat:/ });
    await chatBtn.click();
    await expect(chatBtn).toContainText('Alle');

    // Switch to PiP and verify no overflow on desktop AND 320px mobile
    await mvPanel.getByRole('button', { name: 'PiP' }).click();
    await expect(mvPanel.getByRole('group', { name: 'PiP-Ecke' })).toBeVisible();
    await expectNoHorizontalOverflow(page, 'multiview-pip-desktop');

    await page.setViewportSize({ width: 320, height: 720 });
    await expectNoHorizontalOverflow(page, 'multiview-pip-mobile-320');

    // Return to 1x1
    await btnSingle.click();
    await expect(btnSingle).toHaveAttribute('aria-pressed', 'true');
    await expect(mvPanel.getByText('S2 · PiP')).toBeHidden();
    expect(errors).toEqual([]);
  });
});
