const { test, expect } = require('@playwright/test');

/* Suite ultra complète Kézako, jeu actuel : 1012 questions, 17 thèmes,
   Drapeaux 260, difficulté par question, défi avec avatar, Précision
   stricte, anti-répétition longue, chargement différé.
   Durée visée GitHub Actions : moins de 10 minutes en série, retry
   de la config existante (1). Aucun sleep aveugle long : attentes sur
   états visibles, réponses correctes identifiées par l'image pour
   terminer les manches sans attendre l'expiration du chrono, clics
   de réglages vérifiés par l'état coché plutôt que par l'actionabilité
   Playwright, qui attendait jusqu'au timeout du test sur les panneaux
   animés et flous des listes déroulantes. */

const BASE = process.env.KEZAKO_URL || 'https://kezako.pages.dev';

/* Sans actionTimeout, un clic sur un élément couvert ou jamais stable
   (panneau déroulant animé, backdrop-filter) attend le timeout du
   test entier : c'est ce qui bloquait les tests drapeaux 3 minutes.
   6 s suffisent largement pour chaque action réelle. */
test.use({
  actionTimeout: 6000,
  navigationTimeout: 20000,
  viewport: { width: 1280, height: 900 },
});

/* ---------- Helpers génériques ---------- */

async function allerAccueil(page) {
  await page.goto('/');
  await expect(page.locator('#screen-home')).toBeVisible();
  await expect(page.locator('#btn-solo')).toBeEnabled({ timeout: 15000 });
}

/* Clic DOM direct sur un bouton de réglage, puis vérification de
   l'état coché. Évite l'attente d'actionabilité Playwright sur les
   panneaux déroulants animés, cause des blocages de 3 minutes. */
async function cliquerBoutonTexte(page, conteneur, texte, selecteur = 'button') {
  const ok = await page.evaluate(({ conteneur, texte, selecteur }) => {
    const zone = document.querySelector(conteneur);
    if (!zone) return false;
    const boutons = Array.from(zone.querySelectorAll(selecteur));
    const cible = boutons.find(b => b.textContent.trim().replace(/\s+/g, ' ') === texte)
      || boutons.find(b => b.textContent.includes(texte));
    if (!cible) return false;
    cible.click();
    return true;
  }, { conteneur, texte, selecteur });
  expect(ok, `bouton « ${texte} » dans ${conteneur}`).toBeTruthy();
}

async function choisirChip(page, conteneur, texte) {
  /* Liste déroulante choix unique : ouvrir, cliquer l'option, le
     panneau se ferme et le résumé affiche le choix. */
  await page.locator(`${conteneur} .dd-btn`).click({ timeout: 6000 });
  await expect(page.locator(`${conteneur} .dd-panel`)).toBeVisible({ timeout: 5000 });
  await cliquerBoutonTexte(page, conteneur, texte, '.dd-opt');
  await expect(page.locator(`${conteneur} .dd-btn`)).toContainText(texte, { timeout: 5000 });
}

async function choisirChipDirect(page, conteneur, texte) {
  await cliquerBoutonTexte(page, conteneur, texte, 'button.chip');
  await expect.poll(async () => page.evaluate(({ conteneur, texte }) => {
    const zone = document.querySelector(conteneur);
    const actif = zone && zone.querySelector('button.chip.on');
    return actif ? actif.textContent.trim().replace(/\s+/g, ' ') : '';
  }, { conteneur, texte }), { timeout: 5000 }).toContain(texte);
}

/* Thèmes : liste déroulante multi-sélection. On décoche tout puis on
   coche uniquement les thèmes demandés, en vérifiant aria-pressed et
   le résumé, sans jamais attendre l'actionabilité du panneau. */
async function choisirThemes(page, themes) {
  const zone = page.locator('#set-theme');
  await zone.locator('.dd-btn').click({ timeout: 6000 });
  await expect(zone.locator('.dd-panel')).toBeVisible({ timeout: 5000 });
  await cliquerBoutonTexte(page, '#set-theme', 'Tout décocher', '.dd-actions button');
  for (const theme of themes) {
    await cliquerBoutonTexte(page, '#set-theme', theme, '.dd-opt');
    await expect.poll(async () => page.evaluate(theme => {
      const opt = Array.from(document.querySelectorAll('#set-theme .dd-opt'))
        .find(b => b.textContent.trim().replace(/\s+/g, ' ') === theme);
      return opt ? opt.getAttribute('aria-pressed') : 'absent';
    }, theme), { timeout: 5000 }).toBe('true');
  }
  await expect(zone.locator('.dd-btn')).toContainText(themes[0], { timeout: 5000 });
  await page.keyboard.press('Escape');
  await expect(zone.locator('.dd-panel')).toBeHidden({ timeout: 5000 });
}

