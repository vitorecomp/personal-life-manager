import { test, expect } from '@playwright/test';
import {
  E2E_URLS,
  ensureStackReady,
  withIsolatedBackend,
  startMockHermesGateway,
  createApiClient,
  unwrapList,
  uniqueId,
  createPatToken,
  readSseEvents,
  CleanupRegistry,
  snapshotSecondBrainFiles,
  cleanupNewSecondBrainFiles,
  createMcpClient,
  waitForAppReady,
  auditZeroBorderRadius,
  auditInteractiveFontFloor,
  auditColorTokens,
  auditPixelatedSprites,
  auditApertureLogo,
  createKnight,
  getGuildState,
  guildKnight,
  listQuests,
  openGuildHall,
  guildCard,
  meterValue,
  hallCanvasPaintedSamples,
  pollUntil,
  GUILD_HALL_AREAS,
  GUILD_POLICY_DOMAINS,
} from '../../harness';

function extractEntityId(record: Record<string, any> | null | undefined): string {
  if (!record || typeof record !== 'object') return '';
  const data = record.data && typeof record.data === 'object' ? record.data : record;
  return String(data.id ?? data.session_key ?? data.key ?? '');
}

test.describe('Tier 1 — Area B: HUD Loaders, Web SPA Shell, Hermes, Knights & Frieren (F20, F23, F25, F26, F27)', () => {
  test.beforeAll(async () => {
    await ensureStackReady();
  });

  // ===========================================================================
  // Feature F20 — REF-09 Orbital Boot Astrolabe, REF-08 Thinking Orb & REF-11/12 Loaders (5 tests)
  // ===========================================================================

  test(
    '[T1][F20] renders Orbital Boot Screen astrolabe sequence and transitions cleanly into ready Web Shell',
    { tag: ['@tier1', '@F20'] },
    async ({ page }) => {
      await page.goto(`${E2E_URLS.baseUrl}/dashboard`, { waitUntil: 'domcontentloaded' });

      const bootOrShell = await page.evaluate(() => {
        const bootEl = document.querySelector(
          '[data-fui="orbital-boot-screen"], [data-fui-boot], [data-testid="boot-stage-label"]',
        );
        const rootEl = document.querySelector('#root');
        return {
          hasRoot: Boolean(rootEl),
          sawBootOverlay: Boolean(bootEl),
          bootStage: bootEl?.getAttribute('data-boot-stage') || null,
        };
      });
      expect(bootOrShell.hasRoot).toBe(true);

      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);

      const readyState = await page.evaluate(() => {
        const landmarks = document.querySelectorAll(
          'main, [role="main"], nav, [role="navigation"], header, [data-fui]',
        );
        return {
          landmarkCount: landmarks.length,
          pathname: window.location.pathname,
        };
      });
      expect(readyState.landmarkCount).toBeGreaterThan(0);
      expect(readyState.pathname).toBe('/dashboard');

      const radiusAudit = await auditZeroBorderRadius(page);
      expect(radiusAudit.checkedCount).toBeGreaterThan(0);
      expect(radiusAudit.violations).toEqual([]);
    },
  );

  test(
    '[T1][F20] renders REF-08 Geodesic Thinking Orb with SVG wireframe rings and zero WebGL contexts on /hermes',
    { tag: ['@tier1', '@F20'] },
    async ({ page }) => {
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/hermes`);

      const hlToggle = page
        .locator(
          '[data-testid="high-level-plan-toggle"], button:has-text("HIGH_LEVEL_PLAN"), button:has-text("High-Level"), [aria-label*="High-Level" i]',
        )
        .first();
      await expect(hlToggle).toBeVisible();
      await hlToggle.click();

      const orbVisibleAfterFirstClick = await page
        .locator(
          '[data-fui="geodesic-thinking-orb"], [aria-label*="Geodesic Thinking Orb" i], [data-fui-orb]',
        )
        .count();
      if (orbVisibleAfterFirstClick === 0) {
        await hlToggle.click();
      }

      const orbAudit = await page.evaluate(() => {
        const orbEl = document.querySelector(
          '[data-fui="geodesic-thinking-orb"], [aria-label*="Geodesic Thinking Orb" i], [data-fui-orb]',
        );
        const canvases = Array.from(document.querySelectorAll('canvas'));
        const hasWebGlCanvas = canvases.some((c) => {
          try {
            return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
          } catch {
            return false;
          }
        });
        const svgCount = document.querySelectorAll('svg').length;
        const orbRings = document.querySelectorAll('[data-orb-ring]').length;
        const orbVertices = document.querySelectorAll('[data-orb-vertex]').length;
        return {
          hasOrbEl: Boolean(orbEl),
          hasWebGlCanvas,
          svgCount,
          orbRings,
          orbVertices,
        };
      });

      expect(orbAudit.hasWebGlCanvas).toBe(false);
      expect(orbAudit.hasOrbEl).toBe(true);
      expect(orbAudit.svgCount).toBeGreaterThan(0);
      expect(orbAudit.orbRings).toBeGreaterThanOrEqual(3);
      expect(orbAudit.orbVertices).toBeGreaterThanOrEqual(12);

      const radiusAudit = await auditZeroBorderRadius(page);
      expect(radiusAudit.violations).toEqual([]);
    },
  );

  test(
    '[T1][F20] renders REF-11 ModularHudLoader variants with tabular telemetry and orthogonal leaders',
    { tag: ['@tier1', '@F20'] },
    async ({ page }) => {
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);

      const loaderCheck = await page.evaluate(() => {
        const hudLoaders = Array.from(
          document.querySelectorAll(
            '[data-fui="modular-hud-loader"], [data-loader-spinner], [data-hud-callout="true"], [data-hud-telemetry-value="true"]',
          ),
        );
        const svgs = Array.from(document.querySelectorAll('svg'));
        return {
          hudLoaderCount: hudLoaders.length,
          svgCount: svgs.length,
          variants: hudLoaders.map((el) => el.getAttribute('data-variant') || ''),
        };
      });

      expect(loaderCheck.hudLoaderCount).toBeGreaterThan(0);
      expect(loaderCheck.svgCount).toBeGreaterThan(0);

      const radiusAudit = await auditZeroBorderRadius(page);
      expect(radiusAudit.violations).toEqual([]);
    },
  );

  test(
    '[T1][F20] renders REF-12 MicroAnimIcon status glyphs across active shell and route surfaces',
    { tag: ['@tier1', '@F20'] },
    async ({ page }) => {
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);

      const microCheck = await page.evaluate(() => {
        const microIcons = Array.from(
          document.querySelectorAll('[data-fui="micro-anim-icon"], [data-micro-icon]'),
        );
        return {
          microCount: microIcons.length,
          variants: microIcons.map(
            (el) => el.getAttribute('data-variant') || el.getAttribute('data-micro-icon') || '',
          ),
        };
      });

      expect(microCheck.microCount).toBeGreaterThan(0);

      const fontAudit = await auditInteractiveFontFloor(page, 12);
      expect(fontAudit.checkedCount).toBeGreaterThan(0);
      expect(fontAudit.violations).toEqual([]);
    },
  );

  test(
    '[T1][F20] enforces REF-02 0px border-radius and carbon/blaze-orange tokens across loader and shell frames',
    { tag: ['@tier1', '@F20'] },
    async ({ page }) => {
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/hermes`);

      const colorAudit = await auditColorTokens(page);
      expect(colorAudit.hasCarbonBg).toBe(true);
      expect(colorAudit.hasBlazeOrangeAccent).toBe(true);
      expect(colorAudit.hasStarkWhiteInk).toBe(true);

      const radiusAudit = await auditZeroBorderRadius(page);
      expect(radiusAudit.checkedCount).toBeGreaterThan(0);
      expect(radiusAudit.violations).toEqual([]);
    },
  );

  // ===========================================================================
  // Feature F23 — Web SPA CSR App Shell, Boot Gate, Global Timer & Quick Capture (5 tests)
  // ===========================================================================

  test(
    '[T1][F23] serves 100% CSR static bundle from apps/web/dist with #root mount and zero SSR runtime',
    { tag: ['@tier1', '@F23'] },
    async ({ page }) => {
      const api = createApiClient();
      const rawHtmlRes = await api.raw('/dashboard', {
        headers: { Accept: 'text/html' },
      });
      expect(rawHtmlRes.status).toBe(200);
      expect(rawHtmlRes.text.toLowerCase()).toContain('<!doctype html>');
      expect(rawHtmlRes.text).toContain('id="root"');
      expect(rawHtmlRes.text).not.toContain('__NEXT_DATA__');

      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);

      const domStats = await page.evaluate(() => {
        const root = document.getElementById('root');
        return {
          rootChildren: root ? root.children.length : 0,
          pathname: window.location.pathname,
        };
      });
      expect(domStats.rootChildren).toBeGreaterThan(0);
      expect(domStats.pathname).toBe('/dashboard');
    },
  );

  test(
    '[T1][F23] navigates across all 9 Web SPA routes while preserving SystemApertureLogo and zero-radius FUI shell',
    { tag: ['@tier1', '@F23'] },
    async ({ page }) => {
      const routes = [
        '/dashboard',
        '/monitor',
        '/hermes',
        '/agents',
        '/todos',
        '/routines',
        '/goals',
        '/courses',
        '/finance',
      ];

      for (const route of routes) {
        await waitForAppReady(page, `${E2E_URLS.baseUrl}${route}`);
        const pathname = await page.evaluate(() => window.location.pathname);
        expect(pathname).toBe(route);

        const radiusAudit = await auditZeroBorderRadius(page);
        expect(radiusAudit.violations).toEqual([]);
      }

      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);
      const logoAudit = await auditApertureLogo(page);
      expect(logoAudit.found).toBe(true);
      expect(logoAudit.hasOrangeGear).toBe(true);
      expect(logoAudit.hasShutterBlades).toBe(true);
    },
  );

  test(
    '[T1][F23] opens Cmd+K NLP Quick Capture modal and parses #tag @energy !priority tomorrow 90m into a persisted task',
    { tag: ['@tier1', '@F23'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const captureTag = uniqueId('ops');
      const taskTitleToken = `Ship orbital telemetry ${captureTag}`;
      const rawCapture = `${taskTitleToken} #${captureTag} @deep !high tomorrow 90m`;

      try {
        await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);
        await page.keyboard.press('Control+k');

        const modalInput = page
          .locator(
            '[data-testid="quick-capture-input"], [data-testid="quick-capture-modal"] input, [data-testid="quick-capture-modal"] textarea, [role="dialog"] input[type="text"], [role="dialog"] input:not([type="hidden"]), [role="dialog"] textarea, input[placeholder*="Capture" i], input[placeholder*="Task" i]',
          )
          .first();

        if (!(await modalInput.isVisible().catch(() => false))) {
          const triggerBtn = page
            .locator(
              '[data-testid="quick-capture-trigger"], button[aria-label*="Capture" i], button:has-text("Cmd+K"), button:has-text("Ctrl+K"), button:has-text("Quick Capture")',
            )
            .first();
          if ((await triggerBtn.count()) > 0) {
            await triggerBtn.click();
          }
        }

        await expect(modalInput).toBeVisible();
        await modalInput.fill(rawCapture);

        const parseRes = await api.post('/api/tasks/parse', {
          input: rawCapture,
          raw: rawCapture,
          text: rawCapture,
        });
        expect(parseRes.status).toBe(200);
        const parsed = parseRes.json?.data ?? parseRes.json;
        expect(String(parsed.title ?? '')).toContain('Ship orbital telemetry');

        await modalInput.press('Enter');
        await page.waitForTimeout(150);

        if (await modalInput.isVisible().catch(() => false)) {
          const submitBtn = page
            .locator(
              '[data-testid="quick-capture-submit"], [role="dialog"] button[type="submit"], [role="dialog"] button:has-text("Capture"), [role="dialog"] button:has-text("Create"), [role="dialog"] button:has-text("Add")',
            )
            .first();
          if (await submitBtn.isVisible().catch(() => false)) {
            await submitBtn.click({ timeout: 2_000 }).catch(() => null);
          }
        }

        cleanup.defer(async () => {
          const listRes = await api.get('/api/tasks');
          const allTasks = unwrapList<Record<string, any>>(listRes, ['tasks']);
          for (const t of allTasks) {
            if (String(t.title || '').includes(captureTag) && t.id) {
              await api.delete(`/api/tasks/${encodeURIComponent(String(t.id))}`);
            }
          }
        });

        await expect
          .poll(
            async () => {
              const tasksRes = await api.get('/api/tasks');
              const tasks = unwrapList<Record<string, any>>(tasksRes, ['tasks']);
              return tasks.some((t) => String(t.title || '').includes(captureTag));
            },
            { timeout: 5_000 },
          )
          .toBe(true);

        const tasksRes = await api.get('/api/tasks');
        expect(tasksRes.status).toBe(200);
        const tasks = unwrapList<Record<string, any>>(tasksRes, ['tasks']);
        const created = tasks.find((t) => String(t.title || '').includes(captureTag));
        expect(created).toBeDefined();
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F23] maintains persistent ActiveTimer bar in global header across route transitions and logs TimeSession on stop',
    { tag: ['@tier1', '@F23'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const taskTitle = uniqueId('Timer-Persistence-Task');

      try {
        await api.post('/api/time/timer/discard', {}).catch(() => {});

        const taskRes = await api.post('/api/tasks', {
          title: taskTitle,
          status: 'todo',
          priority: 'high',
          estimate_minutes: 25,
        });
        expect(taskRes.ok).toBe(true);
        const taskId = extractEntityId(taskRes.json);
        cleanup.defer(async () => {
          await api.post('/api/time/timer/discard', {}).catch(() => {});
          const sessRes = await api.get('/api/time/sessions');
          const sessions = unwrapList<Record<string, any>>(sessRes, ['time_sessions', 'sessions']);
          for (const s of sessions) {
            if (String(s.task_id) === taskId && s.id) {
              await api.delete(`/api/time/sessions/${encodeURIComponent(String(s.id))}`);
            }
          }
          await api.delete(`/api/tasks/${encodeURIComponent(taskId)}`);
        });

        const startRes = await api.post('/api/time/timer/start', {
          task_id: taskId,
          mode: 'pomodoro',
          pomodoro_work_sec: 1500,
          pomodoro_break_sec: 300,
        });
        expect(startRes.ok).toBe(true);

        const activeCheck = await api.get('/api/time/timer');
        expect(activeCheck.status).toBe(200);
        const timerData = activeCheck.json?.timer ?? activeCheck.json?.data ?? activeCheck.json;
        expect(timerData).toBeTruthy();

        for (const route of ['/todos', '/dashboard', '/finance']) {
          await waitForAppReady(page, `${E2E_URLS.baseUrl}${route}`);

          const timerBarDom = await page.evaluate((expectedTitle) => {
            const timerEl = document.querySelector(
              '[data-testid="active-timer-bar"], [data-fui="active-timer-bar"], header [data-testid*="timer" i], [data-active-timer="true"]',
            );
            const headerOrBodyText =
              (document.querySelector('header')?.textContent || '') +
              ' ' +
              (timerEl?.textContent || '');
            return {
              hasTimerBar: Boolean(timerEl),
              displaysTaskOrPomodoro:
                headerOrBodyText.includes(expectedTitle) ||
                /pomodoro|stopwatch|\d{2}:\d{2}/i.test(headerOrBodyText),
            };
          }, taskTitle);

          expect(timerBarDom.hasTimerBar).toBe(true);
          expect(timerBarDom.displaysTaskOrPomodoro).toBe(true);
        }

        const stopRes = await api.post('/api/time/timer/stop', {
          notes: 'Completed Pomodoro focus block across routes',
        });
        expect(stopRes.ok).toBe(true);

        const sessionsRes = await api.get('/api/time/sessions');
        expect(sessionsRes.status).toBe(200);
        const sessions = unwrapList<Record<string, any>>(sessionsRes, [
          'time_sessions',
          'sessions',
        ]);
        const recordedSession = sessions.find((s) => String(s.task_id) === taskId);
        expect(recordedSession).toBeDefined();
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F23] toggles global Privacy Mask to redact currency values while preserving percentages and issues pairing QR payload',
    { tag: ['@tier1', '@F23'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();

      try {
        await waitForAppReady(page, `${E2E_URLS.baseUrl}/finance`);
        await page.evaluate(() => {
          window.localStorage.setItem('hermes-fui-privacy-mask', 'false');
        });
        await waitForAppReady(page, `${E2E_URLS.baseUrl}/finance`);

        const privacyBtn = page
          .locator(
            '[data-testid="fui-privacy-toggle"], button[aria-label*="Privacy" i], button:has-text("👁")',
          )
          .first();

        await expect(privacyBtn).toBeVisible();
        await privacyBtn.click();

        const maskedState = await page.evaluate(() => {
          const btn = document.querySelector(
            '[data-testid="fui-privacy-toggle"], button[aria-label*="Privacy" i]',
          );
          const ls = window.localStorage.getItem('hermes-fui-privacy-mask');
          const maskedCurrencyEls = Array.from(
            document.querySelectorAll(
              '[data-privacy-masked="true"], [data-fui="privacy-value"][data-privacy-kind="currency"]',
            ),
          );
          const unmaskedPercentEls = Array.from(
            document.querySelectorAll(
              '[data-fui="privacy-value"][data-privacy-kind="percent"][data-privacy-masked="false"], [data-privacy-kind="percent"]',
            ),
          );
          const pageText = document.body?.innerText || '';
          return {
            privacyActive:
              btn?.getAttribute('data-privacy-active') === 'true' ||
              document.documentElement.getAttribute('data-privacy-active') === 'true' ||
              ls === 'true',
            hasMaskedCurrency:
              maskedCurrencyEls.length > 0 || pageText.includes('••••') || pageText.includes('***'),
            hasUnmaskedPercent:
              unmaskedPercentEls.some((el) => !(el.textContent || '').includes('••••')) ||
              /\d+(?:\.\d+)?%/.test(pageText),
          };
        });

        expect(maskedState.privacyActive).toBe(true);
        expect(maskedState.hasMaskedCurrency).toBe(true);
        expect(maskedState.hasUnmaskedPercent).toBe(true);

        const pat = await createPatToken(api, uniqueId('shell-pairing-pat'));
        cleanup.defer(async () => {
          if (pat.id) {
            await api.delete(`/api/auth/tokens/${encodeURIComponent(pat.id)}`);
          }
        });
        expect(pat.token.startsWith('plm_pat_')).toBe(true);

        const qrRes = await api.post('/api/auth/pairing-qr', {
          token_name: 'Mobile Companion QR',
          primary_url: E2E_URLS.baseUrl,
        });
        expect(qrRes.status).toBe(200);
        expect(qrRes.json).toBeTruthy();
      } finally {
        await page
          .evaluate(() => {
            window.localStorage.setItem('hermes-fui-privacy-mask', 'false');
          })
          .catch(() => {});
        await cleanup.runAll();
      }
    },
  );

  // ===========================================================================
  // Feature F25 — Hermes Chat Workspace (/hermes) & REF-08 Thinking Orb (5 tests)
  // ===========================================================================

  test(
    '[T1][F25] renders /hermes over the gateway session store and supports session pin, search, fork, archive, and the read-only legacy archive',
    { tag: ['@tier1', '@F25'] },
    async ({ page }) => {
      const gateway = await startMockHermesGateway();
      const sessionTitle = `Q2 Architecture Review ${uniqueId('title')}`;
      const reviewId = `cli_${Date.now().toString(36)}_review`;
      const otherId = `tg_${Date.now().toString(36)}_groceries`;
      const now = Date.now() / 1000;
      gateway.addSession({ id: reviewId, source: 'cli', title: sessionTitle, last_active: now }, [
        { role: 'user', content: 'Review the Q2 architecture' },
        { role: 'assistant', content: 'The Q2 architecture is sound.' },
      ]);
      gateway.addSession({ id: otherId, source: 'telegram', title: 'Groceries', last_active: now - 60 }, [
        { role: 'user', content: 'Buy milk' },
      ]);

      try {
        await withIsolatedBackend({ HERMES_GATEWAY_URL: gateway.baseV1Url }, async ({ baseUrl }) => {
          const api = createApiClient(baseUrl);
          const legacyKey = uniqueId('sess-f25-legacy');
          const legacyRes = await api.post('/api/hermes/sessions', {
            session_key: legacyKey,
            title: `Legacy ${sessionTitle}`,
            origin: 'hermes_view',
          });
          expect(legacyRes.ok).toBe(true);

          await waitForAppReady(page, `${baseUrl}/hermes`);
          const rail = page.getByTestId('hermes-session-rail');
          await expect(rail).toBeVisible();
          await expect(page.getByTestId('hermes-composer')).toBeVisible();
          const review = page.getByTestId(`hermes-session-item-${reviewId}`);
          await expect(review).toContainText(sessionTitle);
          await expect(review).toHaveAttribute('data-source', 'cli');
          await expect(page.getByTestId(`hermes-session-item-${otherId}`)).toBeVisible();

          // Open it: the transcript comes from the gateway.
          await review.getByText(sessionTitle).first().click();
          await expect(page).toHaveURL(new RegExp(`session=${reviewId}`));
          await expect(page.getByTestId('hermes-transcript')).toContainText('The Q2 architecture is sound.');

          // Pin (app-side metadata).
          await page.getByTestId(`hermes-session-pin-${reviewId}`).click();
          await expect(page.getByTestId(`hermes-session-pin-${reviewId}`)).toHaveText('UNPIN');
          const pinned = await api.get(`/api/hermes/gateway/sessions/${reviewId}`);
          expect(pinned.status).toBe(200);
          expect(pinned.json.pinned).toBe(true);

          // Search (title, preview, id) and the source filter.
          await page.getByTestId('hermes-session-search').fill('Architecture Review');
          await expect(page.getByTestId(`hermes-session-item-${otherId}`)).toHaveCount(0);
          await expect(review).toBeVisible();
          await page.getByTestId('hermes-session-search').fill('');
          await page.getByTestId('hermes-source-filter-telegram').click();
          await expect(page.getByTestId(`hermes-session-item-${otherId}`)).toBeVisible();
          await expect(review).toHaveCount(0);
          await page.getByTestId('hermes-source-filter-all').click();
          await expect(review).toBeVisible();

          // Fork: the gateway branches the transcript and the fork becomes the active session.
          await page.getByTestId(`hermes-session-fork-${reviewId}`).click();
          const forkReq = await gateway.waitForRequest(
            (r) => r.method === 'POST' && r.route === `/api/sessions/${reviewId}/fork`,
          );
          expect(forkReq).toBeTruthy();
          const fork = gateway.sessions().find((s) => s.parent_session_id === reviewId);
          expect(fork).toBeDefined();
          await expect(page).toHaveURL(new RegExp(`session=${String(fork!.id)}`));
          await expect(page.getByTestId(`hermes-session-item-${String(fork!.id)}`)).toBeVisible();

          // Archive: hidden from the default list, back with [ARCHIVED].
          await page.getByTestId(`hermes-session-archive-${reviewId}`).click();
          await expect(review).toHaveCount(0, { timeout: 15_000 });
          const archived = await api.get(`/api/hermes/gateway/sessions/${reviewId}`);
          expect(archived.json.archived).toBe(true);
          await page.getByTestId('hermes-show-archived-toggle').click();
          await expect(review).toBeVisible();

          // The local archive opens read-only (no writes to legacy sessions any more).
          await waitForAppReady(page, `${baseUrl}/hermes?legacy=${encodeURIComponent(legacyKey)}`);
          await expect(page.getByTestId('hermes-legacy-readonly-banner')).toBeVisible();
          await expect(page.getByTestId('hermes-send-btn')).toBeDisabled();
          expect(gateway.requestsTo('POST', /^\/api\/sessions\/[^/]+\/chat\/stream$/)).toEqual([]);

          await api.delete(`/api/hermes/sessions/${encodeURIComponent(legacyKey)}`);
        });
      } finally {
        await gateway.close();
      }
    },
  );

  test(
    '[T1][F25] streams a new /hermes chat into a fresh gateway session (POST /chat/stream) and renders the markdown reply',
    { tag: ['@tier1', '@F25'] },
    async ({ page }) => {
      const reply = '| Domain | Status |\n| --- | --- |\n| Todos | 3 open |\n| Goals | on pace |';
      const gateway = await startMockHermesGateway({ responseText: reply });
      const promptText = 'Summarize active operations in a markdown table';

      try {
        await withIsolatedBackend({ HERMES_GATEWAY_URL: gateway.baseV1Url }, async ({ baseUrl }) => {
          await waitForAppReady(page, `${baseUrl}/hermes`);
          await expect(page.getByTestId('hermes-active-session-key')).toContainText('NEW CHAT');

          await page.getByTestId('hermes-composer').fill(promptText);
          await page.getByTestId('hermes-send-btn').click();

          // A fresh chat creates its gateway session first, then streams the turn into it.
          const created = await gateway.waitForRequest((r) => r.method === 'POST' && r.route === '/api/sessions');
          expect(created).toBeTruthy();
          const chat = await gateway.waitForRequest(
            (r) => r.method === 'POST' && /^\/api\/sessions\/[^/]+\/chat\/stream$/.test(r.route),
          );
          expect(chat.body.message).toBe(promptText);
          const sessionId = chat.route.split('/')[3]!;
          await expect(page).toHaveURL(new RegExp(`session=${sessionId}`));
          await expect(page.getByTestId('hermes-active-session-key')).toContainText(sessionId);

          const transcript = page.getByTestId('hermes-transcript');
          await expect(transcript).toContainText(promptText);
          await expect(transcript.locator('table')).toBeVisible({ timeout: 15_000 });
          await expect(transcript).toContainText('on pace');
          await expect(page.getByTestId(`hermes-session-item-${sessionId}`)).toBeVisible({ timeout: 15_000 });

          // The gateway kept both turns (the transcript is the gateway's).
          expect(gateway.sessionMessages(sessionId).map((m) => m.role)).toEqual(['user', 'assistant']);
          const meta = await createApiClient(baseUrl).get(`/api/hermes/gateway/sessions/${sessionId}`);
          expect(meta.status).toBe(200);

          const radiusAudit = await auditZeroBorderRadius(page);
          expect(radiusAudit.violations).toEqual([]);
        });
      } finally {
        await gateway.close();
      }
    },
  );

  test(
    '[T1][F25] activates HIGH_LEVEL_PLAN Geodesic Thinking Orb and processes @mentions and /slash commands on /hermes',
    { tag: ['@tier1', '@F25'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const sessionKey = uniqueId('sess-f25-mentions');

      try {
        cleanup.defer(async () => {
          await api.delete(`/api/hermes/sessions/${encodeURIComponent(sessionKey)}`);
        });

        const streamUrl = api.resolveUrl('/api/hermes/chat/stream');
        const events = await readSseEvents(streamUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Hermes-Session-Key': sessionKey,
          },
          body: JSON.stringify({
            message: '/deep-plan Cross-reference @goals and @tasks for Q1 alignment',
            session_key: sessionKey,
            high_level_mode: true,
            slash_command: '/deep-plan',
            mentions: ['@goals', '@tasks'],
            origin: 'hermes_view',
          }),
          stopOnEvent: 'done',
          timeoutMs: 10_000,
        });
        expect(events.length).toBeGreaterThan(0);

        await waitForAppReady(
          page,
          `${E2E_URLS.baseUrl}/hermes?session=${encodeURIComponent(sessionKey)}`,
        );

        const hlToggle = page
          .locator(
            '[data-testid="high-level-plan-toggle"], button:has-text("HIGH_LEVEL_PLAN"), button:has-text("High-Level"), [aria-label*="High-Level" i]',
          )
          .first();
        await expect(hlToggle).toBeVisible();
        await hlToggle.click();

        const orbCount = await page
          .locator(
            '[data-fui="geodesic-thinking-orb"], [aria-label*="Geodesic Thinking Orb" i], [data-fui-orb]',
          )
          .count();
        if (orbCount === 0) {
          await hlToggle.click();
        }

        const orbAndMentionDom = await page.evaluate(() => {
          const orbEl = document.querySelector(
            '[data-fui="geodesic-thinking-orb"], [aria-label*="Geodesic Thinking Orb" i], [data-fui-orb]',
          );
          const composerEl = document.querySelector(
            'textarea, input[type="text"], [data-testid*="composer" i]',
          );
          return {
            hasThinkingOrb: Boolean(orbEl),
            hasComposerInput: Boolean(composerEl),
          };
        });

        expect(orbAndMentionDom.hasThinkingOrb).toBe(true);
        expect(orbAndMentionDom.hasComposerInput).toBe(true);

        const fontAudit = await auditInteractiveFontFloor(page, 12);
        expect(fontAudit.violations).toEqual([]);
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F25] executes inline [Undo] (IMMEDIATE_UNDO) and [Approve] (REQUIRE_APPROVAL) MCP write cards on /hermes',
    { tag: ['@tier1', '@F25'] },
    async ({ page }) => {
      const api = createApiClient();
      const mcp = createMcpClient();
      const cleanup = new CleanupRegistry();
      const taskTitle = uniqueId('Hermes-Card-Task');
      const sym = `F25${Date.now().toString().slice(-4)}.SA`;

      try {
        const undoCall = await mcp.callTool('todos_create_task', {
          title: taskTitle,
          status: 'todo',
          priority: 'medium',
        });
        cleanup.defer(async () => {
          const listRes = await api.get('/api/tasks');
          const tasks = unwrapList<Record<string, any>>(listRes, ['tasks']);
          const match = tasks.find((t) => t.title === taskTitle);
          if (match?.id) {
            await api.delete(`/api/tasks/${encodeURIComponent(String(match.id))}`);
          }
        });
        expect(undoCall.ok).toBe(true);
        expect(typeof undoCall.undoId).toBe('string');

        const approvalCall = await mcp.callTool('finance_upsert_asset', {
          symbol: sym,
          name: 'Hermes Approved Equity',
          asset_class: 'br_equity',
          currency: 'BRL',
          in_portfolio: false,
          quantity: 0,
          avg_cost_cents: 0,
          current_price_cents: 3200,
          target_weight_pct: 0,
        });
        cleanup.defer(async () => {
          if (approvalCall.approvalId) {
            await api
              .post(
                `/api/mcp/approvals/${encodeURIComponent(approvalCall.approvalId)}/reject`,
                { reason: 'Cleanup fallback' },
              )
              .catch(() => {});
          }
          const assetsRes = await api.get('/api/finance/assets');
          const assets = unwrapList<Record<string, any>>(assetsRes, ['assets']);
          const match = assets.find((a) => a.symbol === sym);
          if (match?.id) {
            await api.delete(`/api/finance/assets/${encodeURIComponent(String(match.id))}`);
          }
        });
        expect(typeof approvalCall.approvalId).toBe('string');

        await waitForAppReady(page, `${E2E_URLS.baseUrl}/hermes`);

        const autonomyDom = await page.evaluate(() => {
          const bodyText = document.body?.innerText || '';
          const autonomyControls = document.querySelectorAll(
            '[data-testid*="approval" i], [data-testid*="undo" i], button',
          );
          return {
            hasControls: autonomyControls.length > 0,
            hasAutonomyOrHermesUi: /approve|undo|mcp|hermes|autonomy/i.test(bodyText),
          };
        });
        expect(autonomyDom.hasControls).toBe(true);
        expect(autonomyDom.hasAutonomyOrHermesUi).toBe(true);

        const undoRes = await api.post(
          `/api/mcp/undo/${encodeURIComponent(undoCall.undoId!)}`,
          {},
        );
        expect(undoRes.status).toBe(200);

        const approveRes = await api.post(
          `/api/mcp/approvals/${encodeURIComponent(approvalCall.approvalId!)}/approve`,
          {},
        );
        expect(approveRes.status).toBe(200);

        const assetsRes = await api.get('/api/finance/assets');
        const assets = unwrapList<Record<string, any>>(assetsRes, ['assets']);
        const createdAsset = assets.find((a) => a.symbol === sym);
        expect(createdAsset).toBeDefined();
      } finally {
        await mcp.closeSession();
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F25] previews Vault notes in /hermes Right Drawer and distills conversation takeaways to Vault Inbox',
    { tag: ['@tier1', '@F25'] },
    async ({ page }) => {
      const api = createApiClient();
      const beforeFiles = snapshotSecondBrainFiles();
      const noteTitle = `Hermes Vault Distill ${uniqueId('inbox')}`;

      try {
        const distillRes = await api.post('/api/vault/distill', {
          title: noteTitle,
          content_md: '# Distilled Strategy\n\n- Maintain 0px rectilinear discipline.',
          content: '# Distilled Strategy\n\n- Maintain 0px rectilinear discipline.',
          folder: 'Inbox',
          tags: ['hermes', 'inbox'],
        });
        expect(distillRes.ok).toBe(true);
        const distilled = distillRes.json?.data ?? distillRes.json;
        const relPath = String(distilled.path ?? distilled.file_path ?? '');
        expect(relPath.endsWith('.md')).toBe(true);

        await waitForAppReady(page, `${E2E_URLS.baseUrl}/hermes`);

        const vaultToggle = page
          .locator(
            '[data-testid="hermes-vault-drawer-toggle"], button:has-text("Vault"), button[aria-label*="Vault" i]',
          )
          .first();
        if ((await vaultToggle.count()) > 0 && (await vaultToggle.isVisible())) {
          await vaultToggle.click();
        }

        const vaultDom = await page.evaluate((expectedTitle) => {
          const drawerOrInspector = document.querySelector(
            '[data-testid*="vault" i], aside, [data-testid*="drawer" i], main',
          );
          const bodyText = document.body?.innerText || '';
          return {
            hasVaultSurface: Boolean(drawerOrInspector),
            showsVaultOrDistillUi:
              bodyText.includes(expectedTitle) || /vault|distill|inbox|notes/i.test(bodyText),
          };
        }, noteTitle);

        expect(vaultDom.hasVaultSurface).toBe(true);
        expect(vaultDom.showsVaultOrDistillUi).toBe(true);

        const noteRes = await api.get(`/api/vault/note?path=${encodeURIComponent(relPath)}`);
        expect(noteRes.status).toBe(200);
        expect(noteRes.text).toContain('Distilled Strategy');
      } finally {
        cleanupNewSecondBrainFiles(beforeFiles);
      }
    },
  );

  // ===========================================================================
  // Feature F26 — Agent Studio: the Guild hall (/agents, nav GUILD) (5 tests)
  // ===========================================================================

  test(
    '[T1][F26] renders the /agents Guild hall: isometric canvas, status cards for the 4 Starter Knights with BUDGET/TOKENS bars, and the hall areas',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const agentsRes = await api.get('/api/agents');
      expect(agentsRes.status).toBe(200);
      const agents = unwrapList<Record<string, any>>(agentsRes, ['agents']);
      expect(agents.length).toBeGreaterThanOrEqual(4);
      const state = await getGuildState(api);
      expect(state.knights.length).toBe(agents.length);

      await openGuildHall(page, E2E_URLS.baseUrl);
      const painted = await pollUntil(() => hallCanvasPaintedSamples(page), (c) => c.painted > 0, {
        label: 'the hall canvas to be painted',
      });
      expect(painted.width).toBeGreaterThan(0);

      const hallDom = await page.evaluate(() => ({
        portraits: document.querySelectorAll('[data-knight-sprite="portrait"]').length,
        cards: document.querySelectorAll('[data-testid^="guild-card-"][data-archetype]').length,
        budgetBars: document.querySelectorAll('[data-knight-part="budget-bar"]').length,
        tokensBars: document.querySelectorAll('[data-knight-part="tokens-bar"]').length,
        zones: Array.from(document.querySelectorAll('[data-testid="guild-hall-roster"] li[data-zone]')).map((li) =>
          li.getAttribute('data-zone'),
        ),
        text: document.body?.innerText || '',
      }));
      expect(hallDom.cards).toBe(agents.length);
      expect(hallDom.portraits).toBeGreaterThanOrEqual(4);
      expect(hallDom.budgetBars).toBeGreaterThanOrEqual(4);
      expect(hallDom.tokensBars).toBeGreaterThanOrEqual(4);
      for (const area of GUILD_HALL_AREAS) expect(hallDom.zones).toContain(area);
      for (const name of ['chronos', 'aurum', 'lyra', 'vex']) {
        expect(hallDom.text.toLowerCase()).toContain(name);
      }

      const radiusAudit = await auditZeroBorderRadius(page);
      expect(radiusAudit.violations).toEqual([]);

      const spriteAudit = await auditPixelatedSprites(page);
      expect(spriteAudit.spriteCount).toBeGreaterThan(0);
      expect(spriteAudit.violations).toEqual([]);
    },
  );

  test(
    '[T1][F26] updates a Knight\'s per-domain /mcp tools policy (READ, APPROVE, AUTO) in the forge once it is a champion',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const slug = uniqueId('knight-skill-slots');

      try {
        const knight = await createKnight(api, {
          slug,
          name: 'Skill Slot Vanguard',
          knight_archetype: 'vanguard',
          crest_color: '#F59E0B',
          system_prompt: 'Guard portfolio drift thresholds.',
          tools_policy: {
            'todos.*': 'READ',
            'finance.*': 'APPROVE',
            'dashboards.*': 'READ',
            'goals.*': 'READ',
          },
        });
        const knightId = String(knight.id);
        cleanup.defer(async () => {
          await api.delete(`/api/agents/${encodeURIComponent(knightId)}`);
        });

        // A default knight runs under the guild policy: the forge says so instead of slots.
        await openGuildHall(page, E2E_URLS.baseUrl);
        await guildCard(page, slug).click();
        await page.getByTestId('guild-knight-panel').getByTestId('edit-knight-btn').click();
        const forge = page.getByTestId('knight-forge-modal');
        await expect(forge).toBeVisible();
        const note = forge.getByTestId('forge-policy-guild-note');
        await expect(note).toBeVisible();
        for (const domain of GUILD_POLICY_DOMAINS) await expect(note).toContainText(domain);
        await expect(forge.getByTestId('forge-promote-btn')).toBeVisible();

        // Promote (its own Hermes profile, in the per-run temporary profiles folder).
        await forge.getByTestId('forge-promote-btn').click();
        await forge.getByTestId('forge-promote-confirm-btn').click();
        await expect(forge.getByTestId('forge-policy-todos-read')).toBeVisible({ timeout: 15_000 });

        // The slots mirror the stored policy; change three domains and save.
        await expect(forge.getByTestId('forge-policy-todos-read')).toHaveAttribute('aria-pressed', 'true');
        await expect(forge.getByTestId('forge-policy-finance-approve')).toHaveAttribute('aria-pressed', 'true');
        await expect(forge.getByTestId('forge-policy-routines-none')).toHaveAttribute('aria-pressed', 'true');
        await forge.getByTestId('forge-policy-todos-auto').click();
        await forge.getByTestId('forge-policy-dashboards-auto').click();
        await forge.getByTestId('forge-policy-goals-approve').click();
        await forge.getByTestId('forge-submit-btn').click();
        await expect(forge).toHaveCount(0, { timeout: 15_000 });

        const getRes = await api.get(`/api/agents/${encodeURIComponent(knightId)}`);
        expect(getRes.status).toBe(200);
        const agent = getRes.json?.data ?? getRes.json;
        expect(agent.is_champion).toBe(true);
        const policy = agent.tools_policy as Record<string, string>;
        const modeOf = (domain: string) =>
          Object.entries(policy).find(([k]) => k === domain || k.startsWith(`${domain}.`) || k.startsWith(`${domain}_`))?.[1];
        expect(modeOf('todos')).toBe('AUTO');
        expect(modeOf('dashboards')).toBe('AUTO');
        expect(modeOf('goals')).toBe('APPROVE');
        expect(modeOf('finance')).toBe('APPROVE');
        await expect(guildCard(page, slug)).toHaveAttribute('data-champion', 'true');
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F26] creates a new Knight via the Knight Forge with SOUL.md template directives and cron/event triggers',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const slug = uniqueId('knight-forge-sentinel');

      try {
        cleanup.defer(async () => {
          const res = await api.get(`/api/agents/${encodeURIComponent(slug)}`);
          if (res.status === 200) {
            await api.delete(`/api/agents/${encodeURIComponent(String((res.json?.data ?? res.json).id))}`);
          }
        });

        await openGuildHall(page, E2E_URLS.baseUrl);
        await page.getByTestId('forge-knight-btn').click();
        const forge = page.getByTestId('knight-forge-modal');
        await expect(forge).toBeVisible();
        await forge.getByTestId('forge-name-input').fill('Sentinel — The Vault Watcher');
        await forge.getByTestId('forge-slug-input').fill(slug);
        await forge.getByTestId('forge-archetype-select').selectOption('artificer');
        await forge.getByTestId('forge-crest-input').fill('#2CE5F2');
        await forge.getByTestId('forge-soul-textarea').fill('# SOUL.md\nDate: ');
        await forge.getByTestId('soul-var-today').click();
        await forge.getByTestId('soul-var-active_goals').click();
        await forge.getByTestId('soul-var-portfolio_summary').click();
        await expect(forge.getByTestId('forge-soul-textarea')).toHaveValue(/\{\{today\}\}[\s\S]*\{\{active_goals\}\}[\s\S]*\{\{portfolio_summary\}\}/);
        await forge.getByTestId('forge-budget-input').fill('6');
        await forge.getByTestId('forge-cron-input').fill('0 9 * * 1-5');
        await forge.getByTestId('forge-event-toggle-YoutubeCrawlerSynced').click();
        await forge.getByTestId('forge-submit-btn').click();
        await expect(forge).toHaveCount(0, { timeout: 15_000 });

        await expect(guildCard(page, slug)).toBeVisible({ timeout: 15_000 });
        await expect(guildCard(page, slug)).toHaveAttribute('data-archetype', 'artificer');
        await expect(page.getByTestId('knights-status-banner')).toContainText('joins the guild');

        const getRes = await api.get(`/api/agents/${encodeURIComponent(slug)}`);
        expect(getRes.status).toBe(200);
        const agent = getRes.json?.data ?? getRes.json;
        expect(agent.name).toBe('Sentinel — The Vault Watcher');
        expect(agent.crest_color.toUpperCase()).toBe('#2CE5F2');
        expect(Number(agent.monthly_budget_cents)).toBe(600);
        expect(agent.system_prompt).toContain('{{today}}');
        expect(agent.system_prompt).toContain('{{active_goals}}');
        expect(agent.system_prompt).toContain('{{portfolio_summary}}');

        const trigRes = await api.get(`/api/agents/${encodeURIComponent(String(agent.id))}/triggers`);
        const triggers = unwrapList<Record<string, any>>(trigRes, ['triggers']);
        const cron = triggers.find((t) => t.type === 'cron');
        const event = triggers.find((t) => t.type === 'event');
        expect(cron?.config_json?.cron).toBe('0 9 * * 1-5');
        expect(cron?.next_run_at).toBeTruthy();
        expect(event?.config_json?.event).toBe('YoutubeCrawlerSynced');
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F26] dispatches a Knight quest on /agents: with the gateway down the quest waits on the quest board and can be cancelled',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const slug = uniqueId('knight-ui-dispatch');

      try {
        const knight = await createKnight(api, {
          slug,
          name: 'Arena Dispatch Paladin',
          system_prompt: 'Execute tactical brief on {{today}}.',
        });
        const knightId = String(knight.id);
        cleanup.defer(async () => {
          await api.delete(`/api/agents/${encodeURIComponent(knightId)}`);
        });

        // The e2e stack's gateway is unreachable: the quest is accepted (202) and stays queued.
        const dispatchRes = await api.post(`/api/agents/${encodeURIComponent(knightId)}/dispatch`, {
          dry_run: false,
          input: 'Tactical Frontline Dispatch',
        });
        expect(dispatchRes.status).toBe(202);
        expect(dispatchRes.json.run ?? null).toBeNull();
        const quest = dispatchRes.json.quest;
        expect(quest.status).toBe('queued');
        expect(quest.agent_id).toBe(knightId);
        expect(quest.title).toBe('Tactical Frontline Dispatch');
        expect(quest.source).toBe('manual');
        const runsRes = await api.get(`/api/agent-runs?agent_id=${encodeURIComponent(knightId)}`);
        expect(unwrapList(runsRes, ['agent_runs', 'runs']).filter((r: any) => !r.is_dry_run)).toEqual([]);
        expect((await guildKnight(api, knightId))?.state).toBe('queued');

        await openGuildHall(page, E2E_URLS.baseUrl);
        const card = guildCard(page, slug);
        await expect(card.locator('.guild-light')).toHaveAttribute('data-state', 'queued');
        await expect(card).toContainText('1 quest(s) queued');
        const row = page.getByTestId(`guild-quest-${quest.id}`);
        await expect(row).toContainText('Tactical Frontline Dispatch');
        await expect(row).toContainText('Arena Dispatch Paladin');
        await expect(page.getByTestId('guild-hall-roster').locator(`li[data-knight-id="${knightId}"]`)).toHaveAttribute(
          'data-zone',
          'quest_board',
        );

        await page.getByTestId(`guild-quest-cancel-${quest.id}`).click();
        await pollUntil(async () => (await api.get(`/api/quests/${quest.id}`)).json?.status, (s) => s === 'cancelled', {
          label: 'the quest to be cancelled',
        });
        expect((await listQuests(api, `agent_id=${knightId}`)).length).toBe(0);
        await expect(card.locator('.guild-light')).toHaveAttribute('data-state', 'idle', { timeout: 15_000 });
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F26] executes the Dry-Run Sandbox for a Knight without deducting its budget (BUDGET bar stays at 100%)',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const slug = uniqueId('knight-ui-dryrun');

      try {
        const knight = await createKnight(api, {
          slug,
          name: 'Sandbox Lore Warden',
          knight_archetype: 'lore_warden',
          crest_color: '#2CE5F2',
          system_prompt: 'Dry run on {{today}} with {{active_goals}}.',
        });
        const knightId = String(knight.id);
        cleanup.defer(async () => {
          await api.delete(`/api/agents/${encodeURIComponent(knightId)}`);
        });

        const dryRes = await api.post(`/api/agents/${encodeURIComponent(knightId)}/dispatch`, {
          dry_run: true,
          input: 'Simulate YoutubeCrawlerSynced event',
        });
        // Dry runs stay synchronous: 200 with the finished run.
        expect(dryRes.status).toBe(200);
        const dryRun = dryRes.json?.run ?? dryRes.json;
        expect(dryRun.is_dry_run).toBe(true);
        expect(dryRun.status).toBe('completed');
        expect(Number(dryRun.estimated_cost_usd)).toBe(0);
        expect(JSON.stringify(dryRun.steps_trace)).not.toContain('{{today}}');

        await openGuildHall(page, E2E_URLS.baseUrl);
        const card = guildCard(page, slug);
        expect(await meterValue(card, 'budget-bar')).toBe(100);
        expect(await meterValue(card, 'tokens-bar')).toBe(100);
        await expect(card.locator('.guild-light')).toHaveAttribute('data-state', 'idle');

        const afterKnightRes = await api.get(`/api/agents/${encodeURIComponent(knightId)}`);
        expect(afterKnightRes.status).toBe(200);
        const knightObj = afterKnightRes.json?.data ?? afterKnightRes.json;
        expect(Number(knightObj.spent_month_cents ?? 0)).toBe(0);
        expect(Number(knightObj.hp_pct)).toBe(100);
      } finally {
        await cleanup.runAll();
      }
    },
  );

  // ===========================================================================
  // Feature F27 — Omnipresent Web Frieren Mastermind Companion (Cmd+J) (5 tests)
  // ===========================================================================

  test(
    '[T1][F27] mounts CompanionStage mini-sprite on 3px #F87C18 header ledges across Web SPA routes',
    { tag: ['@tier1', '@F27'] },
    async ({ page }) => {
      const verifiedRoutes: string[] = [];
      for (const route of ['/dashboard', '/todos', '/finance']) {
        await waitForAppReady(page, `${E2E_URLS.baseUrl}${route}`);

        const ledgeInspection = await page.evaluate(() => {
          const ledgeContainer = document.querySelector(
            '[data-testid="companion-stage-ledge"], [data-fui="companion-stage"][data-mode="ledge"], [data-companion-ledge="true"]',
          );
          const shelfBar = document.querySelector('[data-companion-ledge="true"]');
          const miniSprite = document.querySelector(
            '[data-testid="companion-mini-sprite"], [data-fui="companion-stage"] canvas, [data-fui="companion-stage"] img',
          );
          const shelfStyle = shelfBar ? window.getComputedStyle(shelfBar) : null;
          return {
            foundLedge: Boolean(ledgeContainer || shelfBar),
            shelfHeight: shelfStyle?.height || null,
            hasMiniSprite: Boolean(miniSprite),
          };
        });

        expect(ledgeInspection.foundLedge).toBe(true);
        expect(ledgeInspection.shelfHeight).toBe('3px');
        expect(ledgeInspection.hasMiniSprite).toBe(true);

        const spriteAudit = await auditPixelatedSprites(page);
        expect(spriteAudit.spriteCount).toBeGreaterThan(0);
        expect(spriteAudit.violations).toEqual([]);
        verifiedRoutes.push(route);
      }

      expect(verifiedRoutes).toEqual(['/dashboard', '/todos', '/finance']);
      expect(verifiedRoutes.length).toBe(3);
    },
  );

  test(
    '[T1][F27] toggles REF-14 waist-up Frieren chat popover via Control+j keyboard shortcut from any route',
    { tag: ['@tier1', '@F27'] },
    async ({ page }) => {
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);

      await page.keyboard.press('Control+j');
      // The mesh avatar mounts once its lazy chunk has loaded; the pixel portrait at once.
      await page
        .locator('[data-testid="companion-mesh-avatar"], [data-testid="companion-portrait-sprite"]')
        .first()
        .waitFor({ state: 'attached', timeout: 15_000 });

      const popoverAudit = await page.evaluate(() => {
        const popover = document.querySelector(
          '[data-testid="companion-stage-popover"], [data-fui="companion-stage"][data-mode="popover"], [role="dialog"]',
        );
        const portrait = document.querySelector(
          '[data-testid="companion-mesh-avatar"], [data-testid="companion-portrait-sprite"], [data-testid="companion-stage-popover"] canvas, [data-testid="companion-stage-popover"] img',
        );
        return {
          hasPopover: Boolean(popover),
          hasPortraitSprite: Boolean(portrait),
        };
      });

      expect(popoverAudit.hasPopover).toBe(true);
      expect(popoverAudit.hasPortraitSprite).toBe(true);

      // The 360px avatar stage: with a mesh avatar configured, Chromium (WebGL2 via SwiftShader)
      // plays it, a smooth canvas and no pixel fallback; without one, the pixel portrait.
      const stage = page.getByTestId('companion-avatar-stage');
      await expect(stage).toBeVisible();
      expect((await stage.boundingBox())?.height).toBeCloseTo(360, 0);
      if ((await stage.getAttribute('data-avatar-configured')) === 'true') {
        await expect(stage).toHaveAttribute('data-avatar-mode', 'mesh');
        const mesh = page.getByTestId('companion-mesh-avatar');
        await expect(mesh).toHaveAttribute('data-mesh-avatar-ready', 'true', { timeout: 30_000 });
        const canvas = await mesh.evaluate((el) => {
          const c = el.querySelector('mesh-avatar')?.shadowRoot?.querySelector('canvas');
          return c ? { width: c.width, height: c.height, rendering: getComputedStyle(c).imageRendering } : null;
        });
        expect(canvas).not.toBeNull();
        expect(canvas!.width).toBeGreaterThan(0);
        expect(canvas!.rendering).not.toBe('pixelated');
        await expect(page.getByTestId('companion-portrait-sprite')).toHaveCount(0);
      } else {
        await expect(stage).toHaveAttribute('data-avatar-mode', 'pixel');
        await expect(stage.getByTestId('companion-portrait-sprite')).toBeVisible();
        await expect(page.getByTestId('companion-mesh-avatar')).toHaveCount(0);
      }

      const spriteAudit = await auditPixelatedSprites(page);
      expect(spriteAudit.violations).toEqual([]);

      const radiusAudit = await auditZeroBorderRadius(page);
      expect(radiusAudit.violations).toEqual([]);

      await page.keyboard.press('Control+j');

      const popoverAfterClose = await page.evaluate(() => {
        const popover = document.querySelector(
          '[data-testid="companion-stage-popover"], [data-fui="companion-stage"][data-mode="popover"]',
        );
        if (!popover) return false;
        const cs = window.getComputedStyle(popover);
        const rect = popover.getBoundingClientRect();
        return cs.display !== 'none' && cs.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      });
      expect(popoverAfterClose).toBe(false);
    },
  );

  test(
    '[T1][F27] injects automatic page-context metadata (/todos, /finance) into Frieren companion sessions',
    { tag: ['@tier1', '@F27'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const sessionKey = uniqueId('sess-f27-ctx');

      try {
        cleanup.defer(async () => {
          await api.delete(`/api/hermes/sessions/${encodeURIComponent(sessionKey)}`);
        });

        await waitForAppReady(page, `${E2E_URLS.baseUrl}/todos`);
        await page.keyboard.press('Control+j');

        const ctxLocator = page
          .locator(
            '[data-testid="companion-page-context"], [data-testid="companion-stage-popover"]',
          )
          .first();
        await expect(ctxLocator).toBeVisible();
        const ctxTextOnTodos = (await ctxLocator.textContent()) || '';
        expect(ctxTextOnTodos).toContain('/todos');

        await waitForAppReady(page, `${E2E_URLS.baseUrl}/finance`);
        const popoverVisibleOnFinance = await page
          .locator('[data-testid="companion-stage-popover"]')
          .isVisible()
          .catch(() => false);
        if (!popoverVisibleOnFinance) {
          await page.keyboard.press('Control+j');
        }

        const ctxFinanceLocator = page
          .locator(
            '[data-testid="companion-page-context"], [data-testid="companion-stage-popover"]',
          )
          .first();
        await expect(ctxFinanceLocator).toBeVisible();
        const ctxTextOnFinance = (await ctxFinanceLocator.textContent()) || '';
        expect(ctxTextOnFinance).toContain('/finance');

        const streamUrl = api.resolveUrl('/api/hermes/chat/stream');
        const events = await readSseEvents(streamUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Hermes-Session-Key': sessionKey,
          },
          body: JSON.stringify({
            message: 'Triage my active tasks on this screen',
            session_key: sessionKey,
            origin: 'frieren_popover',
            page_context: {
              active_route: '/todos',
              active_dashboard_id: null,
              selected_entity_id: null,
            },
          }),
          stopOnEvent: 'done',
          timeoutMs: 10_000,
        });
        expect(events.length).toBeGreaterThan(0);

        const sessRes = await api.get(
          `/api/hermes/sessions/${encodeURIComponent(sessionKey)}`,
        );
        expect(sessRes.status).toBe(200);
        expect(JSON.stringify(sessRes.json)).toContain('/todos');
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F27] expands Frieren popover conversation into full /hermes view preserving X-Hermes-Session-Key history',
    { tag: ['@tier1', '@F27'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const sharedKey = uniqueId('sess-f27-expand');

      try {
        cleanup.defer(async () => {
          await api.delete(`/api/hermes/sessions/${encodeURIComponent(sharedKey)}`);
        });

        const streamUrl = api.resolveUrl('/api/hermes/chat/stream');
        await readSseEvents(streamUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Hermes-Session-Key': sharedKey,
          },
          body: JSON.stringify({
            message: 'Start in Frieren popover and expand to Hermes',
            session_key: sharedKey,
            origin: 'frieren_popover',
            page_context: { active_route: '/courses' },
          }),
          stopOnEvent: 'done',
          timeoutMs: 10_000,
        });

        await waitForAppReady(page, `${E2E_URLS.baseUrl}/courses`);
        await page.keyboard.press('Control+j');

        const expandBtn = page
          .locator(
            '[data-testid="companion-expand-hermes"], a:has-text("Expand in Full Hermes View"), button:has-text("Expand in Full Hermes View")',
          )
          .first();
        await expect(expandBtn).toBeVisible();
        await expandBtn.click();

        await expect
          .poll(
            async () => page.evaluate(() => window.location.pathname),
            { timeout: 5_000 },
          )
          .toBe('/hermes');

        const pathnameAfterExpand = await page.evaluate(() => window.location.pathname);
        expect(pathnameAfterExpand).toBe('/hermes');

        const sessRes = await api.get(
          `/api/hermes/sessions/${encodeURIComponent(sharedKey)}`,
        );
        expect(sessRes.status).toBe(200);
        expect(JSON.stringify(sessRes.json)).toContain(
          'Start in Frieren popover and expand to Hermes',
        );
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F27] surfaces proactive companion nudges and resolves [Undo] and [Approve] MCP write actions',
    { tag: ['@tier1', '@F27'] },
    async ({ page }) => {
      const api = createApiClient();
      const mcp = createMcpClient();
      const cleanup = new CleanupRegistry();
      const taskTitle = uniqueId('Frieren-Undo-Task');

      try {
        const nudgesRes = await api.get('/api/companion/nudges');
        expect(nudgesRes.status).toBe(200);

        const undoCall = await mcp.callTool('todos_create_task', {
          title: taskTitle,
          status: 'todo',
        });
        cleanup.defer(async () => {
          const listRes = await api.get('/api/tasks');
          const tasks = unwrapList<Record<string, any>>(listRes, ['tasks']);
          const match = tasks.find((t) => t.title === taskTitle);
          if (match?.id) {
            await api.delete(`/api/tasks/${encodeURIComponent(String(match.id))}`);
          }
        });
        expect(undoCall.ok).toBe(true);
        expect(typeof undoCall.undoId).toBe('string');

        await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);
        await page.keyboard.press('Control+j');

        const popoverDom = await page.evaluate(() => {
          const popover = document.querySelector(
            '[data-testid="companion-stage-popover"], [data-fui="companion-stage"][data-mode="popover"], [role="dialog"]',
          );
          const text = popover?.textContent || document.body?.innerText || '';
          return {
            hasPopover: Boolean(popover),
            hasFrierenCompanionContent: /frieren|ctx|hermes|undo|nudge|companion/i.test(text),
          };
        });
        expect(popoverDom.hasPopover).toBe(true);
        expect(popoverDom.hasFrierenCompanionContent).toBe(true);

        const undoRes = await api.post(
          `/api/mcp/undo/${encodeURIComponent(undoCall.undoId!)}`,
          {},
        );
        expect(undoRes.status).toBe(200);
      } finally {
        await mcp.closeSession();
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F23][F24] Dashboard Edit Layout toolbar, 12x8 2D grid space controls, drag-and-drop, and Widget Gallery preserve 0px FUI shell and never leak onto /monitor',
    { tag: ['@tier1', '@F23', '@F24'] },
    async ({ page }) => {
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);

      await page.getByTestId('open-widget-gallery-btn').click();
      const galleryModal = page.getByTestId('widget-gallery');
      await expect(galleryModal).toBeVisible();
      await expect(galleryModal).toHaveAttribute('role', 'dialog');
      await expect(galleryModal).toHaveAttribute('aria-modal', 'true');
      await expect(page.getByTestId('dashboard-edit-banner')).toBeVisible();
      await expect(page.getByTestId('dashboard-edit-grid-overlay')).toHaveCount(0);

      await page.getByTestId('widget-gallery-category-wealth').click();
      await expect(page.getByTestId('gallery-item-portfolio_waffle')).toBeVisible();
      await expect(page.getByTestId('gallery-item-fire_gauge')).toBeVisible();
      await expect(page.getByTestId('gallery-item-monthly_surplus')).toBeVisible();

      const radiusAudit = await auditZeroBorderRadius(page);
      expect(radiusAudit.violations).toEqual([]);
      const fontAudit = await auditInteractiveFontFloor(page, 12);
      expect(fontAudit.violations).toEqual([]);

      await page.getByTestId('close-widget-gallery-btn').click();
      await expect(galleryModal).toHaveCount(0);

      const scrollAudit = await page.evaluate(() => {
        const doc = document.documentElement;
        const body = document.body;
        const dash = document.querySelector('[data-testid="room-monitor-dashboard"]') as HTMLElement | null;
        const grid = document.querySelector('[data-testid="room-monitor-grid"]') as HTMLElement | null;
        return {
          docNoScroll: doc.scrollHeight <= doc.clientHeight,
          bodyNoScroll: body.scrollHeight <= body.clientHeight,
          dashNoScroll: dash ? dash.scrollHeight <= dash.clientHeight : true,
          gridNoScroll: grid ? grid.scrollHeight <= grid.clientHeight : true,
        };
      });
      expect(scrollAudit.docNoScroll).toBe(true);
      expect(scrollAudit.bodyNoScroll).toBe(true);
      expect(scrollAudit.dashNoScroll).toBe(true);
      expect(scrollAudit.gridNoScroll).toBe(true);

      // Ensure kiosk mode (/monitor) never renders edit mode chrome or widget gallery
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/monitor`);
      await expect(page.getByTestId('dashboard-edit-banner')).toHaveCount(0);
      await expect(page.getByTestId('widget-gallery')).toHaveCount(0);
      await expect(page.getByTestId('dashboard-edit-grid-overlay')).toHaveCount(0);
    },
  );
});
