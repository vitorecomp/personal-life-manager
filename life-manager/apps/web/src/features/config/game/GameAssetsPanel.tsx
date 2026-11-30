import React, { Suspense, lazy, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FUI_TOKENS, FuiBadge, FuiButton, PixelSprite } from '@hermes/ui';
import {
  deleteGameAsset,
  GAME_ASSETS_QUERY_KEY,
  gameAssetErrorMessage,
  gameAssetsQueryOptions,
  updateGameAsset,
  useGameAssetSprite,
  type GameAsset,
} from '../../companion';
import { GameAssetForm } from './GameAssetForm';

// The generator (and the codixel core it carries) loads on first use, not with the page.
const MonsterGeneratorWizard = lazy(() => import('./generator/MonsterGeneratorWizard'));

function AssetIdlePreview({ asset }: { asset: GameAsset }) {
  const sprite = useGameAssetSprite(asset);
  return (
    <PixelSprite
      descriptor={sprite.descriptor}
      sheetUrl={sprite.sheetUrl}
      fallback={sprite.fallback}
      animation="idle"
      scale={2}
      alt={`${asset.name} idle sprite`}
      data-testid={`game-asset-sprite-${asset.id}`}
    />
  );
}

const cellLabel: React.CSSProperties = {
  fontSize: '12px',
  color: FUI_TOKENS.inkMuted,
  letterSpacing: '0.05em',
};

type Editor = { mode: 'add' } | { mode: 'generate' } | { mode: 'edit'; asset: GameAsset } | null;

/**
 * GAME tab: the monster roster of the top-bar game (`/api/game/assets?kind=monster`). Lists every
 * asset (disabled ones too) with an animated idle preview; add, edit, enable/disable and delete
 * (user assets only: built-ins can be disabled or get new art). Every change refreshes the lane.
 */