async function ouvrirSalonSolo(page, pseudo = 'Joueur1') {
  await allerAccueil(page);
  await page.locator('#name-create').fill(pseudo);
  await page.locator('#btn-solo').click({ timeout: 6000 });
  await expect(page.locator('#screen-lobby')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#btn-start')).toBeVisible({ timeout: 5000 });
}

async function configurerSalon(page, options = {}) {
  const { mode, themes, difficulte, manches = '3 manches', duree = '8 s' } = options;
  if (mode) await choisirChipDirect(page, '#set-mode', mode);
  if (themes) await choisirThemes(page, themes);
  if (difficulte) await choisirChipDirect(page, '#set-difficulty', difficulte);
  if (manches) await choisirChip(page, '#set-rounds', manches);
  if (duree) await choisirChip(page, '#set-duration', duree);
}

async function lancerPartie(page) {
  await page.locator('#btn-start').click({ timeout: 6000 });
  await expect(page.locator('#screen-game')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#answer-input')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#g-prompt')).toBeVisible({ timeout: 10000 });
}

async function lancerSolo(page, pseudo = 'Joueur1', options = {}) {
  await ouvrirSalonSolo(page, pseudo);
  await configurerSalon(page, options);
  await lancerPartie(page);
}

async function imageMancheChargee(page) {
  const images = page.locator('#g-visual img');
  if (!(await images.count())) return null;
  return images.first().evaluate(async img => {
    if (!img.complete) await new Promise(r => { img.onload = r; img.onerror = r; setTimeout(r, 5000); });
    return { ok: img.complete && img.naturalWidth > 0, src: img.currentSrc || img.src };
  });
}

async function attendrePodium(page, timeout = 20000) {
  await expect(page.locator('#screen-podium')).toBeVisible({ timeout });
}

/* Banque de questions publique, parsée sans navigateur : comptages et
   pièges d'alias vérifiés sur les données réelles servies. */
let questionsCache = null;
async function chargerQuestions(request) {
  if (questionsCache) return questionsCache;
  const reponse = await request.get('/libs/kezako-questions.js');
  expect(reponse.ok(), 'fichier questions accessible').toBeTruthy();
  const code = await reponse.text();
  const QUESTIONS = [];
  new Function('QUESTIONS', code)(QUESTIONS);
  questionsCache = QUESTIONS;
  return QUESTIONS;
}

/* Réponse de la manche en cours, identifiée par le fichier image.
   Répondre juste termine la manche immédiatement, là où une réponse
   fausse laisse le chrono expirer : 8 s par manche solo, 30 s par
   manche du défi, soit 5 minutes pour le seul défi. */
async function reponseEnCours(page, request) {
  const questions = await chargerQuestions(request);
  const image = await imageMancheChargee(page);
  if (!image || !image.ok) return null;
  const fichier = decodeURIComponent(new URL(image.src).pathname.split('/').pop())
    .replace(/\.[a-z0-9]+$/i, '');
  const q = questions.find(x => x.img
    && x.img.split('/').pop().replace(/\.[a-z0-9]+$/i, '') === fichier);
  return q ? q.a : null;
}

/* Manche rapide : réponse correcte si identifiable, sinon réponse
   fausse et expiration du chrono, bornée par le timeout révélation.
   Clique Manche suivante, retourne la réponse révélée. */
async function jouerMancheRapide(page, request) {
  await expect(page.locator('#g-prompt')).toBeVisible({ timeout: 10000 });
  const reponse = await reponseEnCours(page, request);
  await page.locator('#answer-input').fill(reponse || 'reponse-test-xyz');
  await page.locator('#btn-answer').click({ timeout: 6000 });
  await expect(page.locator('#reveal-box')).toBeVisible({ timeout: 35000 });
  const texte = (await page.locator('#reveal-answer').innerText().catch(() => '')).trim();
  const suivant = page.locator('#btn-next');
  if (await suivant.isVisible().catch(() => false)) await suivant.click({ timeout: 6000 });
  return texte;
}

function normaliser(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

/* ---------- Accueil, données, performance ---------- */

test('accueil : plus de 1000 questions, défi et avatar visibles', async ({ page }) => {
  test.setTimeout(60000);
  const erreurs = [];
  page.on('pageerror', e => erreurs.push(String(e)));
  await allerAccueil(page);
  await expect(page).toHaveTitle(/Kézako/i);
  await expect(page.locator('#screen-home')).toContainText(/Plus de 1000 questions/i);
  await expect(page.locator('#daily-panel')).toBeVisible();
  await expect(page.locator('#btn-daily')).toBeEnabled({ timeout: 10000 });
  const avatar = page.locator('#daily-avatar');
  await expect(avatar).toBeVisible();
  await expect.poll(async () => avatar.evaluate(el => el.innerHTML.trim().length),
    { timeout: 10000 }).toBeGreaterThan(0);
  await expect(page.locator('#btn-create')).toBeVisible();
  await expect(page.locator('#btn-join')).toBeVisible();
  expect(erreurs).toEqual([]);
});

test('données : 1012 questions, 17 thèmes, 260 drapeaux', async ({ request }) => {
  test.setTimeout(60000);
  const questions = await chargerQuestions(request);
  expect(questions.length).toBe(1012);
  const parTheme = {};
  for (const q of questions) parTheme[q.t] = (parTheme[q.t] || 0) + 1;
  expect(Object.keys(parTheme).length).toBe(17);
  expect(parTheme.drapeaux).toBe(260);
  for (const [theme, n] of Object.entries(parTheme)) {
    if (theme !== 'drapeaux') expect(n, `thème ${theme}`).toBe(47);
  }
  const reponses = questions.map(q => normaliser(q.a));
  expect(new Set(reponses).size, 'aucune réponse en double').toBe(reponses.length);
  for (const q of questions) {
    expect(q.a, 'réponse présente').toBeTruthy();
    expect(q.p, 'question présente').toBeTruthy();
  }
});

test('alias pièges drapeaux : aucun mauvais pays accepté dans les données', async ({ request }) => {
  test.setTimeout(60000);
  const questions = await chargerQuestions(request);
  const drapeaux = questions.filter(q => q.t === 'drapeaux');
  const parReponse = new Map(drapeaux.map(q => [normaliser(q.a), q]));
  const aliasDe = nom => {
    const q = parReponse.get(normaliser(nom));
    expect(q, `drapeau ${nom} présent`).toBeTruthy();
    return [q.a, ...(q.al || [])].map(normaliser);
  };
  expect(aliasDe('République démocratique du Congo')).not.toContain('congo');
  expect(aliasDe('Congo')).not.toContain('rdc');
  expect(aliasDe('Niger')).not.toContain('nigeria');
  expect(aliasDe('Nigéria')).not.toContain('niger');
  expect(aliasDe('Corée du Sud')).not.toContain('coree du nord');
  expect(aliasDe('Corée du Nord')).not.toContain('coree du sud');
  expect(aliasDe('États-Unis')).toContain('usa');
  expect(aliasDe('Tchéquie')).toContain('republique tcheque');
  /* Aucun indice drapeau ne contient la réponse ni un dérivé proche. */
  for (const q of drapeaux) {
    const indice = normaliser(q.c);
    const reponse = normaliser(q.a);
    if (reponse.length >= 5) {
      expect(indice.includes(reponse), `indice de ${q.a} sans la réponse`).toBeFalsy();
    }
  }
});

test('performance accueil : requêtes sobres, aucune image de question', async ({ page }) => {
  test.setTimeout(60000);
  const requetes = [];
  page.on('response', r => requetes.push(r.url()));
  await allerAccueil(page);
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  const imagesQuestions = requetes.filter(u => /\/images\//.test(u) && !/hero-/.test(u));
  expect(imagesQuestions, 'aucune photo de question à l accueil').toEqual([]);
  expect(requetes.length, 'nombre de requêtes accueil raisonnable').toBeLessThan(30);
});

/* ---------- Légal, crédits, bug ---------- */

test('pages légales : 4 pages, crédits cherchables, lien bug', async ({ page }) => {
  test.setTimeout(60000);
  await allerAccueil(page);
  const pages = [
    ['mentions', /Mentions légales/i],
    ['confidentialite', /Confidentialité|Compteurs de parties/i],
    ['conditions', /Conditions/i],
    ['credits', /Crédits/i],
  ];
  for (const [cle, motif] of pages) {
    await page.locator(`a[data-legal="${cle}"]`).first().click();
    await expect(page.locator('#screen-legal')).toBeVisible();
    await expect(page.locator('#screen-legal')).toContainText(motif);
    await page.locator('#btn-legal-back').click();
    await expect(page.locator('#screen-home')).toBeVisible();
  }
  await page.locator('a[data-legal="credits"]').first().click();
  await expect(page.locator('#credits-search')).toBeVisible({ timeout: 10000 });
  await expect.poll(async () => page.locator('#credits-list').locator('> *').count(),
    { timeout: 10000 }).toBeGreaterThan(50);
  await page.locator('#credits-search').fill('girafe');
  await expect(page.locator('#credits-list')).toContainText(/girafe/i, { timeout: 10000 });
  await page.locator('#btn-legal-back').click();
  const lienBug = page.locator('a[href*="docs.google.com/forms"]').first();
  await expect(lienBug).toHaveAttribute('href', /docs\.google\.com\/forms/);
});

/* ---------- Sécurité et SEO technique ---------- */

test('sécurité : en-têtes, 404 réel, robots, sitemap, compteur', async ({ request }) => {
  test.setTimeout(60000);
  const home = await request.get('/');
  expect(home.ok()).toBeTruthy();
  const h = home.headers();
  expect(h['content-security-policy']).toBeTruthy();
  expect(h['content-security-policy']).toContain("default-src 'self'");
  expect(h['x-content-type-options']).toContain('nosniff');
  expect(h['referrer-policy']).toBeTruthy();
  expect(h['permissions-policy']).toBeTruthy();
  expect(h['set-cookie'], 'aucun cookie').toBeFalsy();

  for (const chemin of ['/.env', '/.git/config', '/page-inexistante-xyz']) {
    const r = await request.get(chemin);
    expect(r.status(), `${chemin} en 404`).toBe(404);
  }
  const robots = await request.get('/robots.txt');
  expect(robots.ok()).toBeTruthy();
  expect(await robots.text()).toContain('Sitemap:');
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.ok()).toBeTruthy();
  expect(await sitemap.text()).toContain('https://kezako.pages.dev/');

  const stats = await request.get('/api/stats');
  expect(stats.ok()).toBeTruthy();
  const data = await stats.json();
  expect(data.ok).toBe(true);
  for (const cle of ['start_solo', 'start_multi', 'finish_solo', 'finish_multi']) {
    expect(data.totals).toHaveProperty(cle);
  }
  const etranger = await request.post('/api/stats', {
    headers: { Origin: 'https://exemple.invalid', 'Content-Type': 'application/json' },
    data: { event: 'start', mode: 'solo' },
  });
  expect(etranger.status(), 'POST origine étrangère refusé').toBe(403);
});

/* ---------- Solo, drapeaux, difficulté ---------- */

test('solo 3 manches jusqu au podium, prompt et image', async ({ page, request }) => {
  test.setTimeout(60000);
  await lancerSolo(page, 'Joueur1');
  for (let manche = 0; manche < 3; manche++) {
    await expect(page.locator('#g-prompt')).toBeVisible({ timeout: 10000 });
    const image = await imageMancheChargee(page);
    if (image) expect(image.ok, 'photo de manche chargée').toBeTruthy();
    await jouerMancheRapide(page, request);
  }
  await attendrePodium(page);
  await expect(page.locator('#btn-share-score')).toBeVisible();
});

test('drapeaux facile : prompt pays, image chargée', async ({ page, request }) => {
  test.setTimeout(60000);
  await lancerSolo(page, 'Joueur1', { themes: ['Drapeaux'], difficulte: 'Facile' });
  await expect(page.locator('#g-theme')).toContainText(/Drapeaux/i);
  await expect(page.locator('#g-prompt')).toContainText(/Quel pays|Quelle région|Quel territoire/i);
  const image = await imageMancheChargee(page);
  expect(image && image.ok, 'drapeau chargé').toBeTruthy();
  await jouerMancheRapide(page, request);
});

test('drapeaux difficile : manche jouable, image chargée', async ({ page, request }) => {
  test.setTimeout(60000);
  await lancerSolo(page, 'Joueur1', { themes: ['Drapeaux'], difficulte: 'Difficile' });
  await expect(page.locator('#g-difficulty')).toContainText(/Difficile/i);
  const image = await imageMancheChargee(page);
  expect(image && image.ok, 'drapeau difficile chargé').toBeTruthy();
  const reponse = await jouerMancheRapide(page, request);
  expect(reponse.length).toBeGreaterThan(0);
});

test('17 thèmes proposés dans les réglages', async ({ page }) => {
  test.setTimeout(60000);
  await ouvrirSalonSolo(page);
  const zone = page.locator('#set-theme');
  await zone.locator('.dd-btn').click({ timeout: 6000 });
  await expect(zone.locator('.dd-panel')).toBeVisible({ timeout: 5000 });
  await expect.poll(async () => zone.locator('.dd-opt').count(), { timeout: 10000 }).toBe(17);
  await expect(zone).toContainText('Drapeaux');
});

/* ---------- Précision stricte contre Classique tolérant ---------- */

/* Identifie la question drapeau en cours par le nom de fichier image,
   pour répondre avec une faute contrôlée. */
async function reponseDrapeauEnCours(page, request) {
  const reponse = await reponseEnCours(page, request);
  expect(reponse, 'question drapeau retrouvée par son image').toBeTruthy();
  return reponse;
}

function fauteLegere(reponse) {
  const propre = reponse.replace(/^(Le|La|Les|L')\s+/i, '');
  return propre.length > 4 ? propre.slice(0, -1) : propre + 'x';
}

test('Précision : une faute est refusée', async ({ page, request }) => {
  test.setTimeout(60000);
  await lancerSolo(page, 'Joueur1', {
    mode: 'Précision', themes: ['Drapeaux'], difficulte: 'Facile', duree: '30 s',
  });
  const reponse = await reponseDrapeauEnCours(page, request);
  await page.locator('#answer-input').fill(fauteLegere(reponse));
  await page.locator('#btn-answer').click();
  await expect(page.locator('#reveal-box')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#feedback')).not.toContainText(/trouvé|Bravo/i);
});

test('Classique : tolérance aux petites fautes', async ({ page, request }) => {
  test.setTimeout(60000);
  await lancerSolo(page, 'Joueur1', {
    mode: 'Classique', themes: ['Drapeaux'], difficulte: 'Facile', duree: '30 s',
  });
  const reponse = await reponseDrapeauEnCours(page, request);
  await page.locator('#answer-input').fill(fauteLegere(reponse));
  await page.locator('#btn-answer').click();
  await expect(page.locator('#reveal-box')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#reveal-answer')).toContainText(reponse.split(' ')[0]);
});

/* ---------- Défi quotidien ---------- */

test('défi quotidien : 10 manches, avatar, podium, partage', async ({ page, request }) => {
  test.setTimeout(120000);
  await allerAccueil(page);
  await page.locator('#btn-daily').click({ timeout: 6000 });
  await expect(page.locator('#screen-game')).toBeVisible({ timeout: 15000 });
  for (let manche = 0; manche < 10; manche++) {
    await expect(page.locator('#g-round')).toContainText(new RegExp(`${manche + 1}\\s*/\\s*10`));
    await jouerMancheRapide(page, request);
  }
  await attendrePodium(page);
  await expect(page.locator('#final-list')).toContainText(/pts|points/i);
  const partage = page.locator('#btn-share-score');
  await expect(partage).toBeVisible();
  await partage.click();
  await expect(page.locator('#share-status')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#share-status')).not.toHaveText('');
  await expect(partage).toBeEnabled();
});

/* ---------- Anti-répétition, rechargement, sélection ---------- */

test('anti-répétition : deux parties sans question commune', async ({ page, request }) => {
  test.setTimeout(90000);
  await lancerSolo(page, 'Joueur1');
  const premiere = [];
  for (let i = 0; i < 3; i++) premiere.push(normaliser(await jouerMancheRapide(page, request)));
  await attendrePodium(page);
  await page.locator('#btn-replay').click({ timeout: 6000 });
  await expect(page.locator('#screen-game')).toBeVisible({ timeout: 15000 });
  const seconde = [];
  for (let i = 0; i < 3; i++) seconde.push(normaliser(await jouerMancheRapide(page, request)));
  const communes = seconde.filter(r => r && premiere.includes(r));
  expect(communes, 'aucune question répétée entre les deux parties').toEqual([]);
});

test('rechargement solo : reprise manche et chrono sans regagner de temps', async ({ page }) => {
  test.setTimeout(60000);
  await lancerSolo(page, 'Joueur1', { duree: '30 s' });
  const promptAvant = await page.locator('#g-prompt').innerText();
  await expect.poll(async () => parseInt(await page.locator('#timer-num').innerText(), 10),
    { timeout: 15000 }).toBeLessThan(30);
  const chronoAvant = parseInt(await page.locator('#timer-num').innerText(), 10);
  await page.reload();
  await expect(page.locator('#screen-game')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#g-prompt')).toBeVisible({ timeout: 10000 });
  expect(await page.locator('#g-prompt').innerText()).toBe(promptAvant);
  const chronoApres = parseInt(await page.locator('#timer-num').innerText(), 10);
  expect(chronoApres).toBeLessThanOrEqual(chronoAvant + 1);
  expect(chronoApres).toBeGreaterThan(0);
});

test('mot refusé présélectionné en entier', async ({ page }) => {
  test.setTimeout(60000);
  await lancerSolo(page, 'Joueur1', { duree: '30 s' });
  const champ = page.locator('#answer-input');
  await champ.fill('banane-test');
  await page.locator('#btn-answer').click();
  await expect.poll(async () => champ.evaluate(el => [el.selectionStart, el.selectionEnd]),
    { timeout: 10000 }).toEqual([0, 'banane-test'.length]);
  await page.keyboard.type('v');
  await expect(champ).toHaveValue('v');
});

/* ---------- Langues ---------- */

for (const [code, motifAccueil] of [['en', /room|questions/i], ['es', /sala|preguntas/i], ['de', /Raum|Fragen/i]]) {
  test(`langue ${code.toUpperCase()} : accueil et manche traduits`, async ({ page }) => {
    test.setTimeout(60000);
    await allerAccueil(page);
    await page.locator('#lang-btn').click({ timeout: 6000 });
    await page.locator(`.lang-opt[data-lang="${code}"]`).click();
    await expect(page.locator('#lang-btn-code')).toHaveText(code.toUpperCase());
    await expect(page.locator('#screen-home')).toContainText(motifAccueil);
    await page.locator('#name-create').fill('Player1');
    await page.locator('#btn-solo').click({ timeout: 6000 });
    await expect(page.locator('#screen-lobby')).toBeVisible({ timeout: 15000 });
    await page.locator('#btn-start').click({ timeout: 6000 });
    await expect(page.locator('#screen-game')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#g-prompt')).toBeVisible({ timeout: 10000 });
    expect((await page.locator('#g-prompt').innerText()).trim().length).toBeGreaterThan(2);
  });
}

/* ---------- Mobile ---------- */

test('mobile 390x844 : champ et Valider visibles, aucun débordement', async ({ browser }) => {
  test.setTimeout(60000);
  const contexte = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'fr-FR',
  });
  const page = await contexte.newPage();
  await lancerSolo(page, 'Joueur2');
  const boite = await page.locator('#answer-input').boundingBox();
  const bouton = await page.locator('#btn-answer').boundingBox();
  expect(boite && boite.y + boite.height).toBeLessThanOrEqual(844);
  expect(bouton && bouton.y + bouton.height).toBeLessThanOrEqual(844);
  const debordement = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(debordement).toBeLessThanOrEqual(1);
  await contexte.close();
});

/* ---------- Code manuel ---------- */

test('code manuel : génération hôte et code invalide refusé proprement', async ({ browser }) => {
  test.setTimeout(90000);
  const contexte = await browser.newContext({ locale: 'fr-FR', reducedMotion: 'reduce' });
  const hote = await contexte.newPage();
  await allerAccueil(hote);
  await hote.locator('#name-create').fill('Joueur1');
  await hote.locator('#btn-create').click();
  await expect(hote.locator('#screen-lobby')).toBeVisible({ timeout: 20000 });
  const bascule = hote.locator('#btn-manual-toggle');
  if (await bascule.isVisible().catch(() => false)) await bascule.click();
  await expect(hote.locator('#manual-box')).toBeVisible({ timeout: 10000 });
  await hote.locator('#btn-gen-invite').click();
  await expect.poll(async () => (await hote.locator('#manual-invite-code').inputValue()).length,
    { timeout: 15000 }).toBeGreaterThan(20);
  const code = await hote.locator('#manual-invite-code').inputValue();
  expect(code).toMatch(/^K2\./);

  const invite = await contexte.newPage();
  await allerAccueil(invite);
  await invite.locator('#btn-manual-join').click().catch(() => {});
  const champCode = invite.locator('#manual-offer-in');
  if (await champCode.isVisible().catch(() => false)) {
    await champCode.fill('K2.code-invalide-tronque');
    await invite.locator('#manual-guest-name').fill('Joueur2').catch(() => {});
    await invite.locator('#btn-gen-answer').click();
    await expect(invite.locator('#manual-guest-status')).not.toHaveText('', { timeout: 20000 });
    await expect(invite.locator('#screen-game')).toBeHidden();
  }
  await contexte.close();
});

/* ---------- Multijoueur ---------- */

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
    return {
      lobby: vis('screen-lobby'),
      home: vis('screen-home'),
      overlay: vis('overlay'),
      overlayTitre: txt('overlay-title'),
      overlayTexte: txt('overlay-text'),
      overlayBoutons: Array.from(document.querySelectorAll('#overlay-actions button'))
        .map(b => b.textContent.trim()),
      homeError: vis('home-error') ? txt('home-error')
        : (document.body.innerText.match(/Ce salon est plein[^\n]*/)?.[0] || ''),
      lobbyCount: txt('lobby-count'),
      lobbyMax: txt('lobby-max'),
      lobbyPlayers: txt('lobby-players'),
    };
  }).catch(e => ({ erreurLecture: String(e).slice(0, 160) }));
}

function messageEchec(etat) {
  if (!etat) return '';
  if (etat.homeError) return etat.homeError;
  if (etat.overlay && etat.overlayBoutons?.some(b => /réessayer/i.test(b))) {
    return `${etat.overlayTitre} ${etat.overlayTexte}`.trim();
  }
  return '';
}

async function attendreArrivee(page, timeoutMs = 30000) {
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
  return { ok: false, ms: Date.now() - debut, etat: dernier, message: 'aucune issue visible avant le délai du test' };
}

async function attendreCompteurHote(hote, attendu, pseudo) {
  const debut = Date.now();
  let dernier = null;
  while (Date.now() - debut < 15000) {
    const etat = await etatVisible(hote);
    dernier = etat;
    if (etat.lobbyCount === String(attendu)) return etat;
    await hote.waitForTimeout(250);
  }
  throw new Error(`hôte à ${dernier?.lobbyCount} joueur(s) après ${pseudo}, ${attendu} attendus, ` +
    `joueurs vus : ${dernier?.lobbyPlayers}`);
}

async function nouveauJoueur(browser, contextes, pseudo, erreurs) {
  const contexte = await browser.newContext({ locale: 'fr-FR', reducedMotion: 'reduce' });
  contextes.push(contexte);
  const page = await contexte.newPage();
  page.on('pageerror', e => erreurs.push(`${pseudo} pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', m => {
    if (m.type() === 'error') erreurs.push(`${pseudo} console: ${m.text().slice(0, 200)}`);
  });
  return page;
}

async function creerSalon(browser, contextes, erreurs, mode) {
  const hote = await nouveauJoueur(browser, contextes, 'Joueur1', erreurs);
  await allerAccueil(hote);
  await hote.locator('#name-create').fill('Joueur1');
  await hote.locator('#btn-create').click();
  const issue = await attendreArrivee(hote, 30000);
  if (!issue.ok) throw new Error(`création du salon en échec visible : ${issue.message}`);
  const code = (await hote.locator('#lobby-code').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4,8}$/);
  await attendreCompteurHote(hote, 1, 'Joueur1');
  if (mode) await choisirChipDirect(hote, '#set-mode', mode);
  return { hote, code };
}

async function arriverInvite(browser, contextes, hote, code, pseudo, compteurAttendu, erreurs) {
  const page = await nouveauJoueur(browser, contextes, pseudo, erreurs);
  await allerAccueil(page);
  await page.locator('#name-join').fill(pseudo);
  await page.locator('#code-join').fill(code);
  await page.locator('#btn-join').click();
  let issue = await attendreArrivee(page);
  if (!issue.ok) {
    console.log(`[arrivée] ${pseudo} échec visible en ${issue.ms} ms : ${issue.message}, retry propre`);
    await page.waitForTimeout(1000);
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
      throw new Error(`${pseudo} n'arrive pas. Premier échec : ${premiere}. Après retry : ` +
        `${issue.message}. Hôte : ${etatHote.lobbyCount} joueur(s). Erreurs : ${erreurs.join(' | ') || 'aucune'}`);
    }
  }
  await attendreCompteurHote(hote, compteurAttendu, pseudo);
  return page;
}

async function verifierRefus(browser, contextes, hote, code, pseudo, capacite, erreurs) {
  const refuse = await nouveauJoueur(browser, contextes, pseudo, erreurs);
  await allerAccueil(refuse);
  await refuse.locator('#name-join').fill(pseudo);
  await refuse.locator('#code-join').fill(code);
  await refuse.locator('#btn-join').click();
  const issue = await attendreArrivee(refuse);
  if (issue.ok) throw new Error(`${pseudo} est entré dans un salon plein de ${capacite}`);
  expect(issue.message, 'message salon plein visible')
    .toContain(`Ce salon est plein (${capacite} joueurs max`);
  await attendreCompteurHote(hote, capacite, `${pseudo} refusé`);
}

async function jouerMultijoueur(browser, request, nombreJoueurs, options = {}) {
  const { mode, verifierRefusAuDela = false, verifierEquipes = false } = options;
  const contextes = [];
  const erreurs = [];
  const joueurs = [];
  try {
    const { hote, code } = await creerSalon(browser, contextes, erreurs, mode);
    joueurs.push(hote);
    for (let i = 1; i < nombreJoueurs; i++) {
      joueurs.push(await arriverInvite(browser, contextes, hote, code, `Joueur${i + 1}`, i + 1, erreurs));
    }
    if (verifierEquipes) {
      await expect(hote.locator('#lobby-teams')).toBeVisible({ timeout: 10000 });
      const texteEquipes = await hote.locator('#lobby-teams').innerText();
      expect(texteEquipes).toContain('Joueur1');
      expect(texteEquipes).toContain(`Joueur${nombreJoueurs}`);
    }
    if (verifierRefusAuDela) {
      await verifierRefus(browser, contextes, hote, code,
        `Joueur${nombreJoueurs + 1}`, nombreJoueurs, erreurs);
    }
    await configurerSalon(hote, {});
    await hote.locator('#btn-start').click({ timeout: 6000 });
    for (let i = 0; i < joueurs.length; i++) {
      await expect(joueurs[i].locator('#screen-game'), `Joueur${i + 1} en partie`)
        .toBeVisible({ timeout: 15000 });
      await expect(joueurs[i].locator('#g-prompt')).toBeVisible({ timeout: 10000 });
      await expect(joueurs[i].locator('#answer-input')).toBeVisible({ timeout: 10000 });
    }
    /* Réaction rapide de l'hôte, sans bloquer la manche. */
    const reaction = hote.locator('#reactions-game button').first();
    if (await reaction.isVisible().catch(() => false)) await reaction.click();

    const dernierInvite = joueurs[joueurs.length - 1];
    await dernierInvite.locator('#answer-input').fill('tentative-secrete-xyz');
    await dernierInvite.locator('#btn-answer').click();
    await expect.poll(async () => {
      const textes = await Promise.all(joueurs.slice(0, -1)
        .map(p => p.locator('body').innerText()));
      return textes.some(t => t.includes('tentative-secrete-xyz'));
    }, { timeout: 3000 }).toBe(false);

    for (let manche = 0; manche < 3; manche++) {
      /* Manche rapide : tous répondent juste, l'hôte avance sans
         attendre les 8 s de chrono ni les 7 s de révélation. Duel :
         le premier trouvé termine la manche, seul l'hôte répond.
         Question sans image identifiable : expiration du chrono,
         bornée par l'attente de révélation. */
      const reponse = await reponseEnCours(hote, request);
      if (reponse) {
        const repondants = mode === 'Duel' ? [hote] : joueurs;
        for (const joueur of repondants) {
          await joueur.locator('#answer-input').fill(reponse);
          await joueur.locator('#btn-answer').click({ timeout: 6000 });
        }
      }
      await expect(hote.locator('#reveal-box'), `révélation manche ${manche + 1}`)
        .toBeVisible({ timeout: 15000 });
      for (let i = 0; i < joueurs.length; i++) {
        const deconnecte = await joueurs[i].evaluate(() => {
          const tags = document.querySelectorAll('#screen-game .disc-tag').length;
          const overlay = document.getElementById('overlay');
          const titre = document.getElementById('overlay-title');
          const enReconnexion = overlay && !overlay.classList.contains('hidden') &&
            titre && /reconnexion|connexion perdue/i.test(titre.textContent);
          return tags + (enReconnexion ? 1 : 0);
        });
        expect(deconnecte, `aucun déconnecté manche ${manche + 1} Joueur${i + 1}`).toBe(0);
      }
      const suivant = hote.locator('#btn-next');
      if (await suivant.isVisible().catch(() => false)) await suivant.click({ timeout: 6000 });
      if (manche < 2) {
        await expect(hote.locator('#answer-input'), `manche ${manche + 2} ouverte`)
          .toBeVisible({ timeout: 10000 });
      }
    }
    for (let i = 0; i < joueurs.length; i++) {
      await expect(joueurs[i].locator('#screen-podium'), `Joueur${i + 1} au podium`)
        .toBeVisible({ timeout: 20000 });
    }
  } finally {
    for (const contexte of contextes) await contexte.close();
  }
}

test('multijoueur 3 joueurs, réponses masquées, réaction', async ({ browser, request }) => {
  test.setTimeout(120000);
  await jouerMultijoueur(browser, request, 3);
});

test('multijoueur 6 joueurs, 7e refusé, réponses masquées', async ({ browser, request }) => {
  test.setTimeout(180000);
  await jouerMultijoueur(browser, request, 6, { verifierRefusAuDela: true });
});

test('Duel : 2 joueurs, 3e refusé à l arrivée', async ({ browser, request }) => {
  test.setTimeout(120000);
  await jouerMultijoueur(browser, request, 2, { mode: 'Duel', verifierRefusAuDela: true });
});

test('Équipes : 6 joueurs en 3 contre 3', async ({ browser, request }) => {
  test.setTimeout(180000);
  await jouerMultijoueur(browser, request, 6, { mode: 'Équipes', verifierEquipes: true });
});
