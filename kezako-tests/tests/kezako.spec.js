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

/* Etat visible d'une page : ecran courant, fenetre de connexion ou
   d'echec, message d'erreur accueil, compteur du salon. Le test
   multijoueur s'en sert pour echouer vite avec le vrai message affiche,
   au lieu d'attendre un timeout muet sur un ecran masque. */
async function etatVisible(page) {
  return page.evaluate(() => {
    const vis = id => {
      const e = document.getElementById(id);
      return !!e && !e.classList.contains('hidden');
    };
    const txt = id => {
      const e = document.getElementById(id);
      return e ? e.textContent.trim().replace(/\s+/g, ' ').slice(0, 200) : '';
    };
    const boutons = Array.from(document.querySelectorAll('#overlay-actions button'))
      .map(b => b.textContent.trim());
    return {
      lobby: vis('screen-lobby'),
      home: vis('screen-home'),
      game: vis('screen-game'),
      podium: vis('screen-podium'),
      overlay: vis('overlay'),
      overlayTitre: txt('overlay-title'),
      overlayTexte: txt('overlay-text'),
      overlayBoutons: boutons,
      homeError: vis('home-error') ? txt('home-error') : (document.body.innerText.match(/Ce salon est plein[^\n]*/)?.[0] || ''),
      lobbyCount: txt('lobby-count'),
      lobbyPlayers: txt('lobby-players'),
    };
  }).catch(e => ({ erreurLecture: String(e).slice(0, 160) }));
}

function messageEchec(etat) {
  if (!etat) return '';
  if (etat.homeError) return etat.homeError;
  if (etat.overlay && etat.overlayBoutons && etat.overlayBoutons.some(b => /réessayer/i.test(b))) {
    return `${etat.overlayTitre} ${etat.overlayTexte}`.trim();
  }
  return '';
}

/* Attend l'issue d'une arrivee : lobby visible, ou echec visible
   (message accueil ou fenetre avec bouton Reessayer). Le jeu fait
   jusqu'a 3 tentatives internes de 10 s : budget 45 s, mais un echec
   affiche termine l'attente tout de suite. */
async function attendreArrivee(page, timeoutMs = 45000) {
  const debut = Date.now();
  let dernier = null;
  while (Date.now() - debut < timeoutMs) {
    const etat = await etatVisible(page);
    dernier = etat;
    if (etat.lobby) return { ok: true, ms: Date.now() - debut, etat };
    const message = messageEchec(etat);
    if (message) return { ok: false, ms: Date.now() - debut, etat, message };
    await page.waitForTimeout(250);
  }
  return { ok: false, ms: Date.now() - debut, etat: dernier, message: 'aucune issue visible avant le delai du test' };
}

/* Apres chaque arrivee, l'hote doit compter le nouveau joueur avant
   qu'on enchaîne : arrivees vraiment sequentielles, et preuve que
   l'enregistrement cote hote a eu lieu, pas seulement le welcome. */
async function attendreCompteurHote(hote, attendu, pseudo) {
  const debut = Date.now();
  let dernier = null;
  while (Date.now() - debut < 20000) {
    const etat = await etatVisible(hote);
    dernier = etat;
    if (etat.lobbyCount === String(attendu)) return etat;
    await hote.waitForTimeout(250);
  }
  throw new Error(
    `hote a ${dernier && dernier.lobbyCount} joueur(s) apres l'arrivee de ${pseudo}, ` +
    `${attendu} attendus, joueurs vus par l'hote : ${dernier && dernier.lobbyPlayers}`);
}

async function nouveauJoueur(browser, contextes, pseudo, erreurs) {
  /* Contexte cree au moment de l'arrivee, pas tous d'avance : moins de
     renderers inactifs sur la machine de test pendant les arrivees.
     Animations reduites : le test vise le multijoueur, pas le rendu. */
  const contexte = await browser.newContext({ locale: 'fr-FR', reducedMotion: 'reduce' });
  contextes.push(contexte);
  const page = await contexte.newPage();
  page.on('pageerror', e => erreurs.push(`${pseudo} pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', m => {
    if (m.type() === 'error') erreurs.push(`${pseudo} console: ${m.text().slice(0, 200)}`);
  });
  return page;
}

/* Arrivee d'un invite, avec un seul retry propre si le jeu affiche un
   echec : on clique Reessayer comme un joueur, ou on resoumet le
   formulaire. Le retry est journalise, et un second echec fait echouer
   le test avec les deux messages visibles captures. */
async function arriverInvite(browser, contextes, hote, code, pseudo, compteurAttendu, erreurs) {
  const page = await nouveauJoueur(browser, contextes, pseudo, erreurs);
  await page.goto('/');
  await page.locator('#name-join').fill(pseudo);
  await page.locator('#code-join').fill(code);
  await page.locator('#btn-join').click();
  let issue = await attendreArrivee(page);
  if (!issue.ok) {
    console.log(`[arrivee] ${pseudo} echec visible en ${issue.ms} ms : ${issue.message}, retry propre`);
    /* Petite pause avant de resoumettre : laisser l'hote traiter la
       fermeture de la tentative fantome, sinon le retry se heurte au
       meme pseudo encore marque connecte chez l'hote. */
    await page.waitForTimeout(2000);
    const boutonRetry = page.locator('#overlay-actions button').filter({ hasText: /réessayer/i }).first();
    if (await boutonRetry.isVisible().catch(() => false)) {
      await boutonRetry.click();
    } else {
      await page.locator('#name-join').fill(pseudo);
      await page.locator('#code-join').fill(code);
      await page.locator('#btn-join').click();
    }
    const premiere = issue.message;
    issue = await attendreArrivee(page);
    if (!issue.ok) {
      const etatHote = await etatVisible(hote);
      throw new Error(
        `${pseudo} n'arrive pas dans le salon. Premier echec visible : ${premiere}. ` +
        `Apres retry : ${issue.message}. Hote : ${etatHote.lobbyCount} joueur(s), ` +
        `${etatHote.lobbyPlayers}. Erreurs navigateur : ${erreurs.join(' | ') || 'aucune'}`);
    }
    console.log(`[arrivee] ${pseudo} arrive apres retry en ${issue.ms} ms`);
  } else {
    console.log(`[arrivee] ${pseudo} arrive en ${issue.ms} ms`);
  }
  await attendreCompteurHote(hote, compteurAttendu, pseudo);
  return page;
}

