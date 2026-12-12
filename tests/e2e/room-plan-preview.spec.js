import { expect, test } from '@playwright/test';

async function mountBookings(page, language) {
  await page.route('**/preview-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main>',
  }));
  await page.goto('/preview-fixture');
  await page.evaluate(async (lang) => {
    const { roomPlanPreview } = await import('/src/manager/room-plan-preview.js');
    const { setLanguage } = await import('/src/core/i18n.js');
    const { button } = await import('/src/core/ui.js');
    setLanguage(lang);
    const host = document.querySelector('main');
    const preview = roomPlanPreview({ openRequest: id => { host.dataset.opened = id; } });
    host.append(preview.node);
    for (const [id, title] of [['a', 'Morning'], ['b', 'Evening']]) {
      const control = button(title);
      preview.bind(control, {
        id, details: { title }, status: 'Confirmed', internalParticipants: 3, externalParticipants: 2,
        startsAt: '2026-01-05T08:00:00Z', endsAt: '2026-01-05T09:00:00Z',
      }, { name: 'Room A' }, 'Europe/Berlin');
      host.append(control);
    }
  }, language);
}

for (const language of ['de', 'en']) {
  test(`CO-311: dismissal preserves the next booking activation in ${language}`, async ({ page, isMobile }) => {
    await mountBookings(page, language);
    const first = page.getByRole('button', { name: 'Morning' });
    const second = page.getByRole('button', { name: 'Evening' });
    const preview = page.locator('#managerRoomPlanPreview');
    const heading = preview.getByRole('heading');
    const point = await second.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(heading).toBeFocused();
    if (!isMobile) {
      await second.hover();
      await expect(heading).toHaveText('Morning');
      await page.mouse.move(point.x, point.y);
      expect(await second.evaluate((node, p) => node === document.elementFromPoint(p.x, p.y), point)).toBe(false);
    }
    await page.keyboard.press('Escape');
    // Let the browser hit-test the newly exposed booking under a stationary mouse.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute('aria-expanded', 'false');
    await expect(preview).toBeHidden();
    expect(await second.evaluate((node, p) => node === document.elementFromPoint(p.x, p.y), point)).toBe(true);
    if (isMobile) {
      await second.tap();
    } else {
      await page.mouse.down();
      await page.mouse.move(point.x + 1, point.y);
      await expect(preview).toBeHidden();
      await expect(second).toHaveAttribute('aria-expanded', 'false');
      await page.mouse.up();
    }
    await expect(heading).toHaveText('Evening');
    await expect(heading).toBeFocused();
    await expect(second).toHaveAttribute('aria-expanded', 'true');
    await preview.getByRole('button', { name: language === 'de' ? 'Anfrage öffnen' : 'Open request' }).click();
    await expect(page.getByRole('main')).toHaveAttribute('data-opened', 'b');
    await preview.getByRole('button', { name: language === 'de' ? 'Vorschau schließen' : 'Close preview' }).click();
    await expect(preview).toBeHidden();
    await expect(second).toBeFocused();
    if (!isMobile) {
      await first.hover();
      await expect(heading).toHaveText('Morning');
      await expect(second).toBeFocused();
    }
  });
}
