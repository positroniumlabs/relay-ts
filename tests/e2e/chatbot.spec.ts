import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow } from './helpers';

test('chatbot panels and shop editing work across viewport sizes', async ({ page }) => {
  await page.route('**/api/soundboard', route => route.fulfill({
    json: { sounds: [{ id: 'bell', name: 'Glocke' }] },
  }));
  await page.route('**/api/chatbot/settings', async route => {
    const settings = route.request().postDataJSON();
    const status = await (await page.request.get('/api/chatbot/status')).json();
    await route.fulfill({ json: { settings, status: { ...status, settings } } });
  });
  await page.route('**/api/chatbot/leaderboard?*', route => route.fulfill({
    json: { items: [{ channel_id: 'UC1234567890123456789012', display_name: 'Test', points: 100, wins: 3, losses: 2 }] },
  }));
  await page.goto('/#/chatbot');
  const nav = page.getByRole('navigation', { name: 'Chatbot-Bereiche' });
  for (const name of ['Übersicht', 'Punkte', 'Spiele', 'Befehle', 'Wünsche', 'Einstellungen', 'Shop']) {
    await nav.getByRole('button', { name }).click();
    if (name === 'Punkte') await expect(page.getByText('Auswählen', { exact: true }).filter({ visible: true })).toBeVisible();
    await expectNoHorizontalOverflow(page, name);
  }
  const shop = page.locator('.chatbot-view .shop');
  const dialog = shop.getByRole('dialog');
  await shop.getByText('Artikel hinzufügen', { exact: false }).click();
  await dialog.getByLabel('Artikelname').fill('Klingeln');
  await dialog.getByLabel('Kürzel').fill('Bell');
  await dialog.getByLabel('Belohnung').selectOption('bell');
  await expectNoHorizontalOverflow(page, 'Artikel');
  await dialog.getByText('Übernehmen').click();
  await shop.getByText('Duplizieren').click();
  await dialog.getByLabel('Artikelname').fill('BELL');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Artikelname').fill('Gong');
  await dialog.getByText('Übernehmen').click();
  await shop.getByRole('button', { name: 'Gong nach oben' }).click();
  await shop.getByLabel('Artikel suchen').fill('kling');
  await expect(shop.getByRole('listitem')).toHaveCount(1);
  await shop.getByText('Bearbeiten').click();
  await dialog.getByLabel('Preis').fill('250');
  await dialog.getByText('Übernehmen').click();
  await expectNoHorizontalOverflow(page, 'Shop mit Artikeln');
  await nav.getByText('Spiele').click();
  await nav.getByText('Shop').click();
  const saved = page.waitForRequest('**/api/chatbot/settings');
  await page.locator('.save-bar').getByText('Speichern').click();
  expect((await saved).postDataJSON().community.shop).toMatchObject([
    { name: 'Gong', price: 100 }, { name: 'Klingeln', price: 250, alias: 'bell' },
  ]);
  await expect(page.locator('.save-bar')).toHaveCount(0);
  page.on('dialog', prompt => prompt.accept());
  await shop.getByText('Entfernen').first().click();
  await expect(shop.getByRole('listitem')).toHaveCount(1);
  await page.locator('.save-bar').getByText('Verwerfen').click();
  await expect(shop.getByRole('listitem')).toHaveCount(2);
});

test('moderation can refund a pending streamer wish', async ({ page }) => {
  let open = true;
  const wish = { id: 'wish-id', handle: 'test.name', displayName: '@Gast', amount: 125, createdAt: Date.now() };
  await page.route('**/api/chatbot/status', async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), wishes: open ? [wish] : [] } });
  });
  await page.route('**/api/chatbot/wishes/wish-id', async route => {
    expect(route.request().postDataJSON()).toEqual({ decision: 'reject' });
    open = false;
    await route.fulfill({ json: { wishes: [] } });
  });
  await page.goto('/#/chatbot');
  await page.getByRole('button', { name: 'Wünsche' }).click();
  await expect(page.getByRole('link', { name: '@test.name' })).toHaveAttribute('href', 'https://www.tiktok.com/@test.name/live');
  await expectNoHorizontalOverflow(page, 'Offener Wunsch');
  await page.getByRole('button', { name: 'Ablehnen & erstatten' }).click();
  await expect(page.getByText('Keine offenen Wünsche.')).toBeVisible();
});