export function GameAssetsPanel() {
  const queryClient = useQueryClient();
  const { data: assets = [], isPending, isError, error } = useQuery(gameAssetsQueryOptions);
  const [editor, setEditor] = useState<Editor>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: GAME_ASSETS_QUERY_KEY });

  const toggleMutation = useMutation({
    mutationFn: (asset: GameAsset) => updateGameAsset(asset.id, { enabled: !asset.enabled }),
    onSuccess: () => {
      setPanelError(null);
      invalidate();
    },
    onError: (err: unknown) => setPanelError(gameAssetErrorMessage(err)),
  });

  const deleteMutation = useMutation({
    mutationFn: (asset: GameAsset) => deleteGameAsset(asset.id),
    onSuccess: () => {
      setPanelError(null);
      setConfirmDeleteId(null);
      invalidate();
    },
    onError: (err: unknown) => {
      setConfirmDeleteId(null);
      setPanelError(gameAssetErrorMessage(err));
    },
  });

  const enabledCount = assets.filter((a) => a.enabled).length;

  return (
    <div data-testid="game-assets-panel" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, maxWidth: '720px', lineHeight: 1.5 }}>
          Monsters of the top-bar quest lane. Each task due or scheduled today becomes a monster matched on its
          energy (quick / shallow / deep; <strong>any</strong> fits all) and tier (urgent → boss, high → elite, else
          normal). Disabled monsters never appear; with none left, the lane uses the bundled placeholders.
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <FuiButton
            variant="secondary"
            size="sm"
            data-testid="game-asset-generate-btn"
            onClick={() => setEditor({ mode: 'generate' })}
            disabled={editor?.mode === 'generate'}
          >
            [✦ GENERATE WITH AI]
          </FuiButton>
          <FuiButton
            variant="primary"
            size="sm"
            data-testid="game-asset-add-btn"
            onClick={() => setEditor({ mode: 'add' })}
            disabled={editor?.mode === 'add'}
          >
            [+ ADD MONSTER]
          </FuiButton>
        </div>
      </div>

      {panelError && (
        <div
          role="alert"
          data-testid="game-assets-error"
          style={{
            padding: '6px 8px',
            fontSize: '12px',
            color: FUI_TOKENS.accentVermilion,
            border: `1px solid ${FUI_TOKENS.accentVermilion}`,
            borderRadius: '0px',
          }}
        >
          [API // {panelError}]
        </div>
      )}

      {editor?.mode === 'add' && (
        <GameAssetForm onDone={() => setEditor(null)} onCancel={() => setEditor(null)} />
      )}

      {editor?.mode === 'generate' && (
        <Suspense
          fallback={
            <div data-testid="monster-generator-loading" style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>
              LOADING THE GENERATOR…
            </div>
          }
        >
          <MonsterGeneratorWizard onDone={() => setEditor(null)} onCancel={() => setEditor(null)} />
        </Suspense>
      )}

      {isPending && (
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>LOADING MONSTER ROSTER…</div>
      )}
      {isError && (
        <div
          role="alert"
          data-testid="game-assets-offline"
          style={{
            padding: '8px 10px',
            fontSize: '12px',
            color: FUI_TOKENS.accentAmber,
            border: `1px solid ${FUI_TOKENS.accentAmber}`,
            borderRadius: '0px',
          }}
        >
          GAME ASSET API UNREACHABLE ({gameAssetErrorMessage(error)}). The lane keeps using the bundled monsters.
        </div>
      )}
      {!isPending && !isError && assets.length === 0 && (
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>No monsters yet.</div>
      )}

      {assets.length > 0 && (
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>
          {assets.length} MONSTER{assets.length === 1 ? '' : 'S'} · {enabledCount} ENABLED
        </div>
      )}

      <ul
        aria-label="Monsters"
        style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}
      >
        {assets.map((asset) => {
          const editingThis = editor?.mode === 'edit' && editor.asset.id === asset.id;
          return (
            <li key={asset.id} data-testid={`game-asset-row-${asset.id}`} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '72px minmax(160px, 1fr) 96px 96px auto',
                  alignItems: 'center',
                  gap: '12px',
                  padding: '6px 10px',
                  backgroundColor: FUI_TOKENS.bgCarbon,
                  border: `1px solid ${editingThis ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
                  borderLeft: `3px solid ${asset.enabled ? FUI_TOKENS.accentPhosphor : FUI_TOKENS.borderHairline}`,
                  opacity: asset.enabled ? 1 : 0.7,
                  borderRadius: '0px',
                }}
              >
                <div style={{ width: '64px', height: '64px', lineHeight: 0, backgroundColor: FUI_TOKENS.bgPanel }}>
                  <AssetIdlePreview asset={asset} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
                  <strong style={{ fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {asset.name}
                  </strong>
                  <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                    <FuiBadge tone={asset.enabled ? 'phosphor' : 'muted'} data-testid={`game-asset-status-${asset.id}`}>
                      {asset.enabled ? 'ENABLED' : 'DISABLED'}
                    </FuiBadge>
                    {asset.built_in && (
                      <FuiBadge tone="cyan" data-testid={`game-asset-builtin-${asset.id}`}>
                        BUILT-IN
                      </FuiBadge>
                    )}
                    {asset.placeholder && (
                      <FuiBadge tone="amber" data-testid={`game-asset-placeholder-${asset.id}`}>
                        PLACEHOLDER ART
                      </FuiBadge>
                    )}
                  </div>
                </div>
                <div>
                  <div style={cellLabel}>ENERGY</div>
                  <div style={{ fontSize: '12px' }}>{asset.energy.toUpperCase()}</div>
                </div>
                <div>
                  <div style={cellLabel}>TIER</div>
                  <div style={{ fontSize: '12px' }}>{asset.tier.toUpperCase()}</div>
                </div>
                <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <FuiButton
                    variant="secondary"
                    size="sm"
                    data-testid={`game-asset-toggle-${asset.id}`}
                    aria-pressed={asset.enabled}
                    disabled={toggleMutation.isPending}
                    onClick={() => toggleMutation.mutate(asset)}
                  >
                    {asset.enabled ? 'DISABLE' : 'ENABLE'}
                  </FuiButton>
                  <FuiButton
                    variant="ghost"
                    size="sm"
                    data-testid={`game-asset-edit-${asset.id}`}
                    onClick={() => setEditor(editingThis ? null : { mode: 'edit', asset })}
                  >
                    {editingThis ? 'CLOSE' : 'EDIT'}
                  </FuiButton>
                  {!asset.built_in &&
                    (confirmDeleteId === asset.id ? (
                      <>
                        <FuiButton
                          variant="danger"
                          size="sm"
                          data-testid={`game-asset-delete-confirm-${asset.id}`}
                          disabled={deleteMutation.isPending}
                          onClick={() => deleteMutation.mutate(asset)}
                        >
                          CONFIRM DELETE
                        </FuiButton>
                        <FuiButton variant="ghost" size="sm" onClick={() => setConfirmDeleteId(null)}>
                          KEEP
                        </FuiButton>
                      </>
                    ) : (
                      <FuiButton
                        variant="danger"
                        size="sm"
                        data-testid={`game-asset-delete-${asset.id}`}
                        onClick={() => setConfirmDeleteId(asset.id)}
                      >
                        DELETE
                      </FuiButton>
                    ))}
                </div>
              </div>
              {editingThis && (
                <GameAssetForm
                  key={`${asset.id}-${asset.updated_at}`}
                  asset={asset}
                  onDone={() => setEditor(null)}
                  onCancel={() => setEditor(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
