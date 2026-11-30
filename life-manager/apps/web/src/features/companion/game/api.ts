/**
 * Game asset bindings (`/api/game/assets*`, owned by the intelligence service): the monster
 * sprite sheets the top-bar game draws and the Config page edits.
 */
import { queryOptions } from '@tanstack/react-query';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, unwrapList } from '../../../shared/api/http';

export type GameAssetKind = 'monster';
export type GameAssetEnergy = 'quick' | 'shallow' | 'deep' | 'any';
export type GameAssetTier = 'normal' | 'elite' | 'boss';
export type GameAnimationName = 'idle' | 'hurt' | 'death';

export interface GameAnimation {
  row: number;
  frames: number;
  fps: number;
  loop: boolean;
}

export type GameAnimations = Record<GameAnimationName, GameAnimation>;

export interface GameAsset {
  id: string;
  kind: GameAssetKind;
  /** Built-in key (`slime`, `imp`, `golem`, `crowned_brute`); `null` for user assets. */
  key: string | null;
  name: string;
  built_in: boolean;
  placeholder: boolean;
  enabled: boolean;
  energy: GameAssetEnergy;
  tier: GameAssetTier;
  frame_width: number;
  frame_height: number;
  animations: GameAnimations;
  /** `/api/game/assets/{id}/sheet.png?v=<updated_at>`: changes whenever the asset changes. */
  sheet_url: string;
  sheet_width: number;
  sheet_height: number;
  created_at: string;
  updated_at: string;
}

/** Any animation, and any field of it, may be left out (the server fills the gaps). */
export type GameAnimationsPatch = Partial<Record<GameAnimationName, Partial<GameAnimation>>>;

export interface CreateGameAssetPayload {
  kind?: GameAssetKind;
  name: string;
  energy: GameAssetEnergy;
  tier: GameAssetTier;
  enabled?: boolean;
  animations?: GameAnimationsPatch;
  /** The PNG, base64 (no `data:` prefix needed). */
  sheet_png_base64: string;
}

export interface UpdateGameAssetPayload {
  name?: string;
  energy?: GameAssetEnergy;
  tier?: GameAssetTier;
  enabled?: boolean;
  animations?: GameAnimationsPatch;
  sheet_png_base64?: string;
}

export const GAME_ASSET_ENERGIES: readonly GameAssetEnergy[] = ['quick', 'shallow', 'deep', 'any'];
export const GAME_ASSET_TIERS: readonly GameAssetTier[] = ['normal', 'elite', 'boss'];

export const GAME_ASSETS_QUERY_KEY = ['game-assets', 'monster'] as const;

const ASSETS_PATH = '/api/game/assets';

function assetPath(id: string): string {
  return `${ASSETS_PATH}/${encodeURIComponent(id)}`;
}

function isGameAsset(raw: unknown): raw is GameAsset {
  if (!raw || typeof raw !== 'object') return false;
  const a = raw as Partial<GameAsset>;
  return (
    typeof a.id === 'string' &&
    typeof a.sheet_url === 'string' &&
    Number.isFinite(Number(a.sheet_width)) &&
    Number.isFinite(Number(a.sheet_height))
  );
}

/** `GET /api/game/assets?kind=monster`: built-ins first, then by name. Rows without a sheet are dropped. */
export async function listGameAssets(): Promise<GameAsset[]> {
  const res = await apiGet<unknown>(`${ASSETS_PATH}?kind=monster`);
  return unwrapList<unknown>(res, ['assets']).filter(isGameAsset);
}

export function createGameAsset(payload: CreateGameAssetPayload): Promise<GameAsset> {
  return apiPost<GameAsset>(ASSETS_PATH, { kind: 'monster', ...payload });
}

export function updateGameAsset(id: string, payload: UpdateGameAssetPayload): Promise<GameAsset> {
  return apiPatch<GameAsset>(assetPath(id), payload);
}

export function deleteGameAsset(id: string): Promise<unknown> {
  return apiDelete(assetPath(id));
}

/** The one cache entry for the monster list (the game lane and the Config page share it). */
export const gameAssetsQueryOptions = queryOptions({
  queryKey: GAME_ASSETS_QUERY_KEY,
  queryFn: listGameAssets,
});

/**
 * The human-readable reason of a failed game asset call: the backend answers
 * `{ error: "<code>", message: "<why>" }`, and `ApiError.message` holds the code.
 */
export function gameAssetErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const body = err.body;
    if (body && typeof body === 'object' && typeof body.message === 'string' && body.message) {
      return body.message;
    }
    return err.message || `HTTP ${err.status}`;
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Request failed';
}
