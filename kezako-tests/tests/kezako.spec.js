const { test, expect } = require('@playwright/test');

async function choisirChip(page, conteneur, texte) {
  const zone = page.locator(conteneur);
  await zone.locator('button').first().click();
  await zone.getByText(texte, { exact: true }).last().click();
}

async function lancerSolo(page, pseudo) {
  await page.goto('/');
  await page.locator('#name-create').fill(pseudo);
  await page.locator('#btn-solo').click();
  await expect(page.locator('#screen-lobby')).toBeVisible();
  await choisirChip(page, '#set-rounds', '3 manches');
  await choisirChip(page, '#set-duration', '8 s').catch(() => choisirChip(page, '#set-duration', '8'));
  await page.locator('#btn-start').click();
  await expect(page.locator('#screen-game')).toBeVisible();
  await expect(page.locator('#answer-input')).toBeVisible();
}

test('accueil et pages légales', async ({ page }) => {
  const erreurs = [];
  page.on('pageerror', e => erreurs.push(String(e)));
  await page.goto('/');
  await expect(page).toHaveTitle(/Kézako/i);
  await expect(page.locator('#btn-create')).toBeVisible();
  await expect(page.locator('#btn-join')).toBeVisible();
  await page.getByText('Confidentialité', { exact: true }).first().click();
  await expect(page.locator('#screen-legal')).toBeVisible();
  await expect(page.locator('#screen-legal')).toContainText(/Compteurs de parties/i);
  expect(erreurs).toEqual([]);
});

test('compteur et en-têtes de sécurité', async ({ request }) => {
  const stats = await request.get('/api/stats');
  expect(stats.ok()).toBeTruthy();
  const data = await stats.json();
  expect(data.ok).toBe(true);
  expect(data.totals).toHaveProperty('start_solo');
  expect(data.totals).toHaveProperty('start_multi');
  const home = await request.get('/');
  const headers = home.headers();
  expect(headers['content-security-policy']).toBeTruthy();
  expect(headers['x-content-type-options']).toContain('nosniff');
  expect(headers['referrer-policy']).toBeTruthy();
  expect(headers['permissions-policy']).toBeTruthy();
});

test('solo 3 manches jusqu au podium', async ({ page }) => {
  test.setTimeout(180000);
  await lancerSolo(page, 'Joueur1');
  for (let manche = 0; manche < 3; manche++) {
    await expect(page.locator('#g-prompt')).toBeVisible();
    const images = page.locator('#g-visual img');
    if (await images.count()) {
      const ok = await images.first().evaluate(img => img.complete && img.naturalWidth > 0).catch(() => false);
      expect(ok, 'photo de manche chargée').toBeTruthy();
    }
    await page.locator('#answer-input').fill('reponse-test');
    await page.locator('#btn-answer').click();
    await page.waitForTimeout(9500);
  }
  await expect(page.locator('#screen-podium')).toBeVisible({ timeout: 30000 });
});

test('mobile sans scroll pour répondre', async ({ browser }) => {
  const contexte = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'fr-FR' });
  const page = await contexte.newPage();
  await lancerSolo(page, 'Joueur2');
  const boite = await page.locator('#answer-input').boundingBox();
  const bouton = await page.locator('#btn-answer').boundingBox();
  expect(boite).not.toBeNull();
  expect(bouton).not.toBeNull();
  expect(boite.y + boite.height).toBeLessThanOrEqual(844);
  expect(bouton.y + bouton.height).toBeLessThanOrEqual(844);
  const debordement = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(debordement).toBeLessThanOrEqual(1);
  await contexte.close();
});

test('multijoueur 3 joueurs, réponses masquées', async ({ browser }) => {
  test.setTimeout(240000);
  const contextes = [];
  const pages = [];
  for (let i = 0; i < 3; i++) {
    const contexte = await browser.newContext({ locale: 'fr-FR' });
    contextes.push(contexte);
    pages.push(await contexte.newPage());
  }
  const [hote, invite1, invite2] = pages;
  await hote.goto('/');
  await hote.locator('#name-create').fill('Joueur1');
  await hote.locator('#btn-create').click();
  await expect(hote.locator('#screen-lobby')).toBeVisible();
  const code = (await hote.locator('#lobby-code').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4,8}$/);
  for (const [page, pseudo] of [[invite1, 'Joueur2'], [invite2, 'Joueur3']]) {
    await page.goto('/');
    await page.locator('#name-join').fill(pseudo);
    await page.locator('#code-join').fill(code);
    await page.locator('#btn-join').click();
    await expect(page.locator('#screen-lobby')).toBeVisible({ timeout: 30000 });
  }
  await expect(hote.locator('#lobby-count')).toHaveText('3', { timeout: 30000 });
  await choisirChip(hote, '#set-rounds', '3 manches');
  await choisirChip(hote, '#set-duration', '8 s').catch(() => choisirChip(hote, '#set-duration', '8'));
  await hote.locator('#btn-start').click();
  for (const page of pages) {
    await expect(page.locator('#screen-game')).toBeVisible({ timeout: 30000 });
    await expect(page.locator('#answer-input')).toBeVisible();
  }
  await invite2.locator('#answer-input').fill('tentative-secrete-xyz');
  await invite2.locator('#btn-answer').click();
  await hote.waitForTimeout(1500);
  await expect(hote.locator('body')).not.toContainText('tentative-secrete-xyz');
  await expect(invite1.locator('body')).not.toContainText('tentative-secrete-xyz');
  for (let manche = 0; manche < 3; manche++) {
    await hote.waitForTimeout(11000);
    for (const page of pages) {
      const deconnecte = await page.getByText(/déconnecté|connexion perdue/i).count();
      expect(deconnecte, 'aucun joueur déconnecté').toBe(0);
    }
  }
  for (const page of pages) {
    await expect(page.locator('#screen-podium')).toBeVisible({ timeout: 40000 });
  }
  for (const contexte of contextes) await contexte.close();
});
