import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import {
  E2E_URLS,
  E2E_SHARED_MCP_TOKEN,
  GUILD_HALL_AREAS,
  GUILD_POLICY_DOMAINS,
  ensureStackReady,
  withIsolatedBackend,
  createApiClient,
  createMcpClient,
  readSseEvents,
  uniqueId,
  CleanupRegistry,
  startMockHermesGateway,
  resolveE2eHermesProfilesDir,
  waitForAppReady,
  auditZeroBorderRadius,
  auditInteractiveFontFloor,
  createKnight,
  getGuildState,
  guildKnight,
  listQuests,
  openGuildHall,
  guildCard,
  meterValue,
  hallCanvasPaintedSamples,
  pollUntil,
  waitForKnightRun,
  waitForRunStatus,
} from '../../harness';

/**
 * The Guild (`/agents`, alias `/knights`, nav label GUILD): the isometric hall, status cards, the
 * knight side panel, the quest board, the shrine and Config › GUILD, against the real knight flow
 * (quests → `POST /v1/runs` → run follower over the gateway's SSE events → telemetry). Gateway
 * flows run on an isolated backend pointed at the contract-faithful mock gateway; reduced motion
 * keeps the hall free of animation timing.
 */
test.describe('Tier 1 — Area B: The Guild hall, quests, shrine & guild policy (F10, F12, F26)', () => {
  test.beforeAll(async () => {
    await ensureStackReady();
  });

  test(
    '[T1][F26] renders the Guild hall canvas, one status card per knight with BUDGET/TOKENS bars, and a roster zone for every hall area',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const state = await getGuildState(api);
      const knights = state.knights as Array<Record<string, any>>;
      expect(knights.length).toBeGreaterThanOrEqual(4);

      // The sidebar entry is GUILD and leads to /agents.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await waitForAppReady(page, `${E2E_URLS.baseUrl}/dashboard`);
      const navLink = page.getByTestId('nav-link-guild');
      await expect(navLink).toBeVisible();
      await expect(navLink).toContainText('GUILD');
      await navLink.click();
      await expect(page).toHaveURL(/\/agents$/);

      await openGuildHall(page, E2E_URLS.baseUrl);
      // The canvas is laid out and painted (floor tiles, furniture, characters).
      const painted = await pollUntil(
        () => hallCanvasPaintedSamples(page),
        (s) => s.width > 0 && s.height > 0 && s.painted > 0,
        { label: 'the hall canvas to be painted' },
      );
      expect(painted.painted).toBeGreaterThan(0);

      await expect(page.getByTestId('guild-status-cards')).toBeVisible();
      for (const k of knights.slice(0, 12)) {
        const card = guildCard(page, k.slug);
        await expect(card).toBeVisible();
        await expect(card).toHaveAttribute('data-archetype', String(k.archetype));
        await expect(card).toHaveAttribute('data-champion', k.is_champion ? 'true' : 'false');
        await expect(card.locator('[data-knight-sprite="portrait"] img')).toHaveCount(1);
        expect(await meterValue(card, 'budget-bar')).toBe(Math.round(Number(k.budget_left_pct)));
        expect(await meterValue(card, 'tokens-bar')).toBe(Math.round(Number(k.tokens_left_pct)));
        await expect(card.locator('.guild-light')).toHaveAttribute('data-state', String(k.state));
      }
      await expect(page.locator('[data-knight-part="budget-bar"]')).toHaveCount(knights.length);
      await expect(page.locator('[data-knight-part="tokens-bar"]')).toHaveCount(knights.length);

      // The hidden roster mirrors the canvas for keyboards / screen readers: every knight and area.
      const roster = page.getByTestId('guild-hall-roster');
      for (const area of GUILD_HALL_AREAS) {
        await expect(roster.locator(`li[data-zone="${area}"]:not([data-knight-id]):not([data-visitor-id])`)).toHaveCount(1);
      }
      await expect(roster.locator('li[data-knight-id]')).toHaveCount(knights.length);

      // Camera controls answer without leaving the page.
      await page.getByTestId('guild-zoom-in').click();
      await page.getByTestId('guild-fit').click();
      await expect(page.getByTestId('guild-hall-canvas')).toBeVisible();
      await expect(page.getByTestId('guild-capacity-chip')).toContainText('RUNS');

      const radius = await auditZeroBorderRadius(page);
      expect(radius.violations).toEqual([]);
      const fonts = await auditInteractiveFontFloor(page, 12);
      expect(fonts.violations).toEqual([]);
    },
  );

  test(
    '[T1][F26] opens the knight side panel from its status card (and the hall roster) and closes it back to the guild ledger',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const slug = uniqueId('guild-panel-knight');
      try {
        const knight = await createKnight(api, {
          slug,
          name: 'Ledger Inquisitor',
          knight_archetype: 'inquisitor',
          gender: 'female',
          crest_color: '#2CE5F2',
        });
        cleanup.defer(async () => {
          await api.delete(`/api/agents/${encodeURIComponent(knight.id)}`);
        });

        await openGuildHall(page, E2E_URLS.baseUrl);
        await expect(page.getByTestId('guild-overview-panel')).toBeVisible();

        const card = guildCard(page, slug);
        await expect(card).toHaveAttribute('aria-pressed', 'false');
        await card.click();
        const panel = page.getByTestId('guild-knight-panel');
        await expect(panel).toBeVisible();
        await expect(panel.getByTestId('guild-panel-name')).toContainText('Ledger Inquisitor');
        await expect(panel).toContainText('female');
        await expect(card).toHaveAttribute('aria-pressed', 'true');
        expect(await meterValue(panel, 'budget-bar')).toBe(100);
        expect(await meterValue(panel, 'tokens-bar')).toBe(100);
        await expect(panel.getByTestId('guild-steer-btn')).toBeDisabled();
        await expect(panel.getByTestId('guild-stop-btn')).toHaveCount(0);
        await expect(panel.getByTestId('edit-knight-btn')).toBeVisible();
        await expect(panel.getByTestId('toggle-pause-knight-btn')).toContainText('PAUSE');

        await panel.getByTestId('guild-panel-close').click();
        await expect(panel).toHaveCount(0);
        await expect(page.getByTestId('guild-overview-panel')).toBeVisible();

        // The roster button of the knight (the canvas' keyboard twin) selects it too.
        await page
          .getByTestId('guild-hall-roster')
          .locator(`li[data-knight-id="${knight.id}"] button`)
          .dispatchEvent('click');
        await expect(page.getByTestId('guild-panel-name')).toContainText('Ledger Inquisitor');
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F12][F26] queues a quest from the knight panel and follows the gateway run (POST /v1/runs, SSE events) to completion in telemetry and the live transcript',
    { tag: ['@tier1', '@F09', '@F12', '@F26'] },
    async ({ page }) => {
      const output = 'Morning pulse: 3 open tasks, all goals on pace.';
      const gateway = await startMockHermesGateway({ responseText: output });
      try {
        await withIsolatedBackend({ HERMES_GATEWAY_URL: gateway.baseV1Url }, async ({ baseUrl }) => {
          const api = createApiClient(baseUrl);
          const slug = uniqueId('guild-pulse');
          const knight = await createKnight(api, {
            slug,
            name: 'Pulse Paladin',
            system_prompt: 'Oath of {{today}}: report the morning pulse.',
          });
          try {

            await openGuildHall(page, baseUrl);
            await guildCard(page, slug).click();
            const panel = page.getByTestId('guild-knight-panel');
            await expect(panel).toBeVisible();
            await panel.getByTestId('guild-message-input').fill('Generate the morning pulse');
            await panel.getByTestId('guild-queue-btn').click();

            // The knight's run goes to the gateway with its SOUL, memory scope and the quest as key.
            // Only this knight's runs: the shared e2e database may hold other knights' queued quests.
            const admission = await gateway.waitForRequest(
              (r) => r.method === 'POST' && r.route === '/v1/runs' && r.sessionKey === `knight-${slug}`,
            );
            expect(admission.idempotencyKey ?? '').toMatch(/^quest-[0-9a-f]{32}$/);
            expect(admission.body.input).toBe('Generate the morning pulse');
            const instructions = String(admission.body.instructions ?? '');
            expect(instructions).toContain(new Date().toISOString().slice(0, 10));
            expect(instructions).not.toContain('{{today}}');
            expect(admission.profile).toBeNull();

            const gwRun = gateway.runs().find((r) => r.sessionKey === `knight-${slug}`)!;
            const run = await waitForKnightRun(api, knight.id, (r) => r.gateway_run_id === gwRun.runId);
            const done = await waitForRunStatus(api, run.id, ['completed']);
            expect(done.output_text).toBe(output);
            expect(Number(done.input_tokens)).toBe(1200);
            expect(Number(done.output_tokens)).toBe(300);
            expect(done.gateway_session_id).toBe(gwRun.sessionId);
            expect(done.finished_at).toBeTruthy();
            // The follower read the run's status and its event stream.
            expect(gateway.requestsTo('GET', `/v1/runs/${gwRun.runId}`).length).toBeGreaterThan(0);
            expect(gateway.requestsTo('GET', `/v1/runs/${gwRun.runId}/events`).length).toBeGreaterThan(0);

            const questRes = await api.get(`/api/quests/${done.quest_id}`);
            expect(questRes.status).toBe(200);
            expect(questRes.json.status).toBe('dispatched');
            expect(questRes.json.source).toBe('manual');
            expect(questRes.json.run_id).toBe(run.id);

            // The side panel streamed the run (GET /api/agent-runs/{id}/stream) into its transcript.
            await expect(panel.getByTestId('guild-transcript')).toContainText('Morning pulse', { timeout: 15_000 });
            await expect(guildCard(page, slug).locator('.guild-light')).toHaveAttribute('data-state', 'idle', {
              timeout: 15_000,
            });

            // The same SSE stream, read directly: tool calls and the completion with usage.
            const events = await readSseEvents(`${baseUrl}/api/agent-runs/${run.id}/stream`, { timeoutMs: 8_000 });
            const names = events.map((e) => String(e.parsed?.event ?? e.event));
            expect(names).toEqual(expect.arrayContaining(['tool.started', 'tool.completed', 'run.completed']));
            const completed = events.find((e) => e.parsed?.event === 'run.completed');
            expect(completed?.parsed?.usage?.input_tokens).toBe(1200);
            expect(completed?.parsed?.output).toBe(output);

            // Telemetry: the knight spent tokens (TOKENS bar below 100%) and the run is in its history.
            const after = await guildKnight(api, knight.id);
            expect(after?.state).toBe('idle');
            expect(Number(after?.tokens_left_pct)).toBeLessThan(100);
          } finally {
            // The e2e database is shared with the main stack: leave no knight (or its quests) behind.
            await api.delete(`/api/agents/${encodeURIComponent(String(knight.id))}`);
          }
        });
      } finally {
        await gateway.close();
      }
    },
  );

  test(
    '[T1][F12][F26] steers and stops a running quest from the knight panel (gateway /steer and /stop) and the knight returns to idle',
    { tag: ['@tier1', '@F12', '@F26'] },
    async ({ page }) => {
      const gateway = await startMockHermesGateway();
      try {
        await withIsolatedBackend({ HERMES_GATEWAY_URL: gateway.baseV1Url }, async ({ baseUrl }) => {
          const api = createApiClient(baseUrl);
          const slug = uniqueId('guild-steer');
          const knight = await createKnight(api, { slug, name: 'Steer Vanguard', knight_archetype: 'vanguard' });
          try {

            await openGuildHall(page, baseUrl);
            await guildCard(page, slug).click();
            const panel = page.getByTestId('guild-knight-panel');
            await panel.getByTestId('guild-message-input').fill('[hold] Watch the Lisbon weather');
            await panel.getByTestId('guild-queue-btn').click();

            const run = await waitForKnightRun(api, knight.id);
            await waitForRunStatus(api, run.id, ['running']);
            const gwRunId = String(run.gateway_run_id);

            await expect(panel.getByTestId('guild-stop-btn')).toBeVisible({ timeout: 15_000 });
            await expect(panel.getByTestId('guild-current-quest')).toContainText('Watch the Lisbon weather');
            await expect(guildCard(page, slug).locator('.guild-light')).toHaveAttribute('data-state', 'working');

            await panel.getByTestId('guild-message-input').fill('Focus on the coast');
            await expect(panel.getByTestId('guild-steer-btn')).toBeEnabled({ timeout: 15_000 });
            await panel.getByTestId('guild-steer-btn').click();
            const steer = await gateway.waitForRequest((r) => r.method === 'POST' && r.route === `/v1/runs/${gwRunId}/steer`);
            expect(steer.body).toEqual({ message: 'Focus on the coast' });
            await expect(page.getByTestId('knights-status-banner')).toContainText('Steered Steer Vanguard');
            await expect(panel.getByTestId('guild-message-input')).toHaveValue('');
            expect(gateway.getRun(gwRunId)?.steers).toEqual(['Focus on the coast']);
            expect((await waitForRunStatus(api, run.id, ['running'])).status).toBe('running');

            await panel.getByTestId('guild-stop-btn').click();
            await gateway.waitForRequest((r) => r.method === 'POST' && r.route === `/v1/runs/${gwRunId}/stop`);
            const stopped = await waitForRunStatus(api, run.id, ['cancelled']);
            expect(stopped.finished_at).toBeTruthy();
            expect(gateway.getRun(gwRunId)?.status).toBe('cancelled');

            await expect(panel.getByTestId('guild-stop-btn')).toHaveCount(0, { timeout: 15_000 });
            await expect(guildCard(page, slug).locator('.guild-light')).toHaveAttribute('data-state', 'idle', {
              timeout: 15_000,
            });
            // A stopped run can't be steered any more.
            const late = await api.post(`/api/agent-runs/${run.id}/steer`, { message: 'too late' });
            expect(late.status).toBe(409);
          } finally {
            // The e2e database is shared with the main stack: leave no knight (or its quests) behind.
            await api.delete(`/api/agents/${encodeURIComponent(String(knight.id))}`);
          }
        });
      } finally {
        await gateway.close();
      }
    },
  );

  test(
    '[T1][F12][F26] answers a gateway approval request at the shrine and the run resumes to completion',
    { tag: ['@tier1', '@F12', '@F26'] },
    async ({ page }) => {
      const gateway = await startMockHermesGateway();
      try {
        await withIsolatedBackend({ HERMES_GATEWAY_URL: gateway.baseV1Url }, async ({ baseUrl }) => {
          const api = createApiClient(baseUrl);
          const slug = uniqueId('guild-shrine');
          const knight = await createKnight(api, { slug, name: 'Shrine Artificer', knight_archetype: 'artificer' });
          try {

            const questRes = await api.post(`/api/agents/${knight.id}/quests`, { input: '[approval] Clean the build folder' });
            expect(questRes.ok, questRes.text).toBe(true);
            expect(questRes.json.quest.status).toBe('dispatched');
            const runId = String(questRes.json.run.id);
            const waiting = await waitForRunStatus(api, runId, ['waiting_for_approval']);
            expect(waiting.pending_approval?.kind).toBe('approval');

            const before = await guildKnight(api, knight.id);
            expect(before?.state).toBe('waiting');
            expect(Number(before?.pending_approvals)).toBe(1);

            await openGuildHall(page, baseUrl);
            await expect(page.getByTestId(`guild-card-approvals-${slug}`)).toContainText('1');
            // The shared e2e database may hold other pending MCP approvals: count relative to now.
            const shrineCount = async () =>
              Number((await page.getByTestId('guild-shrine-btn').innerText()).match(/SHRINE (\d+)/)?.[1] ?? NaN);
            const shrineBefore = await shrineCount();
            expect(shrineBefore).toBeGreaterThanOrEqual(1);
            await expect(guildCard(page, slug).locator('.guild-light')).toHaveAttribute('data-state', 'waiting');
            // The ledger's shrine lists it with nothing selected...
            await expect(
              page.getByTestId('guild-shrine-section').getByTestId('guild-shrine-approval').filter({ hasText: 'SHRINE ARTIFICER' }),
            ).toBeVisible();

            // ...and the knight's panel answers it.
            await guildCard(page, slug).click();
            const shrine = page.getByTestId('guild-knight-panel').getByTestId('guild-shrine-approval');
            await expect(shrine).toContainText('Dangerous command');
            await expect(shrine).toContainText('rm -rf build');
            for (const choice of ['once', 'session', 'always', 'deny']) {
              await expect(shrine.getByTestId(`guild-approval-${choice}`)).toBeVisible();
            }
            await shrine.getByTestId('guild-approval-once').click();

            const answer = await gateway.waitForRequest(
              (r) => r.method === 'POST' && r.route === `/v1/runs/${waiting.gateway_run_id}/approval`,
            );
            expect(answer.body.choice).toBe('once');
            const done = await waitForRunStatus(api, runId, ['completed']);
            expect(done.output_text).toBe('Cleaned.');
            expect(done.pending_approval ?? null).toBeNull();

            await expect.poll(shrineCount, { timeout: 15_000 }).toBe(shrineBefore - 1);
            await expect(guildCard(page, slug).locator('.guild-light')).toHaveAttribute('data-state', 'idle', {
              timeout: 15_000,
            });
          } finally {
            // The e2e database is shared with the main stack: leave no knight (or its quests) behind.
            await api.delete(`/api/agents/${encodeURIComponent(String(knight.id))}`);
          }
        });
      } finally {
        await gateway.close();
      }
    },
  );

  test(
    '[T1][F12][F26] reorders queued quests on the quest board (buttons and drag) and the dispatcher starts them in board order',
    { tag: ['@tier1', '@F12', '@F26'] },
    async ({ page }) => {
      const gateway = await startMockHermesGateway();
      try {
        await withIsolatedBackend({ HERMES_GATEWAY_URL: gateway.baseV1Url }, async ({ baseUrl }) => {
          const api = createApiClient(baseUrl);
          const slug = uniqueId('guild-board');
          const knight = await createKnight(api, { slug, name: 'Board Lore-Warden', knight_archetype: 'lore_warden' });
          try {
            // Board positions are global and the e2e database is shared with the main stack: quests
            // other specs left queued would be drained (or retried) by the dispatchers mid-test and
            // shift the board under the UI. Start from a board with this knight's quests only.
            for (const q of await listQuests(api)) {
              await api.patch(`/api/quests/${encodeURIComponent(String(q.id))}`, { status: 'cancelled' });
            }

            // A long run keeps the knight busy: further quests wait on the board.
            const hold = await api.post(`/api/agents/${knight.id}/quests`, { input: '[hold] Long night watch' });
            expect(hold.ok, hold.text).toBe(true);
            const holdRunId = String(hold.json.run.id);
            await waitForRunStatus(api, holdRunId, ['running']);

            const ids: string[] = [];
            for (const input of ['Quest alpha: tidy the inbox', 'Quest beta: review goals', 'Quest gamma: plan the week']) {
              const res = await api.post(`/api/agents/${knight.id}/quests`, { input });
              expect(res.ok, res.text).toBe(true);
              expect(res.json.quest.status).toBe('queued');
              expect(res.json.run ?? null).toBeNull();
              ids.push(String(res.json.quest.id));
            }
            const [alpha, beta, gamma] = ids as [string, string, string];
            // Positions are board-wide; the shared e2e database may hold other knights' queued
            // quests (always ahead of these new ones), so orders are read for this knight only.
            const myOrder = async () =>
              (await listQuests(api)).filter((q) => q.agent_id === knight.id).map((q) => String(q.id));
            expect(await myOrder()).toEqual([alpha, beta, gamma]);

            await openGuildHall(page, baseUrl);
            const board = page.getByTestId('guild-quest-board');
            for (const id of ids) await expect(board.getByTestId(`guild-quest-${id}`)).toBeVisible();
            await expect(page.getByTestId('guild-quest-board-btn')).toContainText('QUEST BOARD');
            await expect(guildCard(page, slug)).toContainText('Long night watch');
            await expect(guildCard(page, slug).locator('.guild-light')).toHaveAttribute('data-state', 'working');

            // ▲ twice: gamma to the top of this knight's quests.
            await page.getByTestId(`guild-quest-up-${gamma}`).click();
            await pollUntil(myOrder, (q) => q.join() === [alpha, gamma, beta].join(), { label: 'order alpha, gamma, beta' });
            await page.getByTestId(`guild-quest-up-${gamma}`).click();
            await pollUntil(myOrder, (q) => q.join() === [gamma, alpha, beta].join(), { label: 'order gamma, alpha, beta' });

            // Drag beta onto alpha: beta takes alpha's place.
            await page.getByTestId(`guild-quest-${beta}`).dragTo(page.getByTestId(`guild-quest-${alpha}`));
            await pollUntil(myOrder, (q) => q.join() === [gamma, beta, alpha].join(), { label: 'order gamma, beta, alpha' });
            const rows = board.locator('li[data-testid^="guild-quest-"]');
            const rowIds = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
            const mine = rowIds.filter((id) => ids.some((q) => id === `guild-quest-${q}`));
            expect(mine).toEqual([`guild-quest-${gamma}`, `guild-quest-${beta}`, `guild-quest-${alpha}`]);

            // ✕ cancels alpha.
            await page.getByTestId(`guild-quest-cancel-${alpha}`).click();
            await pollUntil(myOrder, (q) => q.join() === [gamma, beta].join(), { label: 'alpha cancelled' });
            expect((await api.get(`/api/quests/${alpha}`)).json.status).toBe('cancelled');

            // Ending the long run frees the knight: gamma starts next, then beta.
            const stop = await api.post(`/api/agent-runs/${holdRunId}/stop`, {});
            expect(stop.ok, stop.text).toBe(true);
            await waitForRunStatus(api, holdRunId, ['cancelled']);
            const inputs = await pollUntil(
              async () =>
                gateway
                  .requestsTo('POST', '/v1/runs')
                  .filter((r) => r.sessionKey === `knight-${slug}`)
                  .map((r) => String(r.body?.input)),
              (list) => list.length >= 3,
              { label: 'two more gateway runs', timeoutMs: 30_000 },
            );
            expect(inputs.slice(0, 3)).toEqual([
              '[hold] Long night watch',
              'Quest gamma: plan the week',
              'Quest beta: review goals',
            ]);
            await pollUntil(myOrder, (q) => q.length === 0, { label: 'no quest left for the knight', timeoutMs: 30_000 });
            await expect(board.getByTestId(`guild-quest-${beta}`)).toHaveCount(0, { timeout: 15_000 });
          } finally {
            // The e2e database is shared with the main stack: leave no knight (or its quests) behind.
            await api.delete(`/api/agents/${encodeURIComponent(String(knight.id))}`);
          }
        });
      } finally {
        await gateway.close();
      }
    },
  );

  test(
    '[T1][F10][F26] saves the Config › GUILD policy and the shared MCP identity (default knights) obeys it',
    { tag: ['@tier1', '@F10', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const mcp = createMcpClient(E2E_URLS.mcpUrl, E2E_SHARED_MCP_TOKEN);
      const cleanup = new CleanupRegistry();
      const original = (await api.get('/api/guild/policy')).json as Record<string, string>;
      cleanup.defer(async () => {
        await api.put('/api/guild/policy', original);
      });
      cleanup.defer(() => mcp.closeSession());
      const taskTitle = uniqueId('Guild-Policy-Task');
      cleanup.defer(async () => {
        const res = await api.get('/api/tasks');
        const match = (res.json?.tasks ?? res.json ?? []).find?.((t: any) => t.title === taskTitle);
        if (match?.id) await api.delete(`/api/tasks/${encodeURIComponent(String(match.id))}`);
      });

      try {
        // Start from APPROVE for todos (the default).
        expect((await api.put('/api/guild/policy', { todos: 'APPROVE' })).status).toBe(200);

        await waitForAppReady(page, `${E2E_URLS.baseUrl}/config`);
        await page.getByRole('tab', { name: /GUILD/ }).click();
        const panel = page.getByTestId('guild-policy-panel');
        await expect(panel).toBeVisible();
        for (const domain of GUILD_POLICY_DOMAINS) {
          await expect(panel.getByTestId(`guild-policy-row-${domain}`)).toBeVisible();
        }
        await expect(panel.getByTestId('guild-policy-todos-approve')).toHaveAttribute('aria-pressed', 'true');
        await expect(panel.getByTestId('guild-policy-save')).toBeDisabled();

        await panel.getByTestId('guild-policy-todos-auto').click();
        await panel.getByTestId('guild-policy-servers-read').click();
        await expect(panel.getByTestId('guild-policy-save')).toBeEnabled();
        await panel.getByTestId('guild-policy-save').click();
        await expect(panel.getByTestId('guild-policy-status')).toContainText('Guild policy saved.');

        const saved = (await api.get('/api/guild/policy')).json;
        expect(saved.todos).toBe('AUTO');
        expect(saved.servers).toBe('READ');
        expect((await getGuildState(api)).policy.todos).toBe('AUTO');

        // AUTO: a write with the shared identity runs at once, with an undo.
        const auto = await mcp.callTool('todos_create_task', { title: taskTitle, status: 'todo', priority: 'low' });
        expect(auto.isError).toBe(false);
        expect(typeof auto.undoId).toBe('string');
        expect((await api.post(`/api/mcp/undo/${encodeURIComponent(auto.undoId!)}`, {})).status).toBe(200);

        // READ: the same write is refused for default knights.
        await panel.getByTestId('guild-policy-todos-read').click();
        await panel.getByTestId('guild-policy-save').click();
        await expect(panel.getByTestId('guild-policy-status')).toContainText('Guild policy saved.');
        expect((await api.get('/api/guild/policy')).json.todos).toBe('READ');
        let refused = false;
        try {
          const res = await mcp.callTool('todos_create_task', { title: `${taskTitle}-read`, status: 'todo' });
          refused = res.isError || (!res.undoId && !res.approvalId);
        } catch {
          refused = true;
        }
        expect(refused).toBe(true);

        // The forge of a default knight shows the guild policy it runs under.
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await waitForAppReady(page, `${E2E_URLS.baseUrl}/agents`);
        await page.getByTestId('forge-knight-btn').click();
        const note = page.getByTestId('knight-forge-modal').getByTestId('forge-policy-guild-note');
        await expect(note).toContainText('todos READ');
        await expect(note).toContainText('servers READ');
        await page.getByTestId('forge-cancel-btn').click();
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F26] forges a champion with per-domain tools-policy slots for the 7 app domains and provisions its own Hermes profile',
    { tag: ['@tier1', '@F26'] },
    async ({ page }) => {
      const api = createApiClient();
      const cleanup = new CleanupRegistry();
      const slug = uniqueId('guild-champion');
      const profilesDir = resolveE2eHermesProfilesDir();
      try {
        cleanup.defer(async () => {
          const res = await api.get(`/api/agents/${encodeURIComponent(slug)}`);
          if (res.status === 200) await api.delete(`/api/agents/${encodeURIComponent(String(res.json.id ?? slug))}`);
        });

        await openGuildHall(page, E2E_URLS.baseUrl);
        await page.getByTestId('forge-knight-btn').click();
        const forge = page.getByTestId('knight-forge-modal');
        await expect(forge).toBeVisible();
        await forge.getByTestId('forge-name-input').fill('Champion Aegis');
        await forge.getByTestId('forge-slug-input').fill(slug);
        await forge.getByTestId('forge-archetype-select').selectOption('vanguard');
        await expect(forge.getByTestId('forge-look-preview')).toHaveAttribute('data-archetype', 'vanguard');

        // A default knight runs under the guild policy...
        await expect(forge.getByTestId('forge-policy-guild-note')).toBeVisible();
        await expect(forge.getByTestId('forge-policy-todos-auto')).toHaveCount(0);
        // ...a champion carries its own policy, one slot per app domain.
        await forge.getByTestId('forge-champion-toggle').check();
        await expect(forge.getByTestId('forge-policy-guild-note')).toHaveCount(0);
        for (const domain of GUILD_POLICY_DOMAINS) {
          for (const mode of ['none', 'read', 'approve', 'auto']) {
            await expect(forge.getByTestId(`forge-policy-${domain}-${mode}`)).toBeVisible();
          }
        }
        await forge.getByTestId('forge-policy-todos-auto').click();
        await forge.getByTestId('forge-policy-goals-read').click();
        await forge.getByTestId('forge-policy-finance-approve').click();
        await forge.getByTestId('forge-policy-servers-none').click();
        await expect(forge.getByTestId('forge-policy-todos-auto')).toHaveAttribute('aria-pressed', 'true');
        await expect(forge.getByTestId('forge-policy-servers-none')).toHaveAttribute('aria-pressed', 'true');
        await forge.getByTestId('forge-briefing-textarea').fill('Guard the todo list.');
        await forge.getByTestId('forge-submit-btn').click();
        await expect(forge).toHaveCount(0, { timeout: 15_000 });

        const agent = await pollUntil(
          async () => (await api.get(`/api/agents/${encodeURIComponent(slug)}`)).json,
          (a) => a?.is_champion === true,
          { label: 'the knight to be promoted' },
        );
        expect(agent.hermes_profile).toBe(`knight-${slug}`);
        expect(agent.briefing).toBe('Guard the todo list.');
        const policy = JSON.stringify(agent.tools_policy);
        expect(policy).toMatch(/todos[^"]*"\s*:\s*"AUTO"/);
        expect(policy).toMatch(/goals[^"]*"\s*:\s*"READ"/);
        expect(policy).toMatch(/finance[^"]*"\s*:\s*"APPROVE"/);
        expect(policy).not.toMatch(/servers/);

        // The profile lives in the (per-run temporary) profiles folder: config, secrets and SOUL.
        const profileDir = path.join(profilesDir, `knight-${slug}`);
        expect(fs.existsSync(path.join(profileDir, 'config.yaml'))).toBe(true);
        expect(fs.readFileSync(path.join(profileDir, 'config.yaml'), 'utf8')).toContain('mcp_servers');
        expect(fs.statSync(path.join(profileDir, '.env')).mode & 0o777).toBe(0o600);
        expect(fs.readFileSync(path.join(profileDir, 'SOUL.md'), 'utf8')).toContain('Guard the todo list.');

        const card = guildCard(page, slug);
        await expect(card).toHaveAttribute('data-champion', 'true', { timeout: 15_000 });
        await expect(card).toContainText('◆');
        await expect(page.getByTestId('guild-panel-name')).toContainText('Champion Aegis');

        // Dismissing it archives the profile folder (never deleted).
        await page.getByTestId('guild-knight-panel').getByTestId('edit-knight-btn').click();
        await expect(forge.getByTestId('forge-policy-todos-auto')).toHaveAttribute('aria-pressed', 'true');
        await forge.getByTestId('forge-delete-btn').click();
        await expect(forge.getByTestId('forge-delete-confirm')).toBeVisible();
        await forge.getByTestId('forge-delete-confirm-btn').click();
        await pollUntil(async () => (await api.get(`/api/agents/${encodeURIComponent(slug)}`)).status, (s) => s === 404, {
          label: 'the champion to be dismissed',
        });
        expect(fs.existsSync(profileDir)).toBe(false);
        const archived = fs.readdirSync(path.join(profilesDir, '.archived')).filter((n) => n.startsWith(`knight-${slug}-`));
        expect(archived.length).toBe(1);
      } finally {
        await cleanup.runAll();
      }
    },
  );

  test(
    '[T1][F26] seats a gateway session as a tavern visitor, chats with it over the session stream and ends it',
    { tag: ['@tier1', '@F09', '@F26'] },
    async ({ page }) => {
      const gateway = await startMockHermesGateway({ responseText: 'Eggs added to the list.' });
      const sessionId = `tg_${Date.now().toString(36)}`;
      gateway.addSession(
        { id: sessionId, source: 'telegram', title: 'Groceries for the week', last_active: Date.now() / 1000 },
        [
          { role: 'user', content: 'Buy milk' },
          { role: 'assistant', content: 'Added milk.' },
        ],
      );
      try {
        await withIsolatedBackend({ HERMES_GATEWAY_URL: gateway.baseV1Url }, async ({ baseUrl }) => {
          const api = createApiClient(baseUrl);
          const state = await getGuildState(api);
          expect(state.gateway_online).toBe(true);
          const visitor = (state.visitors as Array<Record<string, any>>).find((v) => v.session_id === sessionId);
          expect(visitor?.look).toBeTruthy();

          await openGuildHall(page, baseUrl);
          await expect(page.getByTestId('guild-gateway-chip')).toContainText('ONLINE');
          await expect(
            page.getByTestId('guild-hall-roster').locator(`li[data-visitor-id="${sessionId}"]`),
          ).toHaveAttribute('data-zone', 'tavern');
          await page.getByTestId(`guild-visitor-${sessionId}`).click();
          const panel = page.getByTestId('guild-visitor-panel');
          await expect(panel.getByTestId('guild-visitor-title')).toContainText('Groceries for the week');
          await expect(panel).toContainText('Added milk.');

          await panel.getByTestId('guild-visitor-input').fill('And eggs');
          await panel.getByTestId('guild-visitor-send').click();
          const chat = await gateway.waitForRequest(
            (r) => r.method === 'POST' && r.route === `/api/sessions/${sessionId}/chat/stream`,
          );
          expect(chat.body.message).toBe('And eggs');
          await expect(panel).toContainText('Eggs added to the list.');

          await panel.getByTestId('guild-end-btn').click();
          await panel.getByTestId('guild-end-confirm-btn').click();
          await gateway.waitForRequest((r) => r.method === 'DELETE' && r.route === `/api/sessions/${sessionId}`);
          await expect(page.getByTestId(`guild-visitor-${sessionId}`)).toHaveCount(0, { timeout: 15_000 });
          expect(gateway.sessions().some((s) => s.id === sessionId)).toBe(false);
        });
      } finally {
        await gateway.close();
      }
    },
  );
});
