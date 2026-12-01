/**
 * The mesh avatar (`.mavatar`) the `Cmd+J` popup's stage plays, as a URL; `null` keeps the pixel
 * portrait (`companion-portrait-sprite`) on the stage.
 *
 * It is imported from `@hermes/ui` (exported under `@hermes/ui/frieren-mesh/*`) with Vite's `?url`,
 * so it is emitted as a hashed asset and fetched only when the popup first opens. How the avatar
 * was made and how to rebuild it: packages/ui/src/assets/frieren-mesh/README.md.
 *
 * The player must always get this `src`: without one, `mesh-avatar-react` downloads its sample
 * avatar from the internet, so the stage only mounts the player when it is set.
 */
import frierenAvatarUrl from '@hermes/ui/frieren-mesh/frieren.mavatar?url';

export const COMPANION_MESH_AVATAR_SRC: string | null = frierenAvatarUrl;