async function jouerMultijoueur(browser, nombreJoueurs, verifierRefusAuDela = false) {
  const contextes = [];
  const erreurs = [];
  const joueurs = [];
  try {
    const hote = await nouveauJoueur(browser, contextes, 'Joueur1', erreurs);
    joueurs.push(hote);
    await hote.goto('/');
    await hote.locator('#name-create').fill('Joueur1');
    await hote.locator('#btn-create').click();
    const issueHote = await attendreArrivee(hote, 40000);
    if (!issueHote.ok) {
      throw new Error(`creation du salon en echec visible : ${issueHote.message}. ` +
        `Erreurs navigateur : ${erreurs.join(' | ') || 'aucune'}`);
    }
    const code = (await hote.locator('#lobby-code').innerText()).trim();
    expect(code).toMatch(/^[A-Z0-9]{4,8}$/);
    await attendreCompteurHote(hote, 1, 'Joueur1');

    for (let i = 1; i < nombreJoueurs; i++) {
      joueurs.push(await arriverInvite(
        browser, contextes, hote, code, `Joueur${i + 1}`, i + 1, erreurs));
    }

    if (verifierRefusAuDela) {
      const pseudoRefuse = `Joueur${nombreJoueurs + 1}`;
      const refuse = await nouveauJoueur(browser, contextes, pseudoRefuse, erreurs);
      await refuse.goto('/');
      await refuse.locator('#name-join').fill(pseudoRefuse);
      await refuse.locator('#code-join').fill(code);
      await refuse.locator('#btn-join').click();
      const issueRefus = await attendreArrivee(refuse);
      if (issueRefus.ok) {
        throw new Error(`le joueur ${nombreJoueurs + 1} est entre dans un salon de ${nombreJoueurs}`);
      }
      expect(issueRefus.message, 'message salon plein visible pour le joueur refuse')
        .toContain(`Ce salon est plein (${nombreJoueurs} joueurs max).`);
      await attendreCompteurHote(hote, nombreJoueurs, `${pseudoRefuse} refuse`);
    }

    await choisirChip(hote, '#set-rounds', '3 manches');
    await choisirChip(hote, '#set-duration', '8 s').catch(() => choisirChip(hote, '#set-duration', '8'));
    await hote.locator('#btn-start').click();
    for (let i = 0; i < joueurs.length; i++) {
      await expect(joueurs[i].locator('#screen-game'),
        `Joueur${i + 1} en partie`).toBeVisible({ timeout: 30000 });
      await expect(joueurs[i].locator('#answer-input')).toBeVisible();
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
      for (let i = 0; i < joueurs.length; i++) {
        /* Etat courant seulement : etiquette deconnecte au classement ou
           fenetre de reconnexion. Le fil garde l'historique des departs
           et retours, il ne doit pas faire echouer le test apres une
           reconnexion reussie. */
        const deconnecte = await joueurs[i].evaluate(() => {
          const tags = document.querySelectorAll('#screen-game .disc-tag').length;
          const overlay = document.getElementById('overlay');
          const titre = document.getElementById('overlay-title');
          const enReconnexion = overlay && !overlay.classList.contains('hidden') &&
            titre && /reconnexion|connexion perdue/i.test(titre.textContent);
          return tags + (enReconnexion ? 1 : 0);
        });
        expect(deconnecte, `aucun joueur deconnecte, manche ${manche + 1}, Joueur${i + 1}`).toBe(0);
      }
    }
    for (let i = 0; i < joueurs.length; i++) {
      await expect(joueurs[i].locator('#screen-podium'),
        `Joueur${i + 1} au podium`).toBeVisible({ timeout: 40000 });
    }
  } finally {
    for (const contexte of contextes) await contexte.close();
  }
}

test('multijoueur 3 joueurs, réponses masquées', async ({ browser }) => {
  test.setTimeout(240000);
  await jouerMultijoueur(browser, 3);
});

test('multijoueur 6 joueurs, 7e refusé, réponses masquées', async ({ browser }) => {
  test.setTimeout(420000);
  await jouerMultijoueur(browser, 6, true);
});
