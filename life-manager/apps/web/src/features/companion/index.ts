// Frieren companion (top-bar quest lane + `Cmd+J` popover): public surface of the feature.
export {
  FrierenCompanionController,
  type FrierenCompanionControllerProps,
} from './FrierenCompanionController';
export { CompanionGameLane, type CompanionGameLaneProps } from './game/CompanionGameLane';
export { useGameAssetSprite, type MonsterSpriteProps } from './game/MonsterUnit';
export type { CompanionNudgeRecord } from './api';
// Game asset API (monster sprite sheets), shared with the Config page.
export {
  createGameAsset,
  deleteGameAsset,
  GAME_ASSET_ENERGIES,
  GAME_ASSET_TIERS,
  GAME_ASSETS_QUERY_KEY,
  gameAssetErrorMessage,
  gameAssetsQueryOptions,
  updateGameAsset,
  type CreateGameAssetPayload,
  type GameAnimation,
  type GameAnimationName,
  type GameAnimations,
  type GameAnimationsPatch,
  type GameAsset,
  type GameAssetEnergy,
  type GameAssetTier,
  type UpdateGameAssetPayload,
} from './game/api';
