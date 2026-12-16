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

async function jouerMultijoueur(browser, nombreJoueurs, verifierCinquiemeRefuse = false) {
  const contextes = [];
  const pages = [];
  const nombreContextes = nombreJoueurs + (verifierCinquiemeRefuse ? 1 : 0);
  for (let i = 0; i < nombreContextes; i++) {
    const contexte = await browser.newContext({ locale: 'fr-FR' });
    contextes.push(contexte);
    pages.push(await contexte.newPage());
  }
  const joueurs = pages.slice(0, nombreJoueurs);
  const hote = joueurs[0];
  try {
    await hote.goto('/');
    await hote.locator('#name-create').fill('Joueur1');
    await hote.locator('#btn-create').click();
    await expect(hote.locator('#screen-lobby')).toBeVisible();
    const code = (await hote.locator('#lobby-code').innerText()).trim();
    expect(code).toMatch(/^[A-Z0-9]{4,8}$/);

    for (let i = 1; i < nombreJoueurs; i++) {
      const page = joueurs[i];
      await page.goto('/');
      await page.locator('#name-join').fill(`Joueur${i + 1}`);
      await page.locator('#code-join').fill(code);
      await page.locator('#btn-join').click();
      await expect(page.locator('#screen-lobby')).toBeVisible({ timeout: 30000 });
    }
    await expect(hote.locator('#lobby-count')).toHaveText(String(nombreJoueurs), { timeout: 30000 });

    if (verifierCinquiemeRefuse) {
      const cinquieme = pages[nombreJoueurs];
      await cinquieme.goto('/');
      await cinquieme.locator('#name-join').fill('Joueur5');
      await cinquieme.locator('#code-join').fill(code);
      await cinquieme.locator('#btn-join').click();
      await expect(cinquieme.locator('body')).toContainText('Ce salon est plein (4 joueurs max).', { timeout: 30000 });
      await expect(hote.locator('#lobby-count')).toHaveText('4');
    }

    await choisirChip(hote, '#set-rounds', '3 manches');
    await choisirChip(hote, '#set-duration', '8 s').catch(() => choisirChip(hote, '#set-duration', '8'));
    await hote.locator('#btn-start').click();
    for (const page of joueurs) {
      await expect(page.locator('#screen-game')).toBeVisible({ timeout: 30000 });
      await expect(page.locator('#answer-input')).toBeVisible();
    }

    const dernierInvite = joueurs[joueurs.length - 1];
    await dernierInvite.locator('#answer-input').fill('tentative-secrete-xyz');
    await dernierInvite.locator('#btn-answer').click();
    await hote.waitForTimeout(1500);
    for (const page of joueurs.slice(0, -1)) {
      await expect(page.locator('body')).not.toContainText('tentative-secrete-xyz');
    }

    for (let manche = 0; manche < 3; manche++) {
      await hote.waitForTimeout(11000);
      for (const page of joueurs) {
        const deconnecte = await page.getByText(/déconnecté|connexion perdue/i).count();
        expect(deconnecte, 'aucun joueur déconnecté').toBe(0);
      }
    }
    for (const page of joueurs) {
      await expect(page.locator('#screen-podium')).toBeVisible({ timeout: 40000 });
    }
  } finally {
    for (const contexte of contextes) await contexte.close();
  }
}

test('multijoueur 3 joueurs, réponses masquées', async ({ browser }) => {
  test.setTimeout(240000);
  await jouerMultijoueur(browser, 3);
});

test('multijoueur 4 joueurs, 5e refusé, réponses masquées', async ({ browser }) => {
  test.setTimeout(300000);
  await jouerMultijoueur(browser, 4, true);
});
