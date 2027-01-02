import { expect, test } from '@playwright/test';
import { ensureStreamer, toggleTheme } from './helpers';

test.describe('accessibility smoke checks', () => {
  test('skip link, landmarks and headings are present', async ({ page }) => {
    await page.goto('/#/');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Hauptnavigation' })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Zum Inhalt springen' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
  });

  test('streamer table exposes a caption and column headers', async ({ page, request }) => {
    await ensureStreamer(request);
    await page.goto('/#/streamers');
    const table = page.getByRole('table', { name: /Streamer-Liste/ });
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Streamer' })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Aktionen' })).toBeVisible();
  });

  test('settings inputs have accessible names', async ({ page }) => {
    await page.goto('/#/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Einstellungen' })).toBeVisible();
    const unlabeled = await page
      .locator('input:not([type="hidden"]), select, textarea')
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => (node as HTMLElement).offsetParent !== null)
          .filter((node) => {
            const element = node as HTMLInputElement;
            return (
              element.labels?.length === 0 &&
              !element.getAttribute('aria-label') &&
              !element.getAttribute('aria-labelledby') &&
              !element.getAttribute('title')
            );
          })
          .map((node) => (node as HTMLElement).outerHTML.slice(0, 160)),
      );
    expect(unlabeled).toEqual([]);
  });

  test('live menu shows stream control and closes with Escape', async ({ page, request }) => {
    await ensureStreamer(request);
    await page.goto('/#/');
    const trigger = page.getByRole('button', { name: /Live-Steuerung öffnen/ });
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const dialog = page.getByRole('dialog', { name: 'Live-Steuerung' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Aktiver Stream' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Live-Streamer' })).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'Streamer verwalten' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('theme toggle switches between dark and light', async ({ page }) => {
    await page.goto('/#/');
    const initial = await page.evaluate(() => document.documentElement.dataset.theme ?? 'dark');
    await toggleTheme(page);
    const next = await page.evaluate(() => document.documentElement.dataset.theme ?? 'dark');
    expect(next).not.toBe(initial);
    await expectNoOverflow(page);
  });

  test('overlay studio exposes accessible inspector panel and preview controls', async ({
    page,
  }) => {
    await page.goto('/#/overlays');
    const heading = page.getByRole('heading', { level: 2, name: 'Ebenen-Inspector' });
    await expect(heading).toBeVisible();
    await expect(heading).toHaveAttribute('id', 'studio-tab-layers');

    const panel = page.getByRole('tabpanel');
    await expect(panel).toHaveAttribute('id', 'studio-panel-layers');
    await expect(panel).toHaveAttribute('aria-labelledby', 'studio-tab-layers');

    await expect(page.getByLabel('Vorschau-Seitenverhältnis')).toBeVisible();
  });

  test('Orion statistics can be added, customized and rendered with sample data', async ({
    page,
  }) => {
    await page.goto('/#/overlays');
    const preview = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/overlays/studio.png') &&
        response.request().postData()?.includes('orion_stats') === true,
    );
    await page.getByRole('button', { name: '+ Orion-Statistik', exact: true }).click();
    await expect(page.locator('#layer-kind')).toHaveValue('orion_stats');
    await expect(page.locator('#layer-visible-when')).toHaveValue('live');
    const layoutSelect = page.locator('#layer-orion-layout');
    if (!(await layoutSelect.isVisible())) {
      await page.getByText('Widget-Einstellungen', { exact: true }).click();
    }
    await expect(layoutSelect).toBeVisible();
    await expect(layoutSelect).toHaveValue('grid');
    const response = await preview;
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('image/png');

    const rowPreview = page.waitForResponse(
      (res) =>
        res.url().endsWith('/api/overlays/studio.png') &&
        res.request().postData()?.includes('"orion_layout":"row"') === true,
    );
    await layoutSelect.selectOption('row');
    expect((await rowPreview).ok()).toBe(true);
    await expectNoOverflow(page);
  });

  test('unsaved changes guard prompts only when dirty on route leave and modal close', async ({
    page,
  }) => {
    await page.goto('/#/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Einstellungen' })).toBeVisible();

    // Clean state: beforeunload is not prevented and navigation does not prompt.
    const cleanPrevented = await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(cleanPrevented).toBe(false);

    await page.getByRole('navigation', { name: 'System & Technik: Unterseiten' }).getByRole('link', { name: 'Logs & Diagnose' }).click();
    await expect(page).toHaveURL(/#\/logs$/);
    await expect(page.getByRole('dialog', { name: 'Ungespeicherte Änderungen' })).toHaveCount(0);

    // Dirty state on /settings: beforeunload is prevented and route change opens dialog.
    const settingsLoaded = page.waitForResponse(
      (response) => response.url().endsWith('/api/settings') && response.request().method() === 'GET',
    );
    await page.goto('/#/settings');
    await settingsLoaded;
    const stallInput = page.locator('#watchdog-stall');
    await expect(stallInput).toBeVisible();
    const originalStall = await stallInput.inputValue();
    const dirtyStall = `${originalStall === '45' ? '50' : '45'}`;
    await stallInput.fill(dirtyStall);
    // Wait for the dirty watcher to register the beforeunload guard.
    await expect(page.getByText('Ungespeicherte Änderungen').first()).toBeVisible();

    const dirtyPrevented = await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(dirtyPrevented).toBe(true);

    await page.getByRole('navigation', { name: 'System & Technik: Unterseiten' }).getByRole('link', { name: 'Logs & Diagnose' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ungespeicherte Änderungen' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Bleiben' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(stallInput).toHaveValue(dirtyStall);

    await page.getByRole('navigation', { name: 'System & Technik: Unterseiten' }).getByRole('link', { name: 'Logs & Diagnose' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Verwerfen' }).click();
    await expect(page).toHaveURL(/#\/logs$/);

    // Dirty state on /overlays also guards route navigation.
    await page.goto('/#/overlays');
    await expect(page.getByRole('heading', { level: 1, name: 'Overlay-Studio' })).toBeVisible();
    // Add a Pro Chat layer to mark /overlays dirty on both desktop and mobile.
    await page.getByRole('button', { name: '+ Chat', exact: true }).click();
    await expect(page.locator('#layer-name')).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Sendung & Studio: Unterseiten' })
      .getByRole('link', { name: 'YouTube & Auto-Live' })
      .click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Verwerfen' }).click();
    await expect(page).toHaveURL(/#\/youtube$/);

    // Dirty playlist editor modal prompts on close.
    await page.goto('/#/playlists');
    await page.getByRole('button', { name: 'Neue Playlist' }).click();
    const playlistModal = page.getByRole('dialog', { name: 'Neue Playlist' });
    await expect(playlistModal).toBeVisible();
    await playlistModal.locator('#playlist-name').fill('Entwurf-Playlist');
    await playlistModal.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Bleiben' }).click();
    await expect(playlistModal).toBeVisible();
    await playlistModal.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Verwerfen' }).click();
    await expect(playlistModal).toHaveCount(0);
  });

  test('settings sections can be saved independently without overwriting other cards', async ({
    page,
  }) => {
    await page.goto('/#/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Einstellungen' })).toBeVisible();

    const stallInput = page.locator('#watchdog-stall');
    const refreshInput = page.locator('#refresh-interval');
    const originalStall = await stallInput.inputValue();
    const nextStall = originalStall === '35' ? '40' : '35';
    const originalRefresh = await refreshInput.inputValue();
    const unsavedRefresh = originalRefresh === '45' ? '50' : '45';

    await stallInput.fill(nextStall);
    await refreshInput.fill(unsavedRefresh);

    const watchdogCard = page.locator('#settings-watchdog');
    const refreshCard = page.locator('#settings-refresh');
    await expect(watchdogCard.getByText('Ungespeichert')).toBeVisible();
    await expect(refreshCard.getByText('Ungespeichert')).toBeVisible();

    const putRequestPromise = page.waitForRequest(
      (req) => req.url().endsWith('/api/settings') && req.method() === 'PUT',
    );
    await watchdogCard.getByRole('button', { name: 'Watchdog speichern' }).click();
    const putRequest = await putRequestPromise;
    // The watchdog card also owns the sink read/write timeout, so both
    // sections travel in one request.
    expect(Object.keys(putRequest.postDataJSON() as Record<string, unknown>).sort()).toEqual([
      'sink',
      'watchdog',
    ]);
    await expect(page.getByText('Bereich „Watchdog“ gespeichert.').first()).toBeVisible();

    // Watchdog is clean again; Auto-Refresh still keeps its unsaved edit.
    await expect(watchdogCard.getByText('Ungespeichert')).toHaveCount(0);
    await expect(refreshCard.getByText('Ungespeichert')).toBeVisible();
    await expect(refreshInput).toHaveValue(unsavedRefresh);

    // Discard the unsaved edit and verify persisted state from server.
    await page.getByRole('button', { name: 'Zurücksetzen' }).click();
    await expect(stallInput).toHaveValue(nextStall);
    await expect(refreshInput).toHaveValue(originalRefresh);
    await expectNoOverflow(page);
  });

  test('diagnostics page renders versions, ports, storage and confirmed actions', async ({
    page,
  }) => {
    await page.goto('/#/diagnostics');
    await expect(page.getByRole('heading', { level: 1, name: 'Logs & Diagnose' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Laufzeit & Versionen' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Ports & Stream-Status' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Speicherbelegung' })).toBeVisible();

    await page.getByRole('button', { name: 'Sink neu starten' }).click();
    const confirm = page.getByRole('dialog', { name: 'Sink neu starten' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(confirm).toHaveCount(0);
    await expectNoOverflow(page);
  });

  test('logs view switches between server, streamer and audit views and supports export', async ({
    page,
  }) => {
    await page.goto('/#/logs');
    await expect(page.getByRole('heading', { level: 1, name: 'Logs & Diagnose' })).toBeVisible();
    const modeTabs = page.getByRole('tablist', { name: 'Log-Ansicht' });
    await expect(modeTabs.getByRole('tab', { name: 'Server-Logs' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('button', { name: '.log' })).toBeVisible();
    await expect(page.getByRole('button', { name: '.json' })).toBeVisible();

    await modeTabs.getByRole('tab', { name: 'Streamer-Logs' }).click();
    await expect(page.locator('#log-streamer')).toBeVisible();

    await modeTabs.getByRole('tab', { name: 'Audit-Log' }).click();
    await expect(page.locator('#audit-actor')).toBeVisible();
    await expect(page.locator('#audit-action')).toBeVisible();
    await expectNoOverflow(page);
  });

  test('playlist editor manages channels as a keyboard-reorderable list with duplicate badges', async ({
    page,
  }) => {
    await page.goto('/#/playlists');
    await page.getByRole('button', { name: 'Neue Playlist' }).click();
    const modal = page.getByRole('dialog', { name: 'Neue Playlist' });
    await expect(modal).toBeVisible();

    const input = modal.locator('#playlist-channel-input');
    await input.fill('first_handle');
    await modal.getByRole('button', { name: 'Hinzufügen' }).click();
    await input.fill('second_handle');
    await modal.getByRole('button', { name: 'Hinzufügen' }).click();
    await input.fill('first_handle');
    await modal.getByRole('button', { name: 'Hinzufügen' }).click();

    const list = modal.getByRole('list', { name: 'Playlist-Reihenfolge' });
    await expect(list.locator('li')).toHaveCount(3);
    await expect(list.getByText('Duplikat')).toHaveCount(1);

    await list.getByRole('button', { name: 'second_handle nach oben' }).click();
    await expect(list.locator('li').first()).toContainText('second_handle');
  });

  test('stream deck customizes action order and persists per device', async ({ page }) => {
    await page.goto('/#/deck');
    await page.getByRole('button', { name: 'Anpassen' }).click();
    await expect(page.getByRole('region', { name: 'Aktionen anpassen' })).toBeVisible();

    await page.getByRole('button', { name: 'Stop nach oben' }).click();
    await page.reload();
    const firstAction = page.locator('.deck-actions .deck-btn').first();
    await expect(firstAction).toContainText('Stop');
  });
});

async function expectNoOverflow(page: import('@playwright/test').Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

test('dashboard banner sends screen commands and the timer can be opened and closed', async ({ page }) => {
  const commands: string[] = [];
  await page.route('**/api/screens/**', async (route) => {
    commands.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/#/');
  const monitor = page.getByRole('region', { name: 'Director Monitor Bus' });
  const banner = monitor.getByRole('status').filter({ hasText: 'OFF AIR' });
  await banner.getByRole('button', { name: 'Pausenscreen', exact: true }).click();
  await expect.poll(() => commands).toEqual(['POST /api/screens/pause/start']);
  const timer = monitor.getByRole('button', { name: 'TIMER AUS', exact: true });
  await timer.click();
  await expect(monitor.locator('.wb-cd-form')).toBeVisible();
  await timer.click();
  await expect(monitor.locator('.wb-cd-form')).toBeHidden();
});

test('AUTOLIVE timestamp block can be added, moved, disabled and removed', async ({ page }) => {
  await page.route('**/api/youtube/status', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), connected: true } });
  });
  await page.goto('/#/youtube');
  await page.getByText('Auto-Live & Baukasten', { exact: true }).click();
  const add = page.getByRole('button', { name: '+ Zeitstempel' });
  await add.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await add.click();
  const toggle = page.getByRole('checkbox', { name: 'Zeitstempel aktivieren' });
  const block = page.locator('.desc-module-card').filter({ has: toggle });
  const preview = page.locator('.preview-desc');
  await expect(toggle).toBeChecked();
  await expect(block).toContainText('Die Sperrzeit beträgt 120 Sekunden');
  await expect(add).toHaveCount(0);
  await expect(preview).toContainText('1:03:17 Bob (@bob)');
  await block.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await block.getByRole('button', { name: 'Nach oben' }).click();
  await expect(preview).toHaveText(/00:00 Streamstart[\s\S]*#tiktoklive/);
  await block.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await toggle.uncheck();
  await expect(preview).not.toContainText('00:00 Streamstart');
  await block.getByRole('button', { name: 'Block entfernen' }).click();
  await expect(add).toBeVisible();
});
